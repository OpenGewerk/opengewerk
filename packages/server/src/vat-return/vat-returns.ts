import { isDeepStrictEqual } from 'node:util'

import {
  type Chart,
  type IsoDate,
  isCalendarDay,
  isVatReturnRhythm,
  shippedRules,
  specialPrepaymentOf,
  type TenantId,
  vatAmountsOf,
  vatFormOf,
  type VatPeriodAmounts,
  vatPeriodDays,
  vatPeriodKey,
  vatPeriodLabel,
  vatPeriodMonths,
  vatPeriodsOf,
  vatPositionLabels,
  type VatPosition,
  type VatReturn,
  vatReturnDueOn,
  vatReturnOf,
  type VatReturnPeriod,
} from '@opengewerk/domain'
import { isUniqueViolation, type TenantTransaction } from '@opengewerk/platform-server'
import { asc, eq, min, sql } from 'drizzle-orm'

import { holidaySettingOf, holidaysOf } from '../absences/absences.js'
import { chosenChartOf } from '../database/document-bookings.js'
import { closedPeriodsOf, closePeriod } from '../database/journal.js'
import { parameterAt } from '../database/parameters.js'
import { journalEntries, vatReturns } from '../database/schema/index.js'
import { paymentsPending } from '../payments/pending.js'
import { untaxedPaymentsOf, vatBookingsOf, zeroGoodsSince } from './due.js'

/**
 * The VAT returns of a business (#342): for which months, until when, what
 * stands in the fields, and what was handed in. Nothing here goes to the tax
 * office: somebody reads the fields off into ELSTER and says so afterwards,
 * which closes the months and keeps the figures.
 */

/** Something the request cannot have, with the sentence that says why. */
export class VatReturnRefused extends Error {}

/** Since the screen showed it, something was booked into the period. */
export class VatReturnChanged extends Error {}

/** The figures of a return as they are kept once it is handed in. */
export interface VatFigures {
  /** The form they belong to, `USt 1 A 2026`. */
  readonly form: string
  readonly lines: VatReturn['lines']
  readonly outputTaxCents: number
  readonly inputTaxCents: number
  readonly dueCents: number
  readonly specialPrepaymentCents: number
  readonly payableCents: number
  /** Amounts no field was found for, by their group: handed in without them, or entered by hand. */
  readonly unplaced: readonly { readonly label: string; readonly cents: number }[]
}

type FiledRow = typeof vatReturns.$inferSelect

const flagOn = async (
  tx: TenantTransaction,
  key: 'small_business.claimed' | 'cash_accounting.permitted' | 'vat_return.extension',
  day: IsoDate,
): Promise<boolean> => (await parameterAt(tx, key, day))?.value === 1

/**
 * The returns of a year as the business is set: a quarter where its last day
 * has that rhythm and none of its months was handed in by itself, and else
 * each month with a rhythm. So a change within a quarter leaves no month out.
 * What was handed in stays in the list as it was.
 */
async function periodsOf(
  tx: TenantTransaction,
  year: number,
  filed: readonly FiledRow[],
): Promise<readonly VatReturnPeriod[]> {
  const rhythmOn = async (period: VatReturnPeriod) => {
    const value = (await parameterAt(tx, 'vat_return.months', vatPeriodDays(period).until))?.value

    return isVatReturnRhythm(value) ? value : null
  }
  const found: VatReturnPeriod[] = filed.map(({ year: of, month, months }) => ({
    year: of,
    month,
    months: months === 3 ? 3 : 1,
  }))
  const taken = new Set(found.flatMap((each) => vatPeriodMonths(each).map(({ month }) => month)))
  const free = (period: VatReturnPeriod) =>
    vatPeriodMonths(period).every(({ month }) => !taken.has(month))

  for (const quarter of vatPeriodsOf(year, 3)) {
    if (free(quarter) && (await rhythmOn(quarter)) === 3) {
      found.push(quarter)
      continue
    }

    for (const { month } of vatPeriodMonths(quarter)) {
      const single: VatReturnPeriod = { year, month, months: 1 }

      if (free(single) && ((await rhythmOn(single)) ?? 0) !== 0) {
        found.push(single)
      }
    }
  }

  return found.sort((left, right) => left.month - right.month)
}

