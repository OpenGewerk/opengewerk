import {
  type AccountDay,
  addDays,
  balanceOf,
  berlinDay,
  correctionOf,
  countedOnce,
  daysBeside,
  daysWithoutAgreedHours,
  type IsoDate,
  isPayrollProgram,
  kindsWithNumber,
  minutesOfPiece,
  monthAfter,
  paidWorkMinutes,
  payoutProblem,
  type PayrollFile,
  payrollFiles,
  payrollGaps,
  payrollKinds,
  type PayrollLine,
  payrollLinesOf,
  payrollNotes,
  type PayrollPerson,
  type PayrollSettings,
  payrollSettingsProblem,
  samePayrollSettings,
  standingLines,
  type PersonId,
  type TenantId,
  type WageTypes,
} from '@opengewerk/domain'
import { createHash } from 'node:crypto'

import { isUuid, lockFileNaming, type TenantTransaction } from '@opengewerk/platform-server'
import { auditEntries } from '@opengewerk/platform-server/schema'
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'

import { absencesBetween, holidaySettingOf, holidaysOf, timesOf } from '../absences/absences.js'
import {
  overtimePayouts,
  payrollExports,
  payrollLines,
  payrollPeople,
  payrollSettings,
  people,
  timeAccountCarries,
} from '../database/schema/index.js'
import { accountOfFile } from '../time-account/time-account.js'
import { daysOfMonth, wageMonth, wageVisits } from '../wages/wages.js'
import { todayInGermany } from '../today.js'

/**
 * A month for the payroll (#348, Feature-Gliederung 4.4 and 4.9): worked out
 * anew as long as it is open, and kept line by line once it went out. What
 * changes in a month that went out is told with the next one, as a
 * difference. What a line is, `domain` says; here it meets the time account,
 * the absences, the supplements and what was paid out.
 */

/** Something the request cannot have, with the sentence that says why. */
export class PayrollRefused extends Error {}

/**
 * Whether a change in a month is still told later: for a year from its first
 * day. A sickness is deleted from then on under the deletion concept, and
 * that is no change to the month.
 */
const toldUntil = (month: string): IsoDate =>
  addDays(`${String(Number(month.slice(0, 4)) + 1)}${month.slice(4, 10)}` as IsoDate, -1)

const stillTold = (month: string, today: IsoDate): boolean => toldUntil(month) >= today

