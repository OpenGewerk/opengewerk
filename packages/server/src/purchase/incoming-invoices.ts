import {
  accountFor,
  cashDiscountLastDay,
  type Chart,
  chartData,
  isCalendarDay,
  type IsoDate,
  type JobId,
  type JournalEntryId,
  type OpenPayable,
  shippedNumbers,
  type SupplierId,
  type TenantId,
} from '@opengewerk/domain'
import {
  discountOnDay,
  discountWithin,
  type IncomingDiscount,
  incomingDiscountCovered,
  incomingDiscountSteps,
  type IncomingInvoiceId,
  incomingInvoiceProblem,
  type IncomingInvoiceValues,
  type IncomingPosition,
  incomingRates,
  incomingRatesOn,
  type IncomingTax,
  incomingTaxDay,
  incomingTaxes,
  incomingTotals,
  inputVatPurposes,
  type InvoiceParticular,
  invoiceParticulars,
  missingParticulars,
  openOfIncoming,
  type OwnTax,
  ownTaxCents,
  ownTaxDay,
  ownTaxesByRule,
  positionProblem,
  proposedAccount,
  purchaseBookingDay,
  purchasePaymentPosting,
  purchasePosting,
} from '@opengewerk/domain/incoming-invoice'
import { numberKeyOf } from '@opengewerk/domain/received-invoice'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import { holidaySettingOf, holidaysOf } from '../absences/absences.js'
import { chosenChartOf, closedMeanwhile, firstOpenDayFrom } from '../database/document-bookings.js'
import { book, bookingOf, ownAccountsForBooking, reverse } from '../database/journal.js'
import {
  incomingInvoicePositions,
  incomingInvoices,
  incomingPayments,
} from '../database/schema/incoming-invoices.js'
import {
  cashEntries,
  deadlines,
  jobs,
  journalEntries,
  journalLines,
  mailboxFiles,
  ownAccounts,
  receivedInvoices,
  suppliers,
} from '../database/schema/index.js'
import { parameterAt } from '../database/parameters.js'
import { incomingPaymentKind } from '../deadlines/may-answer.js'
import { notRestricted } from '../privacy/customer-erasure.js'

/**
 * Incoming invoices (#338): entered from an e-invoice or a paper, approved and
 * booked with that, paid out of the bank or the cash, each step in one transaction. What
 * an invoice asks for and how it books is in `domain`; here it meets the
 * supplier, the jobs, the chart and the books of the business.
 */

/** Something the request cannot have, with the sentence that says why. */
export class IncomingInvoiceRefused extends Error {}

/** The invoice is another one by now than the form showed. */
export class IncomingInvoiceChanged extends Error {}

type InvoiceRow = typeof incomingInvoices.$inferSelect

export const incomingInvoicesPerPage = 50

/** The longest reason somebody gives for turning an invoice down or cancelling it. */
const longestReason = 500

// --- Reading what a form sends -------------------------------------------------------------

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const dayOf = (value: unknown): IsoDate | null =>
  value === null || value === undefined || value === '' ? null : (textOf(value) as IsoDate)

function positionsOf(value: unknown): readonly IncomingPosition[] {
  if (!Array.isArray(value)) {
    return []
  }

  // Refused and not cut short: the invoice would be kept with another sum.
  if (value.length > 100) {
    throw new IncomingInvoiceRefused('Eine Rechnung hat hier höchstens 100 Beträge.')
  }

  return value.map((each: unknown) => {
    const part = (typeof each === 'object' && each !== null ? each : {}) as Record<string, unknown>
    const tax = part['tax'] as IncomingTax

    if (!incomingTaxes.includes(tax)) {
      throw new IncomingInvoiceRefused('Zu jedem Betrag gehört, wie er besteuert ist.')
    }

    return {
      account: textOf(part['account']),
      tax,
      netCents: part['netCents'] as number,
      taxCents: part['taxCents'] as number,
      jobId: typeof part['jobId'] === 'string' ? part['jobId'].toLowerCase() : null,
    }
  })
}

function discountsOf(value: unknown): readonly IncomingDiscount[] {
  if (!Array.isArray(value)) {
    return []
  }

  if (value.length > 10) {
    throw new IncomingInvoiceRefused('Eine Rechnung hat hier höchstens zehn Skontostufen.')
  }

  return value.map((each: unknown) => {
    const discount = (typeof each === 'object' && each !== null ? each : {}) as Record<
      string,
      unknown
    >

    return {
      until: textOf(discount['until']) as IsoDate,
      hundredths: discount['hundredths'] as number,
      baseCents: (discount['baseCents'] ?? null) as number | null,
    }
  })
}

function valuesOf(input: Readonly<Record<string, unknown>>): IncomingInvoiceValues {
  // Whether money goes out or comes in is never guessed.
  if (typeof input['creditNote'] !== 'boolean') {
    throw new IncomingInvoiceRefused('Es fehlt, ob es eine Rechnung oder eine Gutschrift ist.')
  }

  return {
    supplierId: textOf(input['supplierId']).toLowerCase(),
    number: textOf(input['number']).trim(),
    creditNote: input['creditNote'],
    issuedOn: textOf(input['issuedOn']) as IsoDate,
    suppliedOn: dayOf(input['suppliedOn']),
    receivedOn: textOf(input['receivedOn']) as IsoDate,
    dueOn: dayOf(input['dueOn']),
    discounts: discountsOf(input['discounts']),
    positions: positionsOf(input['positions']),
  }
}

function particularsIn(value: unknown): InvoiceParticular[] {
  const shown = new Set(Array.isArray(value) ? value : [])

  return invoiceParticulars.filter((each) => shown.has(each))
}

/**
 * Holds what an invoice names against the business: the values themselves, the
 * supplier, held so that nobody takes it out meanwhile, every job and every
 * account.
 */