async function filedIn(tx: TenantTransaction, year: number): Promise<readonly FiledRow[]> {
  return tx
    .select()
    .from(vatReturns)
    .where(eq(vatReturns.year, year))
    .orderBy(asc(vatReturns.month))
}

/**
 * Why a special prepayment from a day on is not taken, or null: a return of
 * its year handed in set one off already, and stays as it was handed in.
 * Asked under `lockVatSettings`, so that no filing comes in between.
 */
export async function prepaymentSetOffAlready(
  tx: TenantTransaction,
  from: IsoDate,
): Promise<string | null> {
  const year = Number(from.slice(0, 4))

  return (await filedIn(tx, year)).some(
    (row) => (row.figures as VatFigures).specialPrepaymentCents !== 0,
  )
    ? `Für ${String(year)} nicht mehr möglich: Eine vermerkte Voranmeldung hat sie schon angerechnet.`
    : null
}

/** The first day a return counts anything of, or null in an empty journal. */
async function bookedSince(tx: TenantTransaction, chart: Chart | null): Promise<IsoDate | null> {
  const [row] = await tx.select({ first: min(journalEntries.bookedOn) }).from(journalEntries)
  const days = [row?.first ?? null, chart === null ? null : await zeroGoodsSince(tx, chart)]

  return (days.filter((day) => day !== null).sort()[0] ?? null) as IsoDate | null
}

/**
 * Where a return stands. One whose months were over before the journal began
 * is nothing to remind of: it was made in the books kept until then.
 */
function stateOf(
  period: VatReturnPeriod,
  filed: boolean,
  since: IsoDate | null,
  today: IsoDate,
): 'filed' | 'running' | 'before' | 'open' {
  const { until } = vatPeriodDays(period)

  if (filed) {
    return 'filed'
  }

  if (until >= today) {
    return 'running'
  }

  return since === null || until < since ? 'before' : 'open'
}

async function dueOn(tx: TenantTransaction, period: VatReturnPeriod): Promise<IsoDate> {
  const { until } = vatPeriodDays(period)

  return vatReturnDueOn(
    period,
    await flagOn(tx, 'vat_return.extension', until),
    holidaysOf(await holidaySettingOf(tx)),
  )
}

/** The returns of a year with where each stands. */
export async function vatReturnsOf(tx: TenantTransaction, year: number, today: IsoDate) {
  const filed = await filedIn(tx, year)
  const chart = await chosenChartOf(tx)
  const since = await bookedSince(tx, chart)
  const { last: off, monthly } = await setOffPeriodOf(tx, year, filed)
  const periods = []

  for (const period of await periodsOf(tx, year, filed)) {
    const row = filed.find((each) => each.month === period.month)
    const { from, until } = vatPeriodDays(period)

    periods.push({
      key: vatPeriodKey(period),
      label: vatPeriodLabel(period),
      from,
      until,
      dueOn: await dueOn(tx, period),
      state: stateOf(period, row !== undefined, since, today),
      filedOn: row?.filedOn ?? null,
      payableCents: row?.payableCents ?? null,
      /** Whether it was handed in with the special prepayment set off: no later one is. */
      setOff: row !== undefined && (row.figures as VatFigures).specialPrepaymentCents !== 0,
      /** Whether it is the one that sets the special prepayment off, by the settings as they are. */
      setsOff: off !== null && vatPeriodKey(off) === vatPeriodKey(period),
    })
  }

  // Whether a special prepayment is paid for the year; one entered all the same is set off as well.
  return { year, chart, prepays: monthly, periods }
}

/**
 * The special prepayment, where it is set off in this period: the last one of
 * the year the extension holds for (section 48 (4) UStDV), be it a month or,
 * after a change within the year, a quarter. Once it was set off in a return
 * handed in, it is not again. Null where this period would set one off and none
 * is entered, not even one of nothing.
 */