const monthName = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('de-DE', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const beforeFirst =
  'Ein späterer Monat ist schon übergeben. Was sich hier noch ändert, erfährt die Lohnabrechnung nicht.'

const germanDay = (on: IsoDate): string => on.split('-').toReversed().join('.')

const longAgo = 'Dieser Monat ist zu lange her. Übergeben wird ab dem Januar des letzten Jahres.'

/** The first day of the last year: the time before may be deleted already under the deletion concept. */
const stillGoesOut = (today: IsoDate): IsoDate =>
  `${String(Number(today.slice(0, 4)) - 1)}-01-01` as IsoDate

const tooLongAgo = (month: string, today: IsoDate): boolean =>
  month.slice(0, 7) < stillGoesOut(today).slice(0, 7)

const sicknessGone =
  'Dieser Monat begann vor mehr als einem Jahr. Krankheiten daraus können nach dem Löschkonzept schon gelöscht sein, ihre Stunden stehen dann als Arbeitszeit darin. Bitte vor der Übergabe prüfen.'

const firstDay = (month: string): IsoDate => `${month}-01` as IsoDate

/**
 * Why a handover is not taken back though it is the last one, or null: what
 * went out with it could not go out again, and would be lost. That is a change
 * to a month too long ago by now to be told again, a sickness that may be
 * deleted since, and whatever went out for a file that is.
 */
function lostWithout(
  /** The first day of the month it is of. */
  handover: string,
  lines: readonly {
    readonly forMonth: string
    readonly kind: string
    /** Whether the file of the person is deleted. */
    readonly gone: boolean
  }[],
  today: IsoDate,
): string | null {
  const told = stillTold(handover, today)
  const stays = `Zurücknehmen lässt sich der Monat deshalb nicht mehr.${
    told ? ' Was sich an ihm ändert, kommt als Nachtrag mit dem nächsten.' : ''
  }`
  // The line that only says somebody was here is no pay, and no change either.
  const pay = lines.filter((each) => each.kind !== 'person')
  const months = [...new Set(pay.map((each) => each.forMonth))]
    .filter((each) => each < handover && !stillTold(each, today))
    .toSorted()

  if (months.length > 0) {
    return `Mit diesem Monat ging ein Nachtrag für ${months
      .map((each) => monthName(each.slice(0, 7)))
      .join(' und ')} hinaus, und der ist zu lange her, um ihn noch einmal zu übergeben. ${stays}`
  }

  if (!told && pay.some((each) => each.kind === 'sickness')) {
    return `Dieser Monat begann vor mehr als einem Jahr, und mit ihm gingen Krankheitstage hinaus. Die Krankheiten können nach dem Löschkonzept schon gelöscht sein und fehlten dann in der neuen Übergabe. ${stays}`
  }

  if (pay.some((each) => each.gone)) {
    return `Mit diesem Monat gingen Angaben zu einer Person hinaus, deren Akte inzwischen gelöscht ist. Neu übergeben ließen sie sich nicht. ${stays}`
  }

  return null
}

/**
 * The last day a month taken back still goes out again with everything it had:
 * a change to an earlier month is told for a year, and so long a sickness
 * stays. Without either it is the last day the month goes out at all.
 */
function completeUntil(
  handover: string,
  lines: readonly { readonly forMonth: string; readonly kind: string }[],
): IsoDate {
  const [first] = lines
    .filter((each) =>
      each.forMonth < handover ? each.kind !== 'person' : each.kind === 'sickness',
    )
    .map((each) => each.forMonth)
    .toSorted()

  return first === undefined
    ? (`${String(Number(handover.slice(0, 4)) + 1)}-12-31` as IsoDate)
    : toldUntil(first)
}

/**
 * Whose overtime was paid out, or that put right, without the payroll having
 * heard of it: it goes out with its month, or as a change with the next one,
 * as long as either still can.
 */
export async function payoutsWaiting(
  tx: TenantTransaction,
  today: IsoDate,
): Promise<ReadonlySet<string>> {
  const since = stillGoesOut(today)
  const wentOut = (
    await tx
      .select({ month: payrollExports.month })
      .from(payrollExports)
      .where(gte(payrollExports.month, since))
      .orderBy(asc(payrollExports.month))
  ).map((row) => row.month)
  const paid = await tx
    .select({
      personId: overtimePayouts.personId,
      month: overtimePayouts.month,
      minutes: overtimePayouts.minutes,
    })
    .from(overtimePayouts)
    .where(gte(overtimePayouts.month, since))
  const told = await tx
    .select({
      personId: payrollLines.personId,
      month: payrollLines.forMonth,
      minutes: payrollLines.minutes,
    })
    .from(payrollLines)
    .where(and(eq(payrollLines.kind, 'overtime'), gte(payrollLines.forMonth, since)))
  const goesOut = (month: string) =>
    wentOut.includes(month) ? stillTold(month, today) : month > (wentOut.at(-1) ?? '')
  const left = new Map<string, number>()

  for (const { personId, month, minutes } of [
    ...paid,
    ...told.map((each) => ({ ...each, minutes: -each.minutes })),
  ].filter((each) => goesOut(each.month))) {
    const key = `${personId} ${month}`

    left.set(key, (left.get(key) ?? 0) + minutes)
  }

  return new Set(
    [...left].filter(([, minutes]) => minutes !== 0).map(([key]) => key.split(' ')[0] ?? key),
  )
}

/** Whether a change in a month is still told with the one after the last that went out, which waits for its own end. */
function toldAfter(month: string, today: IsoDate, last: string): boolean {
  const goesOut = firstDay(monthAfter(monthAfter(last.slice(0, 7))))

  return stillTold(firstDay(month), goesOut > today ? goesOut : today)
}

/**
 * Why no overtime is paid out of a month, or null. What is paid out has to go
 * out: with its own month, or as a change to it with the next one, and then
 * only while this one is still told when that can go out.
 */
function payoutRefusal(
  month: string,
  today: IsoDate,
  wentOut: boolean,
  last: string | undefined,
): string | null {
  const from = firstDay(month)

  if (daysOfMonth(month).to >= today) {
    return 'Dieser Monat läuft noch. Ausgezahlt wird, wenn er vorbei ist.'
  }

  if (tooLongAgo(month, today)) {
    return longAgo
  }

  if (last === undefined || last < from) {
    return null
  }

  if (!wentOut) {
    return beforeFirst
  }

  if (!stillTold(from, today)) {
    return `${monthName(month)} begann vor mehr als einem Jahr. Was sich daran noch ändert, geht nicht mehr als Nachtrag hinaus.`
  }

  return toldAfter(month, today, last)
    ? null
    : `Eine Auszahlung aus ${monthName(month)} käme erst mit ${monthName(monthAfter(last.slice(0, 7)))} hinaus, und dann ist ${monthName(month)} für einen Nachtrag zu lange her.`
}

/** Somebody with a file, as the payroll program knows them. */
export interface PayrollMember {
  readonly personId: string
  readonly name: string
  readonly personnelNumber: number | null
  readonly salaried: boolean
  /** Whether the business is the first place of work, for the days away. */
  readonly businessIsFirstWorkplace: boolean
}

export interface PayrollSetup {
  readonly settings: PayrollSettings | null
  /** Which writing of the settings this is, 0 before the first: a change names the one it was made on. */
  readonly settingsVersion: number
  /** Each with the writing of what is entered for the payroll, in the same way. */
  readonly people: readonly (PayrollMember & { readonly version: number })[]
}

async function settingsOf(tx: TenantTransaction) {
  const [row] = await tx.select().from(payrollSettings)
  const settings: PayrollSettings | null =
    row === undefined || !isPayrollProgram(row.program)
      ? null
      : {
          program: row.program,
          adviserNumber: row.adviserNumber,
          clientNumber: row.clientNumber,
          wageTypes: row.wageTypes,
        }

  return { settings, version: row?.version ?? 0 }
}

/**
 * Everybody with a file who was here on a day or after it, by name, and
 * whoever something was delivered for, whatever became of their file.
 */
async function membersOf(
  tx: TenantTransaction,
  since: IsoDate,
  delivered: ReadonlySet<string> = new Set(),
) {
  const rows = await tx
    .select({
      personId: people.id,
      name: people.name,
      userId: people.userId,
      joinedOn: people.joinedOn,
      leftOn: people.leftOn,
      deletedAt: people.deletedAt,
      personnelNumber: payrollPeople.personnelNumber,
      salaried: payrollPeople.salaried,
      businessIsFirstWorkplace: payrollPeople.businessIsFirstWorkplace,
      version: payrollPeople.version,
    })
    .from(people)
    .leftJoin(payrollPeople, eq(payrollPeople.personId, people.id))
    .orderBy(asc(people.name), asc(people.id))

  return rows
    .filter(
      (row) =>
        delivered.has(row.personId) ||
        (row.deletedAt === null && (row.leftOn === null || row.leftOn >= since)),
    )
    .map((row) => ({
      ...row,
      salaried: row.salaried ?? false,
      businessIsFirstWorkplace: row.businessIsFirstWorkplace ?? true,
      version: row.version ?? 0,
    }))
}

/**
 * How the business does its payroll. The people are all a month that can
 * still go out may name: without their number it would not, and every later
 * month waits for it. Somebody who left before is one of them, too, where
 * overtime was paid out in such a month, and who left the day before it, whose
 * last shift may go past midnight into it.
 */
export async function payrollSetup(tx: TenantTransaction, today: IsoDate): Promise<PayrollSetup> {
  const since = stillGoesOut(today)
  const paid = await tx
    .selectDistinct({ personId: overtimePayouts.personId })
    .from(overtimePayouts)
    .where(and(gte(overtimePayouts.month, since), gt(overtimePayouts.minutes, 0)))
  const told = await tx
    .selectDistinct({ personId: payrollLines.personId })
    .from(payrollLines)
    .where(gte(payrollLines.forMonth, since))
  const members = await membersOf(
    tx,
    addDays(since, -1),
    new Set([...paid, ...told].map((row) => row.personId)),
  )
  const { settings, version } = await settingsOf(tx)

  return {
    settings,
    settingsVersion: version,
    people: members
      // Of a file that is deleted nothing is entered any more.
      .filter((each) => each.deletedAt === null)
      .map((each) => ({
        personId: each.personId,
        name: each.name,
        personnelNumber: each.personnelNumber,
        salaried: each.salaried,
        businessIsFirstWorkplace: each.businessIsFirstWorkplace,
        version: each.version,
      })),
  }
}

/** Keeps the program, the numbers of the tax firm and those of the kinds of pay. */
export async function setPayrollSettings(
  tx: TenantTransaction,
  tenantId: TenantId,
  input: {
    readonly program?: unknown
    readonly adviserNumber?: unknown
    readonly clientNumber?: unknown
    readonly wageTypes?: unknown
    /**
     * Which writing the page had: another one since is not set back, by an older
     * page or by a request that comes late. By what it said, one put back to
     * what it was before would pass for the same.
     */
    readonly seen?: unknown
  },
): Promise<void> {
  if (!isPayrollProgram(input.program)) {
    throw new PayrollRefused('Dieses Lohnprogramm gibt es hier nicht.')
  }

  // What is no number stays what it is, for the check below to refuse.
  const number = (value: unknown) =>
    value === undefined || value === null ? null : (value as number)
  const given = input.wageTypes ?? {}

  if (typeof given !== 'object' || Array.isArray(given)) {
    throw new PayrollRefused('Die Lohnarten fehlen.')
  }

  const wageTypes: Partial<Record<(typeof payrollKinds)[number], number>> = {}

  for (const [kind, value] of Object.entries(given)) {
    const known = payrollKinds.find((each) => each === kind)

    if (known === undefined) {
      throw new PayrollRefused('Eine Lohnart gehört zu nichts, was OpenGewerk übergibt.')
    }

    if (value !== null) {
      wageTypes[known] = value as number
    }
  }

  const values: PayrollSettings = {
    program: input.program,
    adviserNumber: number(input.adviserNumber),
    clientNumber: number(input.clientNumber),
    wageTypes: wageTypes satisfies WageTypes,
  }
  const problem = payrollSettingsProblem(values)

  if (problem !== null) {
    throw new PayrollRefused(problem)
  }

  // Before the write, whose log waits for its turn in the business: an export
  // and a payout hold the settings first and wait for that turn after.
  await holdExports(tx)

  const standing = await settingsOf(tx)

  // Written already, as after an answer that got lost. Asked on what stands it
  // is written all the same, for what was sent before it on the same.
  if (input.seen !== standing.version && samePayrollSettings(standing.settings, values)) {
    return
  }

  if (input.seen !== undefined && input.seen !== standing.version) {
    throw new PayrollRefused(
      'Jemand hat das Lohnprogramm inzwischen geändert. Bitte die Angaben prüfen und noch einmal speichern.',
    )
  }

  await tx
    .insert(payrollSettings)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({ target: payrollSettings.tenantId, set: values })
}

async function personHere(
  tx: TenantTransaction,
  personId: string,
  hold: 'key share' | 'no key update' = 'key share',
) {
  const [person] = isUuid(personId)
    ? await tx
        .select({
          id: people.id,
          userId: people.userId,
          joinedOn: people.joinedOn,
          leftOn: people.leftOn,
        })
        .from(people)
        .where(and(eq(people.id, personId as PersonId), isNull(people.deletedAt)))
        .for(hold)
    : []

  if (!person) {
    throw new PayrollRefused('Diese Person gibt es hier nicht.')
  }

  return person
}

/** Keeps the number somebody has in the payroll program, and whether a salary is paid. */
export async function setPayrollPerson(
  tx: TenantTransaction,
  tenantId: TenantId,
  personId: string,
  input: {
    readonly personnelNumber?: unknown
    readonly salaried?: unknown
    readonly businessIsFirstWorkplace?: unknown
    /** Which writing the page had, as with the settings. */
    readonly seen?: unknown
  },
): Promise<void> {
  // Not between what a handover reads of the person twice, its number and its
  // first place of work, and not into a file while it is deleted.
  await holdExports(tx)

  const person = await personHere(tx, personId)

  // What is not sent stays as it is, and nothing sent is no word on the person.
  if (
    [input.personnelNumber, input.salaried, input.businessIsFirstWorkplace].every(
      (value) => value === undefined,
    )
  ) {
    throw new PayrollRefused('Es fehlen die Angaben für die Lohnabrechnung.')
  }

  const number = input.personnelNumber ?? null

  for (const [value, problem] of [
    [input.salaried, 'Ob jemand Gehalt bekommt, ist ein Ja oder ein Nein.'],
    [
      input.businessIsFirstWorkplace,
      'Ob der Betrieb die erste Tätigkeitsstätte ist, ist ein Ja oder ein Nein.',
    ],
  ] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      throw new PayrollRefused(problem)
    }
  }

  if (
    number !== null &&
    (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 99_999)
  ) {
    throw new PayrollRefused('Eine Personalnummer ist eine Zahl von 1 bis 99999.')
  }

  const [standing] = await tx
    .select()
    .from(payrollPeople)
    .where(eq(payrollPeople.personId, person.id))

  const version = standing?.version ?? 0

  // Written already, as with the settings.
  if (
    input.seen !== version &&
    (input.personnelNumber === undefined || number === (standing?.personnelNumber ?? null)) &&
    (input.salaried === undefined || input.salaried === (standing?.salaried ?? false)) &&
    (input.businessIsFirstWorkplace === undefined ||
      input.businessIsFirstWorkplace === (standing?.businessIsFirstWorkplace ?? true))
  ) {
    return
  }

  if (input.seen !== undefined && input.seen !== version) {
    throw new PayrollRefused(
      'Jemand hat die Angaben dieser Person inzwischen geändert. Bitte prüfen und noch einmal speichern.',
    )
  }

  const [taken] =
    number === null
      ? []
      : await tx
          .select({ name: people.name, leftOn: people.leftOn })
          .from(payrollPeople)
          .innerJoin(people, eq(people.id, payrollPeople.personId))
          .where(
            and(eq(payrollPeople.personnelNumber, number), ne(payrollPeople.personId, person.id)),
          )

  if (taken) {
    // Who left long ago is not in the list any more, and keeps the number all the same.
    const left =
      taken.leftOn === null ? '' : `, ausgetreten am ${taken.leftOn.split('-').reverse().join('.')}`

    throw new PayrollRefused(`Die Personalnummer ${String(number)} hat schon ${taken.name}${left}.`)
  }

  // Not said, the business is the first place of work: the careful answer for what stays free of tax.
  const values = {
    personnelNumber: number,
    salaried: input.salaried === true,
    businessIsFirstWorkplace: input.businessIsFirstWorkplace !== false,
  }

  await tx
    .insert(payrollPeople)
    .values({ tenantId, personId: person.id, ...values })
    .onConflictDoUpdate({
      target: [payrollPeople.tenantId, payrollPeople.personId],
      set: {
        ...(input.personnelNumber !== undefined && { personnelNumber: values.personnelNumber }),
        ...(input.salaried !== undefined && { salaried: values.salaried }),
        ...(input.businessIsFirstWorkplace !== undefined && {
          businessIsFirstWorkplace: values.businessIsFirstWorkplace,
        }),
      },
    })
}