async function checked(
  tx: TenantTransaction,
  values: IncomingInvoiceValues,
  today: IsoDate,
): Promise<void> {
  const rates = isCalendarDay(values.issuedOn)
    ? incomingRatesOn(incomingTaxDay(values))
    : { standard: 1900, reduced: 700 }

  if (rates === null) {
    throw new IncomingInvoiceRefused(
      'Für den Tag der Leistung kennt OpenGewerk keinen Steuersatz, er liegt zu weit zurück. Bitte das Datum prüfen.',
    )
  }

  const problem = incomingInvoiceProblem(values, today, rates)

  if (problem !== null) {
    throw new IncomingInvoiceRefused(problem)
  }

  const [supplier] = isUuid(values.supplierId)
    ? await tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, values.supplierId as SupplierId), isNull(suppliers.deletedAt)))
        // Not only its key: taking a supplier out is a change of its row.
        .for('share')
    : []

  if (!supplier) {
    throw new IncomingInvoiceRefused('Den Lieferanten gibt es nicht. Bitte einen wählen.')
  }

  const named = [...new Set(values.positions.flatMap((each) => each.jobId ?? []))]

  if (named.some((id) => !isUuid(id))) {
    throw new IncomingInvoiceRefused('Einen der Aufträge gibt es nicht.')
  }

  if (named.length > 0) {
    const found = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(inArray(jobs.id, named as JobId[]), isNull(jobs.deletedAt)))
      // Only its key: devices change jobs all day, and the costs of one taken
      // out right after this are costs all the same.
      .for('key share')

    if (found.length < named.length) {
      throw new IncomingInvoiceRefused('Einen der Aufträge gibt es nicht.')
    }
  }

  const chart = await chosenChartOf(tx)

  if (chart === null) {
    throw new IncomingInvoiceRefused(
      'Eine Eingangsrechnung braucht die Konten des Betriebs. Erst unter „Einstellungen“ den Kontenrahmen wählen.',
    )
  }

  await accountsChecked(tx, chart, values.positions, purchaseBookingDay(values))
}

async function accountsChecked(
  tx: TenantTransaction,
  chart: Chart,
  positions: readonly IncomingPosition[],
  day: IsoDate,
): Promise<void> {
  const own = await ownAccountsForBooking(tx, chart)

  for (const position of positions) {
    const problem = positionProblem(chart, position, own, day)

    if (problem !== null) {
      throw new IncomingInvoiceRefused(problem)
    }
  }
}

// --- What the form starts from -------------------------------------------------------------

/** An account a part of an invoice may go to, with the taxes it can be booked with there. */
export interface IncomingAccount {
  readonly number: string
  readonly name: string
  readonly taxes: readonly IncomingTax[]
}

/**
 * What the form offers: the suppliers, for whoever enters invoices may not see
 * their price lists and gets them from nowhere else, the accounts an invoice
 * may go to in the chart of the business, the one proposed for each tax, and
 * the rates of the day. Without a chart there are no accounts, and no invoice
 * can be entered yet.
 */
export async function incomingInvoiceForm(tx: TenantTransaction, today: IsoDate) {
  const chart = await chosenChartOf(tx)
  const rates = incomingRates(today)
  const known = await tx
    .select({ id: suppliers.id, name: suppliers.name })
    .from(suppliers)
    .where(isNull(suppliers.deletedAt))
    .orderBy(sql`lower(${suppliers.name})`, asc(suppliers.id))

  if (chart === null) {
    return { chart: null, rates, suppliers: known, accounts: [], proposed: null }
  }

  const shipped = shippedNumbers(chart)
  // One the business added before OpenGewerk brought it is the one it brings.
  const own = (
    await tx
      .select({ number: ownAccounts.number, name: ownAccounts.name })
      .from(ownAccounts)
      .where(eq(ownAccounts.chart, chart))
  ).filter((account) => !shipped.has(account.number))
  const numbers = new Set(own.map((account) => account.number))
  const accounts: readonly IncomingAccount[] = [
    ...chartData(chart).accounts.filter(
      (account) =>
        account.validFrom <= today && (account.validUntil === null || today <= account.validUntil),
    ),
    ...own,
  ]
    .map(({ number, name }) => ({
      number,
      name,
      taxes: incomingTaxes.filter(
        (tax) => positionProblem(chart, { account: number, tax }, numbers, today) === null,
      ),
    }))
    .filter((account) => account.taxes.length > 0)
    .sort((left, right) => left.number.localeCompare(right.number))

  return {
    chart,
    rates,
    suppliers: known,
    accounts,
    proposed: Object.fromEntries(
      incomingTaxes.map((tax) => [tax, proposedAccount(chart, tax, today)]),
    ) as Record<IncomingTax, string>,
  }
}

/**
 * The supplier an e-invoice is from: the one its last invoice was entered for,
 * since that is what somebody chose, else the one supplier of the same name.
 */
export async function supplierOfReceived(
  tx: TenantTransaction,
  receivedInvoiceId: string,
): Promise<string | null> {
  if (!isUuid(receivedInvoiceId)) {
    return null
  }

  const [received] = await tx
    .select({ sellerKey: receivedInvoices.sellerKey, sellerName: receivedInvoices.sellerName })
    .from(receivedInvoices)
    .where(eq(receivedInvoices.id, receivedInvoiceId as never))

  if (!received) {
    return null
  }

  if (received.sellerKey !== null) {
    const [before] = await tx
      .select({ supplierId: incomingInvoices.supplierId })
      .from(incomingInvoices)
      .innerJoin(receivedInvoices, eq(receivedInvoices.id, incomingInvoices.receivedInvoiceId))
      .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
      .where(and(eq(receivedInvoices.sellerKey, received.sellerKey), isNull(suppliers.deletedAt)))
      .orderBy(desc(incomingInvoices.createdAt))
      .limit(1)

    if (before) {
      return before.supplierId
    }
  }

  const named = await tx
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(
      and(
        isNull(suppliers.deletedAt),
        sql`lower(regexp_replace(btrim(${suppliers.name}), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(${received.sellerName ?? ''}), '\\s+', ' ', 'g'))`,
      ),
    )
    .limit(2)

  // Two of the same name: somebody has to say which.
  return named.length === 1 ? (named[0]?.id ?? null) : null
}