async function setOffIn(tx: TenantTransaction, period: VatReturnPeriod): Promise<number | null> {
  const filed = await filedIn(tx, period.year)

  if (filed.some((row) => (row.figures as VatFigures).specialPrepaymentCents !== 0)) {
    return 0
  }

  const { last, monthly } = await setOffPeriodOf(tx, period.year, filed)

  if (last === null || vatPeriodKey(last) !== vatPeriodKey(period)) {
    return 0
  }

  // Paid anew every year: the one of the year before was set off with that year.
  const paid = await parameterAt(
    tx,
    'vat_return.special_prepayment_cents',
    vatPeriodDays(period).until,
  )

  if (paid !== null && paid.validFrom >= `${String(period.year)}-01-01`) {
    return paid.value
  }

  // Only who returns a month by itself pays one (section 47 (1) UStDV); one
  // entered all the same is set off, as paid.
  return monthly ? null : 0
}

/**
 * The return that sets the special prepayment of a year off, by the settings
 * as they are: the last one the extension holds for (section 48 (4) UStDV),
 * and whether a month is returned by itself, for only then is one paid
 * (section 47 (1) UStDV). The page of the settings asks the list for it, so
 * that both go by one rule.
 */
async function setOffPeriodOf(
  tx: TenantTransaction,
  year: number,
  filed: Awaited<ReturnType<typeof filedIn>>,
): Promise<{ readonly last: VatReturnPeriod | null; readonly monthly: boolean }> {
  let last: VatReturnPeriod | null = null
  let monthly = false

  for (const each of await periodsOf(tx, year, filed)) {
    if (await flagOn(tx, 'vat_return.extension', vatPeriodDays(each).until)) {
      last = each
      // Who returns every quarter pays none, also where a change within a
      // quarter makes the list keep its months one by one: the rhythm says.
      monthly =
        monthly ||
        (each.months === 1 &&
          (await parameterAt(tx, 'vat_return.months', vatPeriodDays(each).until))?.value === 1)
    }
  }

  return { last, monthly }
}

/**
 * Whether a special prepayment from after a day is entered: values only go
 * forward, so the one of the year of that day can then no longer be.
 */
async function prepaymentAfter(tx: TenantTransaction, day: IsoDate): Promise<boolean> {
  const { rows } = await tx.execute<{ later: boolean }>(sql`
    select exists (
      select 1 from tenant_parameters
       where key = 'vat_return.special_prepayment_cents' and valid_from > ${day}
    ) as later`)

  return rows[0]?.later === true
}

/**
 * Its settings and a return handed in, one after the other: a filing reads the
 * rhythm before it closes months, and a change of it beside would leave a month
 * filed that is part of a quarter by then. Taken before anything else, also
 * before the year of the journal, which takes the lock of the log first: the
 * settings are logged as they are written.
 */