/** One person in a month of the payroll. */
export interface PayrollMonthPerson extends PayrollMember {
  /** Where the account of time stands at the end of the month, or null without one. */
  readonly balanceMinutes: number | null
  /** Where it stands by now, with every payout: hours taken off since are gone from it. */
  readonly balanceNowMinutes: number | null
  readonly payoutMinutes: number
  /** Which writing of the payout this is, 0 before the first, as with the settings. */
  readonly payoutVersion: number
  readonly lines: readonly PayrollLine[]
  /** What changed in months that went out before, told with this one. */
  readonly corrections: readonly {
    readonly month: string
    readonly lines: readonly PayrollLine[]
  }[]
}

export interface PayrollMonth {
  readonly month: string
  /** What the month says now, short: a handover goes out only as it was looked at. */
  readonly version: string
  readonly program: PayrollSettings['program'] | null
  /** What is missing before it can go out. */
  readonly gaps: readonly string[]
  /** What its file cannot say and somebody has to tell the tax firm. */
  readonly notes: readonly string[]
  /** Why it cannot go out, whatever is missing, or null. */
  readonly blocked: string | null
  /** Whether a change is told with a later month, once this one went out. */
  readonly changesTold: boolean
  /** Who recorded time and is in no file, so that it goes to nobody's pay: the owner, or somebody by mistake. */
  readonly unfiled: readonly { readonly userId: string; readonly minutes: number }[]
  readonly exported: {
    readonly at: string
    /** Whether it may be taken back: the last month that went out, while it could go out again. */
    readonly last: boolean
    /** Taken back, until when it goes out again with everything it had. */
    readonly completeUntil: IsoDate
    /** Whether overtime may still be paid out of it, or that be put right, as a change to it. */
    readonly payable: boolean
    readonly files: readonly string[]
  } | null
  readonly people: readonly PayrollMonthPerson[]
}