/**
 * The paper of an invoice nobody sent as an e-invoice, kept with it until it
 * is decided. `keep` writes the row of the file, after the invoice is locked
 * as every step of it locks it first.
 */
export async function attachIncomingFile(
  tx: TenantTransaction,
  id: string,
  version: unknown,
  file: { readonly sha256: string; readonly name: string },
  keep: () => Promise<unknown>,
): Promise<{ readonly id: string } | null> {
  const row = await held(tx, id, version)

  if (row === null) {
    return null
  }

  waits(row)

  if (row.receivedInvoiceId !== null) {
    throw new IncomingInvoiceRefused(
      'Zu dieser Rechnung gehört schon ihre E-Rechnung, eine zweite Datei braucht sie nicht.',
    )
  }

  await keep()
  await tx
    .update(incomingInvoices)
    .set({ fileSha256: file.sha256, fileName: file.name, version: row.version + 1 })
    .where(eq(incomingInvoices.id, row.id))

  return { id: row.id }
}

// --- Entering and changing -----------------------------------------------------------------

/** What an index refused, in words: the same invoice counts once. */
function alreadyEntered(error: unknown): unknown {
  for (let at: unknown = error; at instanceof Error; at = at.cause) {
    const constraint = (at as { constraint?: unknown }).constraint

    if (constraint === 'incoming_invoices_once') {
      return new IncomingInvoiceRefused(
        'Diese Rechnungsnummer ist von diesem Lieferanten schon erfasst.',
      )
    }

    if (constraint === 'incoming_invoices_once_per_file') {
      return new IncomingInvoiceRefused('Diese E-Rechnung ist schon als Eingangsrechnung erfasst.')
    }
  }

  return error
}

function columnsOf(values: IncomingInvoiceValues, particulars: InvoiceParticular[]) {
  const { supplierId, positions, ...rest } = values

  return {
    ...rest,
    ...incomingTotals(positions),
    supplierId: supplierId as SupplierId,
    numberKey: numberKeyOf(values.number) ?? values.number,
    particulars,
  }
}

async function writePositions(
  tx: TenantTransaction,
  tenantId: TenantId,
  invoiceId: IncomingInvoiceId,
  positions: readonly IncomingPosition[],
): Promise<void> {
  await tx.insert(incomingInvoicePositions).values(
    positions.map((each, index) => ({
      tenantId,
      invoiceId,
      position: index + 1,
      account: each.account,
      tax: each.tax,
      netCents: each.netCents,
      taxCents: each.taxCents,
      jobId: each.jobId as JobId | null,
    })),
  )
}

/**
 * One after the other for whoever enters a file that waits and whoever puts it
 * away: each begins where the other ends, and they would wait for each other.
 * The application may not change these rows, and so may not lock them either.
 */
export async function holdMailboxFile(tx: TenantTransaction, id: string): Promise<void> {
  // One file, however its id is written.
  const key = `mailbox-file:${id.toLowerCase()}`

  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}

/** A file that came by mail and waits (#339), or null where it is gone or was never kept. */
export async function mailboxFileOf(tx: TenantTransaction, id: unknown) {
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(mailboxFiles)
        .where(eq(mailboxFiles.id, id as never))
    : []

  return row === undefined || row.fileSha256 === null
    ? null
    : { id: row.id, sha256: row.fileSha256, name: row.fileName, receivedOn: row.receivedOn }
}

export async function enterIncomingInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
): Promise<{ readonly id: string }> {
  const values = valuesOf(input)

  await checked(tx, values, today)

  const from = input['receivedInvoiceId'] ?? null

  if (from !== null) {
    const [received] = isUuid(from)
      ? await tx
          .select({ id: receivedInvoices.id })
          .from(receivedInvoices)
          .where(eq(receivedInvoices.id, from as never))
      : []

    if (!received) {
      throw new IncomingInvoiceRefused('Diese E-Rechnung gibt es nicht.')
    }
  }

  const mailed = input['mailboxFileId'] ?? null

  if (isUuid(mailed)) {
    await holdMailboxFile(tx, mailed)
  }

  const paper = mailed === null ? null : await mailboxFileOf(tx, mailed)

  if (mailed !== null && (paper === null || from !== null)) {
    throw new IncomingInvoiceRefused('Diese Datei ist schon erfasst oder weggelegt.')
  }

  try {
    // In the transaction of the caller: a nested one of drizzle would commit
    // it, for that of a tenant is a connection with its own BEGIN (#1448).
    const [written] = await tx
      .insert(incomingInvoices)
      .values({
        tenantId,
        ...columnsOf(values, particularsIn(input['particulars'])),
        receivedInvoiceId: from as never,
        ...(paper === null ? {} : { fileSha256: paper.sha256, fileName: paper.name }),
      })
      .returning({ id: incomingInvoices.id })

    if (!written) {
      throw new Error('The invoice was not written.')
    }

    await writePositions(tx, tenantId, written.id as IncomingInvoiceId, values.positions)

    // After the invoice names the file: before, the file would go with it.
    if (paper !== null) {
      const taken = await tx
        .delete(mailboxFiles)
        .where(eq(mailboxFiles.id, paper.id))
        .returning({ id: mailboxFiles.id })

      if (taken.length === 0) {
        throw new IncomingInvoiceRefused('Diese Datei ist schon erfasst oder weggelegt.')
      }
    }

    return written
  } catch (error) {
    throw alreadyEntered(error)
  }
}

/** The invoice with its row held, as long as it is the one the form showed. */
async function held(
  tx: TenantTransaction,
  id: string,
  version: unknown,
): Promise<InvoiceRow | null> {
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(incomingInvoices)
        .where(eq(incomingInvoices.id, id as never))
        .for('update')
    : []

  if (!row) {
    return null
  }

  if (row.version !== version) {
    throw new IncomingInvoiceChanged(
      'Die Rechnung hat sich geändert, seit sie hier geöffnet wurde. Bitte neu laden.',
    )
  }

  return row
}