export async function lockVatSettings(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`vat-return-settings:${tenantId}`}, 0))`,
  )
}

/** What fell due in a period, and what of it is set off. */
export async function amountsIn(
  tx: TenantTransaction,
  chart: Chart,
  period: VatReturnPeriod,
): Promise<VatPeriodAmounts> {
  const { from, until } = vatPeriodDays(period)

  return vatAmountsOf(
    chart,
    {
      standard: shippedRules.valueAt('vat.standard', 'basis_points', until),
      reduced: shippedRules.valueAt('vat.reduced', 'basis_points', until),
    },
    await vatBookingsOf(tx, chart, from, until),
    await untaxedPaymentsOf(tx, chart, from, until),
    (await setOffIn(tx, period)) ?? 0,
  )
}

const figuresOf = (found: VatReturn, specialPrepaymentCents: number): VatFigures => ({
  form: found.form.form,
  lines: found.lines,
  outputTaxCents: found.outputTaxCents,
  inputTaxCents: found.inputTaxCents,
  dueCents: found.dueCents,
  specialPrepaymentCents,
  payableCents: found.payableCents,
  unplaced: Object.entries(found.unplaced)
    .filter(([, cents]) => cents !== 0)
    .map(([group, cents]) => ({ label: vatPositionLabels[group as VatPosition], cents })),
})

/**
 * One return: its fields, what the journal holds beyond them, and what it has
 * no field for. Handed in, it shows the figures it was handed in with.
 */
export async function vatReturnOn(tx: TenantTransaction, period: VatReturnPeriod, today: IsoDate) {
  const { from, until } = vatPeriodDays(period)
  const rows = await filedIn(tx, period.year)
  const filed = rows.find((row) => row.month === period.month && row.months === period.months)
  // A month of a quarter handed in, or a quarter with a month of it: the page is
  // the one handed in, which the server would not take a second time.
  const covering =
    filed === undefined
      ? rows.find(
          (row) =>
            row.month <= period.month + period.months - 1 &&
            period.month <= row.month + row.months - 1,
        )
      : undefined

  if (covering !== undefined) {
    return vatReturnOn(
      tx,
      { year: period.year, month: covering.month, months: covering.months === 3 ? 3 : 1 },
      today,
    )
  }
  const chart = await chosenChartOf(tx)
  const form = vatFormOf(period.year)
  const amounts = chart === null ? null : await amountsIn(tx, chart, period)
  const found = form === null || amounts === null ? null : vatReturnOf(form, amounts)
  const closed = (await closedPeriodsOf(tx, period.year)).map((row) => row.month)
  const since = await bookedSince(tx, chart)
  const due = (await periodsOf(tx, period.year, rows)).some(
    (each) => vatPeriodKey(each) === vatPeriodKey(period),
  )
  // Handed in without it, it is still not set off: the note on ELSTER stays.
  const setOff = await setOffIn(tx, period)
  const unpaid = setOff === null
  const missing = filed === undefined && unpaid
  const unenterable = unpaid && (await prepaymentAfter(tx, until))

  return {
    key: vatPeriodKey(period),
    label: vatPeriodLabel(period),
    from,
    until,
    dueOn: await dueOn(tx, period),
    state: stateOf(period, filed !== undefined, since, today),
    /** The first day of the journal, where it begins within the period or after it. */
    bookedSince: since !== null && since > from ? since : null,
    chart,
    form: form === null ? null : { name: form.form, source: form.source, url: form.url },
    smallBusiness: await flagOn(tx, 'small_business.claimed', until),
    cashAccounting: await flagOn(tx, 'cash_accounting.permitted', until),
    /** Tax the business owes itself, which a small business returns as well (section 18 (4a) UStG). */
    owesAsRecipient:
      amounts !== null &&
      [
        amounts.recipient.taxCents,
        amounts.service.taxCents,
        amounts.acquired.standard,
        amounts.acquired.reduced,
      ].some((cents) => cents !== 0),
    /** Whether it would set the special prepayment of the year off, and none is entered. */
    /** Whether the business returns this period at all, as the list has it: the server takes no other. */
    due,
    prepaymentMissing: missing,
    /**
     * Whether it sets one off that is not entered and can no longer be, for one of
     * a later year is: it goes into ELSTER by hand, also once handed in so.
     */
    prepaymentClosed: unenterable,
    /**
     * Handed in without a special prepayment it sets off by now, after a later
     * change of the settings: that one is for a corrected return in ELSTER. The
     * cents are null where none is entered yet, and it can still be.
     */
    prepaymentLeftOut:
      filed !== undefined &&
      (filed.figures as VatFigures).specialPrepaymentCents === 0 &&
      setOff !== 0 &&
      !unenterable
        ? { cents: setOff }
        : null,
    /** Whether a payment from before the journal is still to be booked, and may be missing here. */
    paymentPending: filed === undefined && (await paymentsPending(tx, until)),
    figures:
      filed !== undefined
        ? (filed.figures as VatFigures)
        : found === null
          ? null
          : figuresOf(found, amounts?.specialPrepaymentCents ?? 0),
    roundingCents: found?.roundingCents ?? 0,
    differs: filed === undefined && (found?.differs ?? false),
    monthsToClose: vatPeriodMonths(period).filter(({ month }) => !closed.includes(month)),
    filed:
      filed === undefined
        ? null
        : { on: filed.filedOn, by: filed.createdBy, at: filed.createdAt.toISOString() },
  }
}

/**
 * Keeps that a return was handed in: closes its months, works the figures out
 * once nothing is booked into them any more, and keeps those. `figures` are
 * what the screen showed and somebody read off, all of them: turnover at 0 %
 * changes a line and not what is to be paid, and an amount without a field
 * neither. Others by now, nothing is kept and nothing closed.
 */
export async function fileVatReturn(
  tx: TenantTransaction,
  tenantId: TenantId,
  period: VatReturnPeriod,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
): Promise<void> {
  const { until } = vatPeriodDays(period)
  const on = input['filedOn']
  const form = vatFormOf(period.year)
  const chart = await chosenChartOf(tx)

  if (until >= today) {
    throw new VatReturnRefused(`${vatPeriodLabel(period)} ist noch nicht vorbei.`)
  }

  if (chart === null || form === null) {
    throw new VatReturnRefused('Für diesen Zeitraum gibt es hier keine Voranmeldung.')
  }

  if (!isCalendarDay(on) || on <= until || on > today) {
    throw new VatReturnRefused(
      'Es fehlt der Tag der Abgabe. Er liegt nach dem Zeitraum und nicht in der Zukunft.',
    )
  }

  // One filing after the other, none beside a change of the settings, and none
  // beside the closing of a month.
  await lockVatSettings(tx, tenantId)
  await tx.execute(sql`select lock_journal_year(${tenantId}::uuid, ${period.year})`)

  // Asked for by a page from before the rhythm was changed, it would close its
  // months and stand in the way of the return that is due.
  const due = await periodsOf(tx, period.year, await filedIn(tx, period.year))

  if (!due.some((each) => vatPeriodKey(each) === vatPeriodKey(period))) {
    throw new VatReturnRefused(
      `${vatPeriodLabel(period)} ist kein Zeitraum, für den dieser Betrieb eine Voranmeldung abgibt. Bitte die Liste neu laden.`,
    )
  }

  if (await paymentsPending(tx, until)) {
    throw new VatReturnRefused(
      'Eine Zahlung von früher steht noch nicht im Journal. OpenGewerk versucht bei jedem Start des Servers, sie nachzubuchen; danach bitte die Werte neu laden. Bleibt es dabei, nennt das Protokoll des Servers den Grund.',
    )
  }

  // Nothing typed is no answer yet: handed in so, the return would stand without what
  // was paid ahead for good (section 48 (4) UStDV). An entered 0 is one. Where
  // one of a later year is entered already, this one can no longer be, and the
  // return goes without it: into ELSTER by hand, as the page says.
  if ((await setOffIn(tx, period)) === null && !(await prepaymentAfter(tx, until))) {
    throw new VatReturnRefused(
      'Diese Voranmeldung rechnet die Sondervorauszahlung an, eingetragen ist noch keine. Bitte zuerst unter „Einstellungen“, „Steuern“ eintragen, auch wenn es 0 € waren, und die Werte neu laden.',
    )
  }

  const closed = (await closedPeriodsOf(tx, period.year)).map((row) => row.month)

  for (const month of vatPeriodMonths(period).filter((each) => !closed.includes(each.month))) {
    await closePeriod(tx, tenantId, month)
  }

  const amounts = await amountsIn(tx, chart, period)
  const figures = figuresOf(vatReturnOf(form, amounts), amounts.specialPrepaymentCents)

  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(figures)), input['figures'])) {
    throw new VatReturnChanged(
      'Inzwischen ist in diesen Zeitraum etwas gebucht worden. Bitte die Werte neu laden und mit der Abgabe vergleichen.',
    )
  }

  try {
    await tx.insert(vatReturns).values({
      tenantId,
      ...period,
      filedOn: on,
      payableCents: figures.payableCents,
      figures,
    })
  } catch (error) {
    if (isUniqueViolation(error, 'vat_returns_period')) {
      throw new VatReturnRefused('Für diesen Zeitraum ist schon eine Voranmeldung abgegeben.')
    }

    throw error
  }
}

/**
 * What the special prepayment of a year comes to by the returns of the year
 * before, or null where not all of them are here: then the business works it
 * out from its own papers.
 */
export async function proposedPrepayment(
  tx: TenantTransaction,
  year: number,
): Promise<{ readonly fromCents: number; readonly cents: number } | null> {
  const before = await filedIn(tx, year - 1)
  const months = before.reduce((sum, row) => sum + row.months, 0)

  if (months !== 12) {
    return null
  }

  const fromCents = before.reduce(
    (sum, row) => sum + row.payableCents + (row.figures as VatFigures).specialPrepaymentCents,
    0,
  )

  return { fromCents, cents: specialPrepaymentOf(fromCents) }
}