type Kept = typeof payrollLines.$inferSelect

/** The line a kept row is, or none for the one that only says somebody was here. */
const linesIn = (rows: readonly Kept[]): PayrollLine[] =>
  rows.flatMap((row) => (row.kind === 'person' ? [] : [lineOf({ ...row, kind: row.kind })]))

const lineOf = (row: Kept & { readonly kind: PayrollLine['kind'] }): PayrollLine => ({
  kind: row.kind,
  on: row.onDay as IsoDate | null,
  basisPoints: row.basisPoints,
  taxFreeBasisPoints: row.taxFreeBasisPoints,
  minutes: row.minutes,
  halfDays: row.halfDays,
  cents: row.amountCents,
  count: row.count,
})

type WorkedOut = Omit<PayrollMonthPerson, 'balanceNowMinutes' | 'payoutVersion'> &
  Pick<PayrollPerson, 'corrections' | 'withoutAgreedHours'>

interface Worked {
  readonly view: PayrollMonth
  readonly people: readonly WorkedOut[]
  /**
   * Everybody who was here in the month, also with nothing to tell, and in a
   * month before it whoever no handover knows there yet: a file made since, or
   * a day of joining put right.
   */
  readonly here: readonly (Omit<PayrollMember, 'name'> & { readonly month: string })[]
  readonly settings: PayrollSettings | null
  /** Whether the business was the first place of work of somebody in a month, as it was counted. */
  readonly firstWorkplaceIn: (personId: string, of: string) => boolean
}

/**
 * The time of a month that belongs to no file, or lies before its first or after
 * its last day, by its account. An entry over the turn of the month belongs to the
 * day it began, and where two overlap the time is there once, as with everybody who
 * has a file. A file deleted since has it where the month went out with the person:
 * nobody makes another one for it. What was recorded only after the last handover
 * while it was there went out with none, and is named; an entry put right is as
 * old as the first one it stands for. That handover may be of a later month: they
 * go out one after the other, and each looks for what changed in those before it,
 * for as long as a change is told at all. It need not have a line of the person:
 * a late hour changes nothing for somebody paid by the month.
 *
 * What lay before the first day or after the last of a deleted file is not told
 * apart from it any more: both days are erased with the file, and that is meant.
 *
 * Before and after it is told by the counter of the business, not by the clock:
 * an entry may have begun before the handover, and be there only after it read.
 */
async function timeWithoutFile(
  tx: TenantTransaction,
  days: { readonly from: IsoDate; readonly to: IsoDate },
): Promise<PayrollMonth['unfiled']> {
  const month = sql`date_trunc('month', t.started_at at time zone 'Europe/Berlin')::date`
  // A few days more on both sides, for the minutes: `daysBeside` says why and how many.
  const { rows } = await tx.execute<{
    id: string
    user_id: string
    started: number
    ended: number
    /** Went out with a file that is deleted since. */
    out: boolean
  }>(sql`
    select t.id, t.user_id,
           extract(epoch from t.started_at)::float8 * 1000 as started,
           extract(epoch from t.ended_at)::float8 * 1000 as ended,
           exists (select 1 from people p
                    where p.tenant_id = t.tenant_id and p.user_id = t.user_id and p.deleted_at is not null
                      and exists (select 1 from payroll_lines l
                                   where l.tenant_id = p.tenant_id and l.person_id = p.id
                                     and l.for_month = ${month})
                      and exists (select 1 from payroll_exports e
                                   where e.tenant_id = p.tenant_id and e.created_at <= p.deleted_at
                                     -- As \`stillTold\` has it, on the day it went out.
                                     and (e.month = ${month}
                                          or (e.month > ${month}
                                              and (e.created_at at time zone 'Europe/Berlin')::date < ${month} + interval '1 year'))
                                     and e.change_sequence > (
                                       with recursive first as (
                                         select t.corrects_entry_id, t.change_sequence
                                         union all
                                         select o.corrects_entry_id, o.change_sequence
                                           from first
                                           join time_entries o on o.tenant_id = t.tenant_id
                                                              and o.id = first.corrects_entry_id)
                                       select min(change_sequence) from first))) as out
      from time_entries t
     where t.kind <> 'break' and not t.withdrawn and t.deleted_at is null
       and (t.started_at at time zone 'Europe/Berlin')::date between ${addDays(days.from, -daysBeside)} and ${addDays(days.to, daysBeside)}
       and not exists (select 1 from time_entries c
                        where c.tenant_id = t.tenant_id and c.corrects_entry_id = t.id)
       and not exists (select 1 from people p
                        where p.tenant_id = t.tenant_id and p.user_id = t.user_id and p.deleted_at is null
                          and (p.joined_on is null or p.joined_on <= (t.started_at at time zone 'Europe/Berlin')::date)
                          and (p.left_on is null or p.left_on >= (t.started_at at time zone 'Europe/Berlin')::date))
     order by t.user_id`)
  const byAccount = new Map<
    string,
    { id: string; startedAt: Date; endedAt: Date; out: boolean }[]
  >()

  for (const row of rows) {
    const own = byAccount.get(row.user_id) ?? []

    own.push({
      id: row.id,
      startedAt: new Date(row.started),
      endedAt: new Date(row.ended),
      out: row.out,
    })
    byAccount.set(row.user_id, own)
  }

  return [...byAccount].flatMap(([userId, entries]) => {
    // What went out has its time first: something entered later within it is no time beside it.
    const minutes = countedOnce(entries, ({ out }) => out).reduce((sum, piece) => {
      const on = berlinDay(piece.entry.startedAt)

      return piece.entry.out || on < days.from || on > days.to ? sum : sum + minutesOfPiece(piece)
    }, 0)

    return minutes === 0 ? [] : [{ userId, minutes }]
  })
}