const waits = (row: InvoiceRow) => {
  if (row.state !== 'entered') {
    throw new IncomingInvoiceRefused('Über diese Rechnung ist schon entschieden.')
  }
}

export async function changeIncomingInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
): Promise<{ readonly id: string } | null> {
  const row = await held(tx, id, input['version'])

  if (row === null) {
    return null
  }

  waits(row)

  const values = valuesOf(input)

  await checked(tx, values, today)

  try {
    await tx
      .update(incomingInvoices)
      .set({
        ...columnsOf(values, particularsIn(input['particulars'])),
        version: row.version + 1,
      })
      .where(eq(incomingInvoices.id, row.id))
    await tx.delete(incomingInvoicePositions).where(eq(incomingInvoicePositions.invoiceId, row.id))
    await writePositions(tx, tenantId, row.id as IncomingInvoiceId, values.positions)
  } catch (error) {
    throw alreadyEntered(error)
  }

  return { id: row.id }
}

// --- Deciding ------------------------------------------------------------------------------

async function positionsOfInvoice(
  tx: TenantTransaction,
  id: string,
): Promise<readonly IncomingPosition[]> {
  return tx
    .select({
      account: incomingInvoicePositions.account,
      tax: incomingInvoicePositions.tax,
      netCents: incomingInvoicePositions.netCents,
      taxCents: incomingInvoicePositions.taxCents,
      jobId: incomingInvoicePositions.jobId,
    })
    .from(incomingInvoicePositions)
    .where(eq(incomingInvoicePositions.invoiceId, id as never))
    .orderBy(asc(incomingInvoicePositions.position))
}

/**
 * How the business stands to the tax of an invoice it approves: whether it
 * deducts it, and the rates of what it owes itself.
 */
async function taxationOf(tx: TenantTransaction, row: InvoiceRow) {
  const day = incomingTaxDay({
    issuedOn: row.issuedOn as IsoDate,
    suppliedOn: row.suppliedOn as IsoDate | null,
  })

  return {
    deducts: (await parameterAt(tx, 'small_business.claimed', day))?.value !== 1,
    rates: incomingRates(day),
  }
}

/**
 * Whether the tax an invoice shows is not deducted, for it lacks what it has
 * to show: once the corrected one is there, this one is cancelled and entered
 * anew. A credit note takes tax back whatever it shows (section 17 UStG), for
 * it does not say which invoice it belongs to; the help says how to enter one
 * to an invoice whose tax was not deducted.
 */
const taxWithheld = (
  row: Pick<InvoiceRow, 'creditNote' | 'particulars' | 'grossCents'>,
  positions: readonly Pick<IncomingPosition, 'tax'>[],
): boolean =>
  !row.creditNote &&
  missingParticulars(new Set(row.particulars), row.grossCents, positions).length > 0

/**
 * Refuses to approve or cancel an invoice with goods at the zero rate where the
 * month they stand in was closed meanwhile (`closedMeanwhile`): they have no
 * booking the database could refuse. A credit note counts with its booking.
 */
async function zeroGoodsPlaced(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  row: InvoiceRow,
  positions: readonly Pick<IncomingPosition, 'tax'>[],
): Promise<void> {
  if (row.creditNote || !positions.some(({ tax }) => tax === 'eu_zero')) {
    return
  }

  const arises = ownTaxDay(
    { issuedOn: row.issuedOn as IsoDate, suppliedOn: row.suppliedOn as IsoDate | null },
    'eu_zero',
  )

  if (await closedMeanwhile(tx, tenantId, chart, arises)) {
    throw new IncomingInvoiceChanged(
      'Gerade wurde ein Monat festgeschrieben, in den diese Rechnung gehört. Bitte noch einmal versuchen.',
    )
  }
}

/**
 * Approves an invoice and books it, in one transaction: no approved invoice
 * without its booking. The day it counts from is the first on which the supply
 * is made and the invoice is there, or the first after it in an open month.
 * A tax the business owes itself arises with the invoice or the service and not
 * when the invoice came (`ownTaxDay`): on another day, it gets a booking of its
 * own, and a service one beside that of the others, also on the same day, so
 * that each booking says whose tax it holds (#1349).
 */
export async function approveIncomingInvoice(
  tx: TenantTransaction,
  identity: { readonly tenantId: TenantId; readonly userId: string },
  id: string,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
): Promise<{ readonly id: string } | null> {
  const row = await held(tx, id, input['version'])

  if (row === null) {
    return null
  }

  waits(row)

  const chart = await chosenChartOf(tx)

  if (chart === null) {
    throw new IncomingInvoiceRefused(
      'Mit der Freigabe wird die Rechnung gebucht. Erst unter „Einstellungen“ den Kontenrahmen wählen.',
    )
  }

  const days = {
    issuedOn: row.issuedOn as IsoDate,
    suppliedOn: row.suppliedOn as IsoDate | null,
    receivedOn: row.receivedOn as IsoDate,
  }
  const day = purchaseBookingDay(days)

  if (day > today) {
    throw new IncomingInvoiceRefused(
      'Die Leistung liegt noch in der Zukunft. Vorher lässt sich die Rechnung nicht buchen.',
    )
  }

  const positions = await positionsOfInvoice(tx, row.id)
  const taxation = await taxationOf(tx, row)
  const withheld = taxWithheld(row, positions)
  const bookedOn = await firstOpenDayFrom(tx, chart, day)
  /** The day taxes the business owes itself are booked on by themselves, or null: with the invoice. */
  const apartOn = async (taxes: readonly [OwnTax, ...OwnTax[]]): Promise<IsoDate | null> => {
    // A credit note lessens the tax where it changes the price (section 17 (1) UStG).
    const owes = positions.some(
      (each) => taxes.some((tax) => tax === each.tax) && ownTaxCents(each, taxation.rates) > 0,
    )
    const on =
      owes && !row.creditNote
        ? await firstOpenDayFrom(tx, chart, ownTaxDay(days, taxes[0]))
        : bookedOn

    return on === bookedOn ? null : on
  }
  const serviceOn = await apartOn(ownTaxesByRule.service)
  const othersOn = await apartOn(ownTaxesByRule.others)

  await accountsChecked(tx, chart, positions, day)

  const booking = async (
    on: IsoDate,
    part: { readonly asked: boolean; readonly owed: readonly OwnTax[] },
  ) =>
    book(tx, {
      tenantId: identity.tenantId,
      chart,
      draft: purchasePosting(chart, {
        bookedOn: on,
        documentDate: days.issuedOn,
        number: row.number,
        creditNote: row.creditNote,
        positions,
        ...taxation,
        withheld,
        ...part,
      }),
    })
  const entry = await booking(bookedOn, {
    asked: true,
    owed: [
      ...(serviceOn === null ? ownTaxesByRule.service : []),
      ...(othersOn === null ? ownTaxesByRule.others : []),
    ],
  })
  const ownTax =
    othersOn === null
      ? null
      : await booking(othersOn, { asked: false, owed: ownTaxesByRule.others })
  const serviceTax =
    serviceOn === null
      ? null
      : await booking(serviceOn, { asked: false, owed: ownTaxesByRule.service })

  await zeroGoodsPlaced(tx, identity.tenantId, chart, row, positions)

  await tx
    .update(incomingInvoices)
    .set({
      state: 'approved',
      journalEntryId: entry.id,
      ownTaxEntryId: ownTax?.id ?? null,
      serviceTaxEntryId: serviceTax?.id ?? null,
      decidedBy: identity.userId,
      decidedAt: new Date(),
      version: row.version + 1,
    })
    .where(eq(incomingInvoices.id, row.id))

  return { id: row.id }
}