/** A month as it stands: as it went out, or worked out from what is recorded now. */
async function workedOut(tx: TenantTransaction, month: string, today: IsoDate): Promise<Worked> {
  const days = daysOfMonth(month)

  // The account of time would be worked out for everybody, day by day up to there.
  if (days.from > today) {
    throw new PayrollRefused(
      'Dieser Monat hat noch nicht begonnen. Übergeben wird er, wenn er vorbei ist.',
    )
  }

  const [last] = await tx.select().from(payrollExports).orderBy(desc(payrollExports.month)).limit(1)
  // Its own handover and those before it, however many came after: what went
  // out with it was told against them, a year kept for an audit included.
  const exports = await tx
    .select()
    .from(payrollExports)
    .where(lte(payrollExports.month, days.from))
    .orderBy(desc(payrollExports.month))
    .limit(120)
  const own = exports.find((each) => each.month === days.from)
  // A month that went out keeps what its files were written with.
  const settings = own?.settings ?? (await settingsOf(tx)).settings
  // The months that went out before, as far back as a change is still told.
  const before = exports
    // A month that went out shows what went out with it, however long ago.
    .filter((each) => each.month < days.from && (own !== undefined || stillTold(each.month, today)))
    .slice(0, 12)
    .map((each) => each.month.slice(0, 7))
    .toReversed()
  const earliest = firstDay(before[0] ?? month)
  const kept = await tx
    .select()
    .from(payrollLines)
    .where(gte(payrollLines.forMonth, earliest))
    .orderBy(asc(payrollLines.id))
  // Looked up for each person and month many times over, so sorted out once.
  const keptOf = new Map<string, typeof kept>()

  for (const row of kept) {
    const key = `${row.personId} ${row.forMonth}`
    const own = keptOf.get(key)

    if (own === undefined) {
      keptOf.set(key, [row])
    } else {
      own.push(row)
    }
  }

  const payouts = await tx
    .select()
    .from(overtimePayouts)
    .where(gte(overtimePayouts.month, earliest))
  const wages = new Map<string, Awaited<ReturnType<typeof wageMonth>>>()
  // The visits once for all the months, each a month looks at only up to its own days.
  const visits = await wageVisits(tx, earliest, days.to)

  for (const each of [...before, month]) {
    wages.set(each, await wageMonth(tx, each, visits))
  }

  // Whoever has wages in one of the months is in it, too: a last shift past midnight
  // leaves some to the month after the last day.
  const waged = [...wages.values()].flatMap((each) => each.people)
  const members = await membersOf(
    tx,
    earliest,
    new Set(
      [...kept, ...payouts.filter((row) => row.minutes > 0), ...waged].map((row) => row.personId),
    ),
  )
  const payoutOf = (personId: string, of: string) =>
    payouts.find((each) => each.personId === personId && each.month === firstDay(of))?.minutes ?? 0
  const holiday = holidaysOf(await holidaySettingOf(tx))
  const ids = members.map((each) => each.personId)
  const times = await timesOf(tx, ids)
  const away = ids.length === 0 ? [] : await absencesBetween(tx, ids, earliest, days.to)

  /** As a month was worked out: one that went out keeps the answer it went out with. */
  const firstWorkplaceIn = (personId: string, of: string): boolean =>
    wages.get(of)?.people.find((each) => each.personId === personId)?.businessIsFirstWorkplace ??
    members.find((each) => each.personId === personId)?.businessIsFirstWorkplace ??
    true
  const found: WorkedOut[] = []
  // Beside what the month says, and no part of its version: it changes with every entry of today.
  const standsNow = new Map<string, number>()

  for (const member of members) {
    const account = await accountOfFile(
      tx,
      {
        id: member.personId,
        joinedOn: member.joinedOn as IsoDate | null,
        leftOn: member.leftOn as IsoDate | null,
      },
      member.userId,
      earliest,
      days.to,
      today,
    )
    const within = (each: AccountDay, from: IsoDate, to: IsoDate) =>
      each.on >= from && each.on <= to
    const deliveredFor = (of: string) => keptOf.get(`${member.personId} ${firstDay(of)}`) ?? []
    // A month that went out keeps how the person was paid then.
    const salariedIn = (of: string) => deliveredFor(of)[0]?.salaried ?? member.salaried
    const linesFor = (of: string): PayrollLine[] => {
      const span = daysOfMonth(of)
      const from =
        member.joinedOn !== null && member.joinedOn > span.from ? member.joinedOn : span.from
      const to = member.leftOn !== null && member.leftOn < span.to ? member.leftOn : span.to
      const wage = wages.get(of)?.people.find((each) => each.personId === member.personId)

      return payrollLinesOf({
        days: { from: from as IsoDate, to: to as IsoDate },
        salaried: salariedIn(of),
        times: times.get(member.personId) ?? [],
        away: away.filter((each) => each.personId === member.personId),
        isHoliday: holiday,
        workMinutes: paidWorkMinutes(
          account.days.filter((each) => within(each, span.from, span.to)),
          (wage?.workMinutes ?? 0) + (wage?.travelMinutes ?? 0),
        ),
        payoutMinutes: payoutOf(member.personId, of),
        supplements: wage?.supplements ?? [],
        daysAway: wage?.daysAway ?? [],
      })
    }
    const ownRow =
      own && kept.find((row) => row.personId === member.personId && row.exportId === own.id)
    // What went out for a month up to now, with it and with later changes, the oldest first.
    const toldFor = (of: string) =>
      exports.toReversed().flatMap((each) => {
        // That somebody was here is told of a month with itself; said later, it told nothing.
        const rows = deliveredFor(of).filter(
          (row) =>
            row.exportId === each.id && (row.kind !== 'person' || each.month === firstDay(of)),
        )

        return rows.length === 0 ? [] : [{ rows, settings: each.settings }]
      })
    // The numbers it went out under, for a note where they are others now. A table
    // names no office, also where the settings kept the numbers of the program before.
    const wentOutWithOf = (of: string) => {
      const told = toldFor(of)

      return {
        personnelNumbers: told.flatMap(({ rows }) =>
          rows.flatMap((row) => (row.personnelNumber === null ? [] : [row.personnelNumber])),
        ),
        // Both of one handover: a number of one and one of another never went out together.
        offices: told.flatMap(({ settings: { program, adviserNumber, clientNumber } }) =>
          program === 'csv' || adviserNumber === null || clientNumber === null
            ? []
            : [{ adviserNumber, clientNumber }],
        ),
      }
    }
    // The number each kind of pay was first told under for the month, in this
    // program: what is booked there is taken back there. One never told goes out
    // under today's, or where there is none any more under the one of its month.
    const wageTypesOf = (of: string): WageTypes => {
      const types: Partial<Record<(typeof payrollKinds)[number], number>> = {}
      const same = (then: PayrollSettings) => then.program === settings?.program
      const ofMonth =
        exports.find((each) => each.month === firstDay(of) && same(each.settings))?.settings
          .wageTypes ?? {}
      const say = (kind: (typeof payrollKinds)[number], number: number | undefined) => {
        if (types[kind] === undefined && number !== undefined) {
          types[kind] = number
        }
      }

      for (const told of toldFor(of).filter((each) => same(each.settings))) {
        for (const kind of kindsWithNumber(told.settings.program, linesIn(told.rows))) {
          // A change without a number of its own went out under the one of the month, too.
          say(kind, told.settings.wageTypes[kind] ?? ofMonth[kind])
        }
      }

      for (const kind of payrollKinds) {
        if (settings?.wageTypes[kind] === undefined) {
          say(kind, ofMonth[kind])
        }
      }

      return types
    }
    // What went out with this month stands as it went out, whatever came after. Of a
    // file that is deleted nothing is left to compare with, and nothing is taken back.
    const corrections =
      own === undefined
        ? (member.deletedAt === null ? before : []).flatMap((of) => {
            const now = linesFor(of)
            const lines = correctionOf(now, linesIn(deliveredFor(of)))

            return lines.length === 0
              ? []
              : [
                  {
                    month: of,
                    salaried: salariedIn(of),
                    lines,
                    now,
                    wageTypes: wageTypesOf(of),
                    wentOutWith: wentOutWithOf(of),
                  },
                ]
          })
        : before.flatMap((of) => {
            const upTo = deliveredFor(of).filter((row) =>
              exports.some((each) => each.id === row.exportId && each.month <= days.from),
            )
            const lines = linesIn(upTo.filter((row) => row.exportId === own.id))

            return lines.length === 0
              ? []
              : [
                  {
                    month: of,
                    salaried: salariedIn(of),
                    lines,
                    now: standingLines(linesIn(upTo)),
                    wageTypes: wageTypesOf(of),
                    wentOutWith: wentOutWithOf(of),
                  },
                ]
          })
    // Summed up past the end of the month, where it stood then is not known any more.
    const balance =
      member.userId === null ||
      account.startsOn === null ||
      account.startsOn > days.to ||
      (account.carriedThrough !== null && account.carriedThrough >= days.to)
        ? null
        : account.balanceBeforeMinutes +
          balanceOf(account.days.filter((each) => each.on <= days.to)).balanceMinutes -
          account.paidOut.reduce((sum, each) => sum + each.minutes, 0)

    if (balance !== null) {
      standsNow.set(member.personId, account.balanceMinutes)
    }

    const lines =
      own === undefined
        ? linesFor(month)
        : linesIn(deliveredFor(month).filter((row) => row.exportId === own.id))

    found.push({
      personId: member.personId,
      name: member.name,
      personnelNumber: (ownRow ?? member).personnelNumber,
      salaried: salariedIn(month),
      businessIsFirstWorkplace: firstWorkplaceIn(member.personId, month),
      balanceMinutes: balance,
      payoutMinutes: payoutOf(member.personId, month),
      lines,
      withoutAgreedHours: daysWithoutAgreedHours(
        times.get(member.personId) ?? [],
        lines,
        corrections,
      ),
      corrections,
    })
  }

  const listed = found.filter(
    (each) =>
      each.lines.length > 0 ||
      each.corrections.length > 0 ||
      // Paid out of a month that went out, it is no line of it, and is set right here all the same.
      each.payoutMinutes !== 0 ||
      (each.balanceMinutes !== null && each.balanceMinutes !== 0),
  )

  // Months go out one after the other: one left out would never be told. The
  // first may be any, but not one after a month overtime was paid out of.
  const since = stillGoesOut(today).slice(0, 7)
  const [waiting] =
    last === undefined
      ? await tx
          .select({ month: overtimePayouts.month })
          .from(overtimePayouts)
          .where(and(gte(overtimePayouts.month, firstDay(since)), gt(overtimePayouts.minutes, 0)))
          .orderBy(asc(overtimePayouts.month))
          .limit(1)
      : []
  const next =
    last === undefined
      ? waiting?.month.slice(0, 7)
      : [monthAfter(last.month.slice(0, 7)), since].toSorted().at(-1)

  // Read once, for the page and for what it says: new time without a file is a change too.
  const unfiled = await timeWithoutFile(tx, days)
  // Part of the version as well: one that came up since is seen before the month goes out.
  const notes = [
    ...(own === undefined && !tooLongAgo(month, today) && !stillTold(days.from, today)
      ? [sicknessGone]
      : []),
    ...payrollNotes(settings, listed),
  ]

  // A handover taken back leaves the month as it was before. The page of then is
  // not the one of now all the same: asked again late, it would hand over anew.
  const [takenBack] = await tx
    .select({ times: count() })
    .from(auditEntries)
    .where(and(eq(auditEntries.tableName, 'payroll_exports'), eq(auditEntries.operation, 'delete')))

  const here = [month, ...before].flatMap((of) => {
    const span = daysOfMonth(of)
    const known = new Set(
      of === month
        ? []
        : kept.filter((row) => row.forMonth === firstDay(of)).map((row) => row.personId as string),
    )

    return members
      .filter(
        // A deleted file is in no month any more: a line of it would keep its name for good.
        (each) =>
          each.deletedAt === null &&
          !known.has(each.personId) &&
          (each.joinedOn === null || each.joinedOn <= span.to) &&
          (each.leftOn === null || each.leftOn >= span.from),
      )
      .map(({ personId, personnelNumber, salaried, businessIsFirstWorkplace }) => ({
        personId,
        personnelNumber,
        salaried,
        businessIsFirstWorkplace,
        month: of,
      }))
  })

  const wentOut = own === undefined ? [] : kept.filter((row) => row.exportId === own.id)

  return {
    settings,
    people: listed,
    firstWorkplaceIn,
    here,
    view: {
      month,
      version: createHash('sha256')
        .update(JSON.stringify({ settings, listed, unfiled, notes, here, takenBack }))
        .digest('hex'),
      program: settings?.program ?? null,
      gaps: payrollGaps(settings, listed),
      notes,
      changesTold: toldAfter(
        month,
        today,
        last !== undefined && last.month > days.from ? last.month : days.from,
      ),
      unfiled,
      blocked:
        own !== undefined
          ? null
          : days.to >= today
            ? 'Dieser Monat läuft noch. Übergeben wird er, wenn er vorbei ist.'
            : tooLongAgo(month, today)
              ? longAgo
              : last !== undefined && last.month > days.from
                ? beforeFirst
                : next !== undefined && next < month
                  ? `Zuerst ist ${monthName(next)} an der Reihe.`
                  : last === undefined && listed.length === 0
                    ? 'In diesem Monat gibt es nichts zu übergeben.'
                    : null,
      exported:
        own === undefined
          ? null
          : {
              at: own.createdAt.toISOString(),
              last:
                own.id === last?.id &&
                !tooLongAgo(month, today) &&
                lostWithout(
                  own.month,
                  wentOut.map((row) => ({
                    ...row,
                    gone: members.some(
                      (each) => each.personId === row.personId && each.deletedAt !== null,
                    ),
                  })),
                  today,
                ) === null,
              completeUntil: completeUntil(own.month, wentOut),
              payable: payoutRefusal(month, today, true, last?.month) === null,
              files:
                settings === null || payrollGaps(settings, listed).length > 0
                  ? []
                  : payrollFiles(settings, month, listed).map((each) => each.name),
            },
      people: listed.map(({ withoutAgreedHours: _, ...each }) => ({
        ...each,
        balanceNowMinutes: standsNow.get(each.personId) ?? null,
        payoutVersion:
          payouts.find((row) => row.personId === each.personId && row.month === days.from)
            ?.version ?? 0,
        corrections: each.corrections.map(({ month: of, lines }) => ({ month: of, lines })),
      })),
    },
  }
}

export async function payrollMonth(
  tx: TenantTransaction,
  month: string,
  today: IsoDate,
): Promise<PayrollMonth> {
  return (await workedOut(tx, month, today)).view
}

/** One of the files of a month that went out, by its name. */
export async function payrollFileOf(
  tx: TenantTransaction,
  month: string,
  name: string,
  today: IsoDate,
  /** The handover the page showed: one taken back and made anew meanwhile is another, and a link without it finds nothing. */
  at: unknown,
): Promise<PayrollFile | null> {
  const { view, settings, people: listed } = await workedOut(tx, month, today)

  return settings === null ||
    view.exported?.files.includes(name) !== true ||
    at !== view.exported.at
    ? null
    : (payrollFiles(settings, month, listed).find((each) => each.name === name) ?? null)
}

/**
 * One at a time for a business: what goes out, what is taken back, what is
 * paid out and a file that is deleted follow each other. Taken before the row
 * of a person, by all of them. Whoever gives up rather than wait hears whether
 * it is held.
 */
export async function holdExports(
  tx: TenantTransaction,
  waiting: 'wait' | 'give up' = 'wait',
): Promise<boolean> {
  // A lock of its own, so that it holds also before the settings have a row.
  const key = sql`hashtextextended('payroll:' || current_setting('app.tenant_id'), 0)`

  if (waiting === 'wait') {
    await tx.execute(sql`select pg_advisory_xact_lock(${key})`)

    return true
  }

  const { rows } = await tx.execute<{ taken: boolean }>(
    sql`select pg_try_advisory_xact_lock(${key}) as taken`,
  )

  return rows[0]?.taken === true
}