function reasonOf(input: Readonly<Record<string, unknown>>): string {
  const reason = textOf(input['reason']).trim()

  if (reason === '' || [...reason].length > longestReason) {
    throw new IncomingInvoiceRefused(
      `Bitte einen Grund nennen, mit höchstens ${String(longestReason)} Zeichen.`,
    )
  }

  return reason
}

export async function rejectIncomingInvoice(
  tx: TenantTransaction,
  identity: { readonly userId: string },
  id: string,
  input: Readonly<Record<string, unknown>>,
): Promise<{ readonly id: string } | null> {
  const row = await held(tx, id, input['version'])

  if (row === null) {
    return null
  }

  waits(row)
  await tx
    .update(incomingInvoices)
    .set({
      state: 'rejected',
      reason: reasonOf(input),
      decidedBy: identity.userId,
      decidedAt: new Date(),
      version: row.version + 1,
    })
    .where(eq(incomingInvoices.id, row.id))

  return { id: row.id }
}

/** The bookings of an approved invoice: of what it asks for, and of the taxes with a day of their own. */
const bookingsOf = (
  row: Pick<InvoiceRow, 'journalEntryId' | 'ownTaxEntryId' | 'serviceTaxEntryId'>,
): readonly string[] =>
  [row.journalEntryId, row.ownTaxEntryId, row.serviceTaxEntryId].filter((id) => id !== null)

async function reversed(
  tx: TenantTransaction,
  tenantId: TenantId,
  entryId: string,
  on?: IsoDate,
): Promise<void> {
  const chart = await chosenChartOf(tx)
  const original = await bookingOf(tx, entryId as JournalEntryId)

  if (chart === null || original === null || original.reversedBy !== null) {
    throw new Error(`The booking ${entryId} cannot be reversed.`)
  }

  await reverse(
    tx,
    tenantId,
    original,
    chart,
    await firstOpenDayFrom(tx, chart, on ?? (original.bookedOn as IsoDate)),
  )
}

/** Cancels an approved invoice and its booking, once nothing is paid on it any more. */
export async function cancelIncomingInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: Readonly<Record<string, unknown>>,
): Promise<{ readonly id: string } | null> {
  const row = await held(tx, id, input['version'])

  if (row === null) {
    return null
  }

  if (row.state !== 'approved' || row.journalEntryId === null) {
    throw new IncomingInvoiceRefused('Stornieren lässt sich nur eine freigegebene Rechnung.')
  }

  const reason = reasonOf(input)

  if ((await livingPayments(tx, [row.id])).length > 0) {
    throw new IncomingInvoiceRefused(
      'Auf diese Rechnung ist schon etwas bezahlt. Erst die Zahlung stornieren, dann die Rechnung.',
    )
  }

  for (const entryId of bookingsOf(row)) {
    await reversed(tx, tenantId, entryId)
  }

  const chart = await chosenChartOf(tx)

  if (chart !== null) {
    await zeroGoodsPlaced(tx, tenantId, chart, row, await positionsOfInvoice(tx, row.id))
  }

  await tx
    .update(incomingInvoices)
    .set({ state: 'cancelled', reason, version: row.version + 1 })
    .where(eq(incomingInvoices.id, row.id))

  return { id: row.id }
}

// --- Paying --------------------------------------------------------------------------------

/**
 * What of the tax of an approved invoice was deducted, read off its bookings:
 * the setting may have changed since, back to a day before it, and a discount
 * takes back what was booked and not what would be today.
 */
async function wasDeducted(tx: TenantTransaction, chart: Chart, row: InvoiceRow) {
  const lines = await tx
    .select({ account: journalLines.account, bookedOn: journalEntries.bookedOn })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(inArray(journalLines.entryId, bookingsOf(row) as never[]))

  const on = (purposes: readonly (typeof inputVatPurposes)[number][]) =>
    lines.some((line) =>
      purposes.some(
        (purpose) => accountFor(chart, purpose, line.bookedOn as IsoDate).number === line.account,
      ),
    )

  return {
    deducts: on(inputVatPurposes),
    withheld: !on(['input_vat_standard', 'input_vat_reduced']),
  }
}