/** Keeps a month as it goes out, with what changed in the months before. */
export async function exportPayroll(
  tx: TenantTransaction,
  tenantId: TenantId,
  month: string,
  /** What the page showed before it was handed over, or nothing from elsewhere. */
  version?: unknown,
): Promise<void> {
  await holdExports(tx)
  // And the counter, as what is written here takes it: an entry begun already is read, and
  // one that comes later has a higher number than what goes out (`timeWithoutFile`).
  await lockFileNaming(tx, tenantId)

  // The day is read once the lock is held, which may have taken past midnight, and the month
  // keeps that moment, not when it was asked for: it says which changes went out with it.
  const now = new Date()
  const today = todayInGermany(now)

  const {
    view,
    settings,
    people: listed,
    here,
    firstWorkplaceIn,
  } = await workedOut(tx, month, today)

  if (view.exported !== null) {
    throw new PayrollRefused('Dieser Monat ist schon übergeben.')
  }

  const reason = view.blocked ?? view.gaps[0]

  if (reason !== undefined) {
    throw new PayrollRefused(reason)
  }

  // Changed meanwhile, by somebody else or by a late entry: it is looked at again first.
  if (version !== view.version) {
    throw new PayrollRefused(
      'Der Monat hat sich geändert, seit er geladen wurde. Bitte noch einmal ansehen und dann übergeben.',
    )
  }

  if (settings === null) {
    throw new Error('A month goes out with settings, the gaps were empty.')
  }

  const [made] = await tx
    .insert(payrollExports)
    .values({ tenantId, month: firstDay(month), settings, createdAt: now })
    .returning({ id: payrollExports.id })

  if (made === undefined) {
    throw new Error('The export of the payroll was not written.')
  }

  const rows: (typeof payrollLines.$inferInsert)[] = here.map((member) => ({
    tenantId,
    exportId: made.id,
    personId: member.personId as PersonId,
    forMonth: firstDay(member.month),
    kind: 'person',
    count: 1,
    salaried: member.salaried,
    businessIsFirstWorkplace: firstWorkplaceIn(member.personId, member.month),
    personnelNumber: member.personnelNumber,
  }))

  for (const person of listed) {
    for (const each of [{ ...person, month }, ...person.corrections]) {
      rows.push(
        ...each.lines.map((line) => ({
          tenantId,
          exportId: made.id,
          personId: person.personId as PersonId,
          forMonth: firstDay(each.month),
          kind: line.kind,
          onDay: line.on,
          basisPoints: line.basisPoints,
          taxFreeBasisPoints: line.taxFreeBasisPoints,
          minutes: line.minutes,
          halfDays: line.halfDays,
          amountCents: line.cents,
          count: line.count,
          salaried: each.salaried,
          businessIsFirstWorkplace: firstWorkplaceIn(person.personId, each.month),
          personnelNumber: person.personnelNumber,
        })),
      )
    }
  }

  for (let start = 0; start < rows.length; start += 1_000) {
    await tx.insert(payrollLines).values(rows.slice(start, start + 1_000))
  }
}

/** Takes the last month back that went out, as long as nobody read it in. */
export async function withdrawPayroll(
  tx: TenantTransaction,
  month: string,
  /** When the handover went out that is taken back, as the page showed it. */
  at?: unknown,
): Promise<void> {
  const days = daysOfMonth(month)

  await holdExports(tx)

  // Once a month cannot go out again, its handover is the only one there is;
  // the day is read once the lock is held, which may have taken past midnight.
  const today = todayInGermany()

  if (tooLongAgo(month, today)) {
    throw new PayrollRefused(
      'Dieser Monat ist zu lange her, um ihn zurückzunehmen: Übergeben ließe er sich danach nicht mehr.',
    )
  }

  const [last] = await tx
    .select({ id: payrollExports.id, month: payrollExports.month, at: payrollExports.createdAt })
    .from(payrollExports)
    .orderBy(desc(payrollExports.month))
    .limit(1)

  if (last?.month !== days.from) {
    throw new PayrollRefused('Zurücknehmen lässt sich nur der zuletzt übergebene Monat.')
  }

  // Taken back and handed over anew by somebody else meanwhile, the new one stays.
  if (at !== last.at.toISOString()) {
    throw new PayrollRefused(
      'Dieser Monat ist inzwischen neu übergeben worden. Bitte die Seite neu laden.',
    )
  }

  const told = await tx
    .selectDistinct({
      forMonth: payrollLines.forMonth,
      kind: payrollLines.kind,
      deletedAt: people.deletedAt,
    })
    .from(payrollLines)
    .innerJoin(people, eq(people.id, payrollLines.personId))
    .where(eq(payrollLines.exportId, last.id))
  const lost = lostWithout(
    last.month,
    told.map((row) => ({ ...row, gone: row.deletedAt !== null })),
    today,
  )

  if (lost !== null) {
    throw new PayrollRefused(lost)
  }

  await tx.delete(payrollLines).where(eq(payrollLines.exportId, last.id))
  await tx.delete(payrollExports).where(inArray(payrollExports.id, [last.id]))
}

/** Pays overtime of a month out, or leaves it all on the account where it is nothing. */
export async function setPayout(
  tx: TenantTransaction,
  tenantId: TenantId,
  month: string,
  personId: string,
  minutes: unknown,
  /** Which writing of it the page showed: what another set meanwhile is not set over. */
  seen: unknown,
  /**
   * When the month went out as the page showed it, or null: it says with which one this
   * goes out. One handed over anew since is another, which nobody looked at for it.
   */
  exportedAt: unknown,
): Promise<void> {
  const days = daysOfMonth(month)

  // The day and the person are read once the lock is held, which may have taken
  // past midnight, or as long as the deletion of the file.
  await holdExports(tx)

  const today = todayInGermany()
  // Its day of leaving stays while this is worked out; a row that only points to
  // the person, an export or a leave, does not wait for it.
  const person = await personHere(tx, personId, 'no key update')
  const wentOut = await tx
    .select({ month: payrollExports.month, at: payrollExports.createdAt })
    .from(payrollExports)
    .where(gte(payrollExports.month, days.from))
    .orderBy(asc(payrollExports.month))
  const own = wentOut.find((each) => each.month === days.from)?.at.toISOString() ?? null
  const isOut = own !== null
  const refusal = payoutRefusal(month, today, isOut, wentOut.at(-1)?.month)

  if (refusal !== null) {
    throw new PayrollRefused(refusal)
  }

  if (exportedAt !== own) {
    throw new PayrollRefused(
      !isOut
        ? `${monthName(month)} ist nicht mehr übergeben. Die Auszahlung geht jetzt mit dem Monat selbst hinaus. Bitte prüfen und noch einmal eintragen.`
        : typeof exportedAt === 'string'
          ? `${monthName(month)} wurde inzwischen zurückgenommen und neu übergeben. Bitte prüfen und die Auszahlung noch einmal eintragen.`
          : `${monthName(month)} ist inzwischen übergeben. Die Auszahlung geht jetzt als Nachtrag mit dem nächsten Monat hinaus. Bitte prüfen und noch einmal eintragen.`,
    )
  }

  const ofPerson = and(
    eq(overtimePayouts.personId, person.id),
    eq(overtimePayouts.month, days.from),
  )
  const [kept] = await tx
    .select({ version: overtimePayouts.version, minutes: overtimePayouts.minutes })
    .from(overtimePayouts)
    .where(ofPerson)

  if (seen !== (kept?.version ?? 0)) {
    throw new PayrollRefused(
      'Die Auszahlung wurde inzwischen geändert. Bitte prüfen und noch einmal eintragen.',
    )
  }

  const paid = await tx
    .select({ month: overtimePayouts.month, minutes: overtimePayouts.minutes })
    .from(overtimePayouts)
    .where(
      and(
        eq(overtimePayouts.personId, person.id),
        gte(overtimePayouts.month, days.from),
        gt(overtimePayouts.minutes, 0),
      ),
    )
  const months = [days.from, ...paid.map((each) => each.month)].toSorted()
  const until = addDays(firstDay(monthAfter((months.at(-1) ?? days.from).slice(0, 7))), -1)
  const account = await accountOfFile(
    tx,
    {
      id: person.id,
      joinedOn: person.joinedOn as IsoDate | null,
      leftOn: person.leftOn as IsoDate | null,
    },
    person.userId,
    days.from,
    until,
    today,
  )

  // Summed up past the month, the account cannot say what is left of it. What was
  // paid out of it can only be taken back, and goes back on top of the sum: also
  // while the file has no access, which it may get again, and while the account
  // begins only after the sum, where the day of joining may be put right.
  const [sum] = await tx
    .select({ through: timeAccountCarries.throughDay })
    .from(timeAccountCarries)
    .where(eq(timeAccountCarries.personId, person.id))

  if (sum !== undefined && sum.through >= days.to) {
    if (minutes !== 0 || kept === undefined || kept.minutes === 0) {
      throw new PayrollRefused(
        `Das Zeitkonto ist bis zum ${germanDay(sum.through as IsoDate)} zusammengefasst. Ausgezahlt wird aus einem späteren Monat.`,
      )
    }

    await tx.update(overtimePayouts).set({ minutes: 0 }).where(ofPerson)
    await tx
      .update(timeAccountCarries)
      .set({ balanceMinutes: sql`${timeAccountCarries.balanceMinutes} + ${kept.minutes}` })
      .where(eq(timeAccountCarries.personId, person.id))

    return
  }

  // What may still go at the end of this month, and of each later one something
  // was paid out of already, without what this replaces.
  const left = months.map((each) => {
    const end = addDays(firstDay(monthAfter(each.slice(0, 7))), -1)

    return (
      account.balanceBeforeMinutes +
      balanceOf(account.days.filter((day) => day.on <= end)).balanceMinutes -
      paid
        .filter((other) => other.month > days.from && other.month <= each)
        .reduce((sum, other) => sum + other.minutes, 0)
    )
  })
  const problem = payoutProblem(minutes, Math.min(...left))

  if (problem !== null) {
    throw new PayrollRefused(problem)
  }

  await tx
    .insert(overtimePayouts)
    .values({ tenantId, personId: person.id, month: days.from, minutes: minutes as number })
    .onConflictDoUpdate({
      target: [overtimePayouts.tenantId, overtimePayouts.personId, overtimePayouts.month],
      set: { minutes: minutes as number },
    })
}