async function livingPayments(tx: TenantTransaction, invoiceIds: readonly string[]) {
  const rows = await tx
    .select({
      id: incomingPayments.id,
      invoiceId: incomingPayments.invoiceId,
      paidOn: incomingPayments.paidOn,
      amountCents: incomingPayments.amountCents,
      discountCents: incomingPayments.discountCents,
    })
    .from(incomingPayments)
    .where(
      and(
        // One parameter for the list, however many invoices are open.
        sql`${incomingPayments.invoiceId} = any(${`{${invoiceIds.join(',')}}`}::uuid[])`,
        isNull(incomingPayments.cancelledAt),
      ),
    )
    .orderBy(asc(incomingPayments.paidOn), asc(incomingPayments.createdAt))

  return rows.map((payment) => ({ ...payment, paidOn: payment.paidOn as IsoDate }))
}

/** The payments that count, by the invoice they are on. */
async function livingPaymentsBy(tx: TenantTransaction, invoiceIds: readonly string[]) {
  const found = new Map<string, Awaited<ReturnType<typeof livingPayments>>>()

  for (const payment of invoiceIds.length === 0 ? [] : await livingPayments(tx, invoiceIds)) {
    found.set(payment.invoiceId, [...(found.get(payment.invoiceId) ?? []), payment])
  }

  return found
}

/**
 * Records what was paid on an approved invoice, with the discount taken, and
 * books it: out of the bank, or out of the cash for `payIncomingInvoiceInCash`,
 * which writes the line of the cash book to it. `version` is that of the invoice the form
 * showed: every payment counts it up, so that the same payment sent twice, or
 * two people paying at once, pay once.
 */
export async function payIncomingInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
  from: 'bank' | 'cash' = 'bank',
): Promise<{ readonly id: string; readonly creditNote: boolean } | null> {
  const row = await held(tx, id, input['version'])

  if (row === null) {
    return null
  }

  if (row.state !== 'approved') {
    throw new IncomingInvoiceRefused('Bezahlt wird nur eine freigegebene Rechnung.')
  }

  const paidOn = input['paidOn']
  const amountCents = input['amountCents'] as number
  const discountCents = (input['discountCents'] ?? 0) as number

  if (!isCalendarDay(paidOn) || paidOn > today) {
    throw new IncomingInvoiceRefused('Es fehlt der Tag der Zahlung, oder er liegt in der Zukunft.')
  }

  if (paidOn < row.issuedOn) {
    throw new IncomingInvoiceRefused('Bezahlt wird frühestens am Rechnungsdatum.')
  }

  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new IncomingInvoiceRefused('Der Betrag ist größer als null.')
  }

  if (!Number.isSafeInteger(discountCents) || discountCents < 0) {
    throw new IncomingInvoiceRefused('Das Skonto ist ein Betrag ab null.')
  }

  const before = await livingPayments(tx, [row.id])
  const open = openOfIncoming(row.grossCents, before)

  // What the page of the bank showed (#333), which books on the invoice as it is, in whatever version.
  if (input['openCents'] !== undefined && input['openCents'] !== open) {
    throw new IncomingInvoiceRefused(
      `Auf der Rechnung ${row.number} ist inzwischen ein anderer Betrag offen. Bitte noch einmal ansehen und dann buchen.`,
    )
  }

  if (amountCents + discountCents > open) {
    throw new IncomingInvoiceRefused('Das ist mehr, als auf der Rechnung noch offen ist.')
  }

  if (discountCents > 0) {
    if (row.creditNote) {
      throw new IncomingInvoiceRefused('Auf eine Gutschrift gibt es kein Skonto.')
    }

    const steps = incomingDiscountSteps(row, holidaysOf(await holidaySettingOf(tx)))

    if (discountOnDay(steps, paidOn) === null) {
      throw new IncomingInvoiceRefused('An diesem Tag ist die Skontofrist vorbei.')
    }

    const most = discountWithin(
      { grossCents: row.grossCents, steps, payments: before },
      paidOn,
      amountCents + discountCents,
    )

    if (discountCents > most) {
      throw new IncomingInvoiceRefused(
        'Das ist mehr Skonto, als der Lieferant auf diese Zahlung einräumt.',
      )
    }
  }

  const chart = await chosenChartOf(tx)

  if (chart === null) {
    throw new Error('An approved invoice has its booking, and the business no chart.')
  }

  const entry = await book(tx, {
    tenantId,
    chart,
    draft: purchasePaymentPosting(chart, {
      bookedOn: await firstOpenDayFrom(tx, chart, paidOn),
      documentDate: paidOn,
      number: row.number,
      creditNote: row.creditNote,
      amountCents,
      discountCents,
      from,
      positions: await positionsOfInvoice(tx, row.id),
      ...(await taxationOf(tx, row)),
      ...(await wasDeducted(tx, chart, row)),
    }),
  })
  const [written] = await tx
    .insert(incomingPayments)
    .values({
      tenantId,
      invoiceId: row.id,
      paidOn,
      amountCents,
      discountCents,
      journalEntryId: entry.id,
    })
    .returning({ id: incomingPayments.id })

  if (!written) {
    throw new Error('The payment was not written.')
  }

  await counted(tx, row.id)

  return { id: written.id, creditNote: row.creditNote }
}

/** Counts the invoice up: a form that showed it before shows another one. */
async function counted(tx: TenantTransaction, invoiceId: string): Promise<void> {
  await tx
    .update(incomingInvoices)
    .set({ version: sql`${incomingInvoices.version} + 1` })
    .where(eq(incomingInvoices.id, invoiceId as never))
}

/**
 * Cancels a payment as a whole, with its discount and its booking. One out of
 * the cash is cancelled by the reversal of its line alone (#1324), and then
 * booked on the day of that reversal, so that the account follows the book.
 */
export async function cancelIncomingPayment(
  tx: TenantTransaction,
  identity: { readonly tenantId: TenantId; readonly userId: string | null },
  invoiceId: string,
  paymentId: string,
  reversedLineOn?: IsoDate,
): Promise<{ readonly id: string } | null> {
  // The invoice first, as paying it and cancelling it lock it.
  const [invoice] = isUuid(invoiceId)
    ? await tx
        .select()
        .from(incomingInvoices)
        .where(eq(incomingInvoices.id, invoiceId as never))
        .for('update')
    : []
  const [payment] =
    invoice && isUuid(paymentId)
      ? await tx
          .select()
          .from(incomingPayments)
          .where(
            and(
              eq(incomingPayments.id, paymentId as never),
              eq(incomingPayments.invoiceId, invoice.id),
            ),
          )
      : []

  if (!invoice || !payment) {
    return null
  }

  if (payment.cancelledAt !== null) {
    throw new IncomingInvoiceRefused('Diese Zahlung ist schon storniert.')
  }

  if (reversedLineOn === undefined) {
    const [line] = await tx
      .select({ number: cashEntries.number })
      .from(cashEntries)
      .where(eq(cashEntries.incomingPaymentId, payment.id))

    if (line) {
      throw new IncomingInvoiceRefused(
        `Diese Zahlung kam aus der Kasse. Storniert wird sie im Kassenbuch, mit der Zeile Nr. ${String(line.number)}.`,
      )
    }
  }

  // One paid later may have taken the discount this one earned and left out.
  // Where that fitted no more before, after the holidays were set anew, either goes.
  const payments = await livingPayments(tx, [invoice.id])
  const steps = incomingDiscountSteps(invoice, holidaysOf(await holidaySettingOf(tx)))
  const covered = (counted: typeof payments) =>
    incomingDiscountCovered({ grossCents: invoice.grossCents, steps, payments: counted })

  if (covered(payments) && !covered(payments.filter((each) => each.id !== payment.id))) {
    throw new IncomingInvoiceRefused(
      'Eine andere Zahlung hat das Skonto mitgenommen, das auf diese entfiel. Bitte zuerst die andere stornieren, dann diese.',
    )
  }

  // Marked done by hand, its deadline would stay so while the invoice is owed
  // again; dropped, the engine opens it anew. Ahead of the booking, for the
  // engine takes the two in this order as well.
  await tx
    .update(deadlines)
    .set({ status: 'dropped', closedBy: null, updatedAt: new Date() })
    .where(
      and(
        eq(deadlines.kind, incomingPaymentKind),
        eq(deadlines.sourceId, invoice.id as never),
        eq(deadlines.status, 'done'),
      ),
    )
  await reversed(tx, identity.tenantId, payment.journalEntryId, reversedLineOn)
  await tx
    .update(incomingPayments)
    .set({ cancelledAt: new Date(), cancelledBy: identity.userId })
    .where(eq(incomingPayments.id, payment.id))
  await counted(tx, payment.invoiceId)

  return { id: payment.id }
}

// --- Reading -------------------------------------------------------------------------------

const listed = {
  id: incomingInvoices.id,
  supplierId: incomingInvoices.supplierId,
  supplierName: suppliers.name,
  number: incomingInvoices.number,
  creditNote: incomingInvoices.creditNote,
  issuedOn: incomingInvoices.issuedOn,
  receivedOn: incomingInvoices.receivedOn,
  dueOn: incomingInvoices.dueOn,
  discounts: incomingInvoices.discounts,
  grossCents: incomingInvoices.grossCents,
  state: incomingInvoices.state,
  version: incomingInvoices.version,
} as const

/** What is paid and taken off per invoice, out of the payments that count. */
async function openBy(
  tx: TenantTransaction,
  rows: readonly { readonly id: string; readonly grossCents: number }[],
): Promise<ReadonlyMap<string, number>> {
  const paid = await livingPaymentsBy(
    tx,
    rows.map((row) => row.id),
  )

  return new Map(
    rows.map((row) => [row.id, openOfIncoming(row.grossCents, paid.get(row.id) ?? [])]),
  )
}

/** The day an invoice is to be paid: due on a day off, on the next working day (section 193 BGB). */
const payableUntil = (dueOn: string | null, holiday: (on: IsoDate) => boolean) =>
  dueOn === null ? null : cashDiscountLastDay(dueOn as IsoDate, holiday)

/** Whether that day is over, said alike in every list and on the invoice itself. */
function isOverdue(dueOn: string | null, holiday: (on: IsoDate) => boolean, today: IsoDate) {
  const until = payableUntil(dueOn, holiday)

  return until !== null && until < today
}

/** A page of the invoices, the newest first, all of them or those in one state. */
export async function incomingInvoicesOf(
  tx: TenantTransaction,
  page: number,
  state: InvoiceRow['state'] | null,
  today: IsoDate,
) {
  const rows = await tx
    .select(listed)
    .from(incomingInvoices)
    .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
    .where(state === null ? undefined : eq(incomingInvoices.state, state))
    .orderBy(desc(incomingInvoices.createdAt), desc(incomingInvoices.id))
    .limit(incomingInvoicesPerPage + 1)
    .offset(page * incomingInvoicesPerPage)
  const shown = rows.slice(0, incomingInvoicesPerPage)
  const open = await openBy(tx, shown)
  const holiday = holidaysOf(await holidaySettingOf(tx))

  return {
    invoices: shown.map((row) => ({
      ...row,
      overdue: isOverdue(row.dueOn, holiday, today),
      openCents: row.state === 'approved' ? (open.get(row.id) ?? 0) : null,
    })),
    more: rows.length > incomingInvoicesPerPage,
  }
}

export async function incomingInvoice(tx: TenantTransaction, id: string, today: IsoDate) {
  const [row] = isUuid(id)
    ? await tx
        .select({ invoice: incomingInvoices, supplierName: suppliers.name })
        .from(incomingInvoices)
        .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
        .where(eq(incomingInvoices.id, id as never))
    : []

  if (!row) {
    return null
  }

  const { tenantId: _, numberKey: __, ...invoice } = row.invoice
  const positions = await tx
    .select({
      account: incomingInvoicePositions.account,
      tax: incomingInvoicePositions.tax,
      netCents: incomingInvoicePositions.netCents,
      taxCents: incomingInvoicePositions.taxCents,
      jobId: incomingInvoicePositions.jobId,
      jobNumber: jobs.number,
      // Often with the name of the customer in it, and then not for one who is restricted (#326).
      jobDesignation: sql<
        string | null
      >`case when ${notRestricted(sql`${jobs.customerId}`)} then ${jobs.designation} end`,
    })
    .from(incomingInvoicePositions)
    .leftJoin(jobs, eq(jobs.id, incomingInvoicePositions.jobId))
    .where(eq(incomingInvoicePositions.invoiceId, row.invoice.id))
    .orderBy(asc(incomingInvoicePositions.position))
  const payments = await tx
    .select({
      id: incomingPayments.id,
      paidOn: incomingPayments.paidOn,
      amountCents: incomingPayments.amountCents,
      discountCents: incomingPayments.discountCents,
      createdBy: incomingPayments.createdBy,
      cancelledAt: incomingPayments.cancelledAt,
      cancelledBy: incomingPayments.cancelledBy,
      /** The line of the cash book, for one that was paid out of the cash (#1324). */
      cashNumber: cashEntries.number,
    })
    .from(incomingPayments)
    .leftJoin(cashEntries, eq(cashEntries.incomingPaymentId, incomingPayments.id))
    .where(eq(incomingPayments.invoiceId, row.invoice.id))
    .orderBy(asc(incomingPayments.paidOn), asc(incomingPayments.createdAt))

  const holiday = holidaysOf(await holidaySettingOf(tx))

  return {
    ...invoice,
    supplierName: row.supplierName,
    overdue: isOverdue(invoice.dueOn, holiday, today),
    positions,
    payments,
    // Each discount with its last day and its cents, for the day of a payment.
    discountSteps: incomingDiscountSteps(invoice, holiday),
    openCents:
      invoice.state === 'approved'
        ? openOfIncoming(
            invoice.grossCents,
            payments.filter((each) => each.cancelledAt === null),
          )
        : null,
    missing: missingParticulars(new Set(invoice.particulars), invoice.grossCents, positions),
    // Nothing is withheld from a business that deducts no tax, nor where none is shown.
    taxWithheld:
      taxWithheld(invoice, positions) &&
      positions.some(({ tax, taxCents }) => tax !== 'import' && taxCents > 0) &&
      (await taxationOf(tx, row.invoice)).deducts,
  }
}

/**
 * Every approved invoice with something open, and every credit note of a
 * supplier, as a transaction of the bank is matched with them (#333): with
 * the discount that pays all of it on a day.
 */
export async function openPayables(tx: TenantTransaction): Promise<OpenPayable[]> {
  const settled = sql<string>`coalesce((select sum(p.amount_cents + p.discount_cents) from incoming_payments p
    where p.invoice_id = ${incomingInvoices.id} and p.cancelled_at is null), 0)`
  const rows = await tx
    .select({ ...listed, settled })
    .from(incomingInvoices)
    .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
    .where(
      and(eq(incomingInvoices.state, 'approved'), sql`${incomingInvoices.grossCents} > ${settled}`),
    )
  const holiday = holidaysOf(await holidaySettingOf(tx))
  const paid = await livingPaymentsBy(
    tx,
    rows.map((row) => row.id),
  )

  return rows.map((row) => {
    const openCents = row.grossCents - Number(row.settled)
    const steps = row.creditNote ? [] : incomingDiscountSteps(row, holiday)

    return {
      invoiceId: row.id,
      number: row.number,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      creditNote: row.creditNote,
      openCents,
      discountOn: (day) =>
        discountWithin(
          { grossCents: row.grossCents, steps, payments: paid.get(row.id) ?? [] },
          day,
          openCents,
        ),
    }
  })
}

/**
 * What to pay: every approved invoice with something open, the one to pay
 * first at the top. The day to pay by is the last one with a discount, while
 * there is one, and else the day it is due; one without either comes last.
 *
 * What is open the database adds up: a paid invoice stays approved, and after
 * years those are nearly all of them. With `only`, that invoice alone.
 */
export async function paymentProposal(tx: TenantTransaction, today: IsoDate, only?: string) {
  const settled = tx
    .select({
      invoiceId: incomingPayments.invoiceId,
      cents:
        sql<string>`sum(${incomingPayments.amountCents} + ${incomingPayments.discountCents})`.as(
          'settled_cents',
        ),
    })
    .from(incomingPayments)
    .where(
      and(
        isNull(incomingPayments.cancelledAt),
        only === undefined ? undefined : eq(incomingPayments.invoiceId, only as never),
      ),
    )
    .groupBy(incomingPayments.invoiceId)
    .as('settled')
  const openCents = sql<string>`${incomingInvoices.grossCents} - coalesce(${settled.cents}, 0)`
  const rows = await tx
    .select({ ...listed, openCents: openCents.mapWith(Number) })
    .from(incomingInvoices)
    .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
    .leftJoin(settled, eq(settled.invoiceId, incomingInvoices.id))
    .where(
      and(
        eq(incomingInvoices.state, 'approved'),
        sql`${openCents} > 0`,
        only === undefined ? undefined : eq(incomingInvoices.id, only as never),
      ),
    )
    .orderBy(sql`${incomingInvoices.dueOn} nulls last`, asc(incomingInvoices.id))
  const holiday = holidaysOf(await holidaySettingOf(tx))
  const paid = await livingPaymentsBy(
    tx,
    rows.map((row) => row.id),
  )

  return rows
    .map((row) => {
      const steps = row.creditNote ? [] : incomingDiscountSteps(row, holiday)
      const discount = discountOnDay(steps, today)
      const due = payableUntil(row.dueOn, holiday)

      return {
        ...row,
        discountCents: discountWithin(
          { grossCents: row.grossCents, steps, payments: paid.get(row.id) ?? [] },
          today,
          row.openCents,
        ),
        discountUntil: discount?.lastDay ?? null,
        // Due before the discount ends, it is paid by the day it is due.
        payBy: [discount?.lastDay ?? null, due].filter((day) => day !== null).toSorted()[0] ?? null,
        overdue: isOverdue(row.dueOn, holiday, today),
      }
    })
    .sort((left, right) => (left.payBy ?? '9999').localeCompare(right.payBy ?? '9999'))
}
