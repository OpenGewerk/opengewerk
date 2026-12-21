import {
  type AbsenceId,
  type AbsenceKind,
  absenceKinds,
  absenceProblems,
  type AbsenceState,
  countAbsence,
  entitlementProblems,
  type Holiday,
  feastCalendar,
  holidayCalendar,
  type HolidaySetting,
  holidaysIn,
  isFederalState,
  isLeave,
  type IsoDate,
  leaveYear,
  type LeaveYear,
  type LocalHoliday,
  localHolidaysOf,
  overlaps,
  type PersonId,
  shippedRules,
  type TenantId,
} from '@opengewerk/domain'
import {
  educationLeaveAnswerBy,
  educationLeaveKnowsArbitration,
  educationLeaveRule,
} from '@opengewerk/domain/education-leave'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, count as countRows, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm'

import {
  absences,
  holidaySettings,
  leaveEntitlements,
  people,
  workingTimes,
} from '../database/schema/index.js'
import { todayInGermany } from '../today.js'
import {
  answerHolidays,
  askedOn,
  educationFacts,
  type EducationLeaveFacts,
  type EducationLeaveTerms,
  refuseLateRejection,
  refuseWithoutLaw,
  ruleOfPerson,
  termsOf,
} from './education-leave.js'

/**
 * Leave and sickness (#288, Feature-Gliederung 4.9) and the public holidays
 * they count with (4.4).
 *
 * The office enters leave and sickness, approves or turns down what somebody
 * asked for and keeps the days of a year; a person asks for their own leave
 * and sees their own absences; whoever plans sees who is away and, without
 * the right to keep absences, not why. Every count comes from `domain`, with
 * the working time of the person and the holidays of the business, so that a
 * screen and the server cannot come to two answers.
 */

/** A request the rules turn down, said so that whoever reads it knows what to change. */
export class AbsenceRefused extends Error {}

/** An absence, a person or a file that is not there, or not of this business. */
export class AbsenceNotFound extends Error {}

/** An absence that shares a half day with another of the same kind. */
export class AbsenceOverlaps extends Error {}

type Row = typeof absences.$inferSelect

/** The days of an absence as they are counted. */
interface Span {
  readonly kind: AbsenceKind
  readonly state: AbsenceState
  readonly firstDay: IsoDate
  readonly lastDay: IsoDate
  readonly startsAtNoon: boolean
  readonly endsAtNoon: boolean
}

const spanOf = (row: Row): Span => ({
  kind: row.kind,
  state: row.state,
  firstDay: row.firstDay,
  lastDay: row.lastDay,
  startsAtNoon: row.startsAtNoon,
  endsAtNoon: row.endsAtNoon,
})

function yearOf(year: number) {
  return { from: `${String(year)}-01-01`, to: `${String(year)}-12-31` }
}

/** Where the business is for its holidays, or nothing before somebody set it. */
export async function holidaySettingOf(tx: TenantTransaction): Promise<HolidaySetting | null> {
  const [row] = await tx.select().from(holidaySettings).where(isNull(holidaySettings.deletedAt))

  if (!row || !isFederalState(row.state)) {
    return null
  }

  return { state: row.state, local: row.localHolidays }
}

/** Without a state no day is a holiday, and the screens say so. */
export function holidaysOf(setting: HolidaySetting | null): (on: IsoDate) => boolean {
  return setting === null ? () => false : holidayCalendar(shippedRules, setting)
}

/** The holidays for the wages: in Hessen every Sunday is one, and is paid as the Sunday it is. */
export function feastsOf(setting: HolidaySetting | null): (on: IsoDate) => boolean {
  return setting === null ? () => false : feastCalendar(shippedRules, setting)
}

/** The working times of some people, by person. */
export async function timesOf(tx: TenantTransaction, personIds: readonly string[]) {
  const rows =
    personIds.length === 0
      ? []
      : await tx
          .select()
          .from(workingTimes)
          .where(
            and(
              inArray(workingTimes.personId, personIds as PersonId[]),
              isNull(workingTimes.deletedAt),
            ),
          )
  const byPerson = new Map<string, (typeof rows)[number][]>()

  for (const row of rows) {
    const times = byPerson.get(row.personId)

    if (times === undefined) {
      byPerson.set(row.personId, [row])
    } else {
      times.push(row)
    }
  }

  return byPerson
}

/** The absences of some people that touch a stretch of days, without those taken out. */
export async function absencesBetween(
  tx: TenantTransaction,
  personIds: readonly string[],
  from: IsoDate,
  to: IsoDate,
): Promise<Row[]> {
  if (personIds.length === 0) {
    return []
  }

  return tx
    .select()
    .from(absences)
    .where(
      and(
        inArray(absences.personId, personIds as PersonId[]),
        isNull(absences.deletedAt),
        lte(absences.firstDay, to),
        gte(absences.lastDay, from),
      ),
    )
    .orderBy(asc(absences.firstDay), asc(absences.createdAt))
}

async function entitlementOf(tx: TenantTransaction, personId: string, year: number) {
  const [row] = await tx
    .select()
    .from(leaveEntitlements)
    .where(
      and(
        eq(leaveEntitlements.personId, personId as PersonId),
        eq(leaveEntitlements.year, year),
        isNull(leaveEntitlements.deletedAt),
      ),
    )

  return row ?? null
}

async function personOf(tx: TenantTransaction, id: string) {
  const [person] = await tx
    .select()
    .from(people)
    .where(and(eq(people.id, id as PersonId), isNull(people.deletedAt)))

  if (!person) {
    throw new AbsenceNotFound()
  }

  return person
}

/** The file of whoever signs in with an account, or nothing where they have none in this business. */
export async function personOfUser(tx: TenantTransaction, userId: string) {
  const [person] = await tx
    .select()
    .from(people)
    .where(and(eq(people.userId, userId), isNull(people.deletedAt)))

  return person ?? null
}

/** One absence as a screen shows it, with how it counts. */
export interface AbsenceView {
  readonly id: string
  readonly personId: string
  readonly kind: AbsenceKind
  readonly state: AbsenceState
  readonly firstDay: IsoDate
  readonly lastDay: IsoDate
  readonly startsAtNoon: boolean
  readonly endsAtNoon: boolean
  readonly note: string | null
  readonly answer: string | null
  readonly decidedAt: Date | null
  /** When the office recorded that the arbitration board is called for a course (#1294). */
  readonly arbitrationAt: Date | null
  readonly workingHalfDays: number
  readonly leaveHalfDays: number | null
  readonly sickHalfDays: number
  readonly holidays: number
  /** For leave for further education, its terms by the law of the person's state; otherwise nothing. */
  readonly terms: EducationLeaveTerms | null
}

function viewOf(
  row: Row,
  context: {
    others: readonly Span[]
    times: Parameters<typeof countAbsence>[1]['times']
    isHoliday: (on: IsoDate) => boolean
  },
  holidays: readonly IsoDate[],
): AbsenceView {
  const count = countAbsence(spanOf(row), context)

  return {
    id: row.id,
    personId: row.personId,
    kind: row.kind,
    state: row.state,
    firstDay: row.firstDay,
    lastDay: row.lastDay,
    startsAtNoon: row.startsAtNoon,
    endsAtNoon: row.endsAtNoon,
    note: row.note,
    answer: row.answer,
    decidedAt: row.decidedAt,
    arbitrationAt: row.arbitrationAt,
    ...count,
    holidays: holidays.filter((on) => on >= row.firstDay && on <= row.lastDay).length,
    terms: null,
  }
}

/**
 * The terms of the leave for further education among some absences of one
 * person, by the law of the person's state on the first day of each.
 */
async function withTerms<View extends AbsenceView>(
  tx: TenantTransaction,
  person: { readonly id: string; readonly joinedOn: IsoDate | null },
  views: readonly View[],
  rows: readonly Row[],
): Promise<View[]> {
  const setting = await holidaySettingOf(tx)
  const out: View[] = []

  for (const view of views) {
    const row = rows.find((one) => one.id === view.id)

    if (view.kind !== 'education_leave' || row === undefined) {
      out.push(view)
      continue
    }

    // A request carries the state whose law it was asked for under; its terms
    // follow that law, and only an absence without one the state of today.
    const rule = isFederalState(row.lawState)
      ? educationLeaveRule(row.lawState, view.firstDay)
      : (await ruleOfPerson(tx, person.id, view.firstDay, setting)).rule
    // By the law the request was asked for under, not the state of today.
    const arbitration =
      row.state === 'requested' &&
      row.answerBy !== null &&
      todayInGermany() <= row.answerBy &&
      educationLeaveKnowsArbitration(
        isFederalState(row.lawState) ? row.lawState : null,
        view.firstDay,
      )

    if (rule !== null) {
      out.push({
        ...view,
        terms: {
          ...termsOf(rule, view, askedOn(row), person.joinedOn, setting),
          answerBy: row.answerBy,
          arbitration,
        },
      })
    } else if (row.answerBy !== null) {
      // The person works in a state without such a law by now; the day kept
      // with the request still holds, and the screens are to know it.
      out.push({
        ...view,
        terms: {
          announceBy: null,
          late: false,
          answerBy: row.answerBy,
          early: false,
          source: 'Gesetz des Landes beim Antrag',
          arbitration,
        },
      })
    } else {
      out.push(view)
    }
  }

  return out
}

/** The public holidays of every year some absences touch, for saying how many fall into each. */
function holidaysAround(
  setting: HolidaySetting | null,
  spans: readonly Pick<Span, 'firstDay' | 'lastDay'>[],
): IsoDate[] {
  if (setting === null) {
    return []
  }

  const years = new Set<number>()

  for (const span of spans) {
    const last = Number(span.lastDay.slice(0, 4))

    for (let year = Number(span.firstDay.slice(0, 4)); year <= last; year += 1) {
      years.add(year)
    }
  }

  return [...years].flatMap((year) =>
    holidaysIn(shippedRules, setting, year).map((holiday) => holiday.on),
  )
}

/** The year of one person, and their absences in it with what each counts. */
export interface PersonYear {
  readonly person: {
    readonly id: string
    readonly name: string
    readonly joinedOn: IsoDate | null
    readonly leftOn: IsoDate | null
  }
  readonly year: number
  readonly state: HolidaySetting['state'] | null
  readonly leave: LeaveYear
  /** What was left of the year before, as the suggestion for what to carry over. */
  readonly restBefore: number
  /** Leave for further education in the period of today, or of the first day of another year. */
  readonly education: EducationLeaveFacts
  readonly absences: readonly AbsenceView[]
}

async function yearOfPerson(
  tx: TenantTransaction,
  person: { id: string; name: string; joinedOn: IsoDate | null; leftOn: IsoDate | null },
  year: number,
): Promise<PersonYear> {
  const setting = await holidaySettingOf(tx)
  const isHoliday = holidaysOf(setting)
  const times = (await timesOf(tx, [person.id])).get(person.id) ?? []
  const before = yearOf(year - 1)
  const { to } = yearOf(year)
  const rows = await absencesBetween(tx, [person.id], before.from, to)
  const spans = rows.map(spanOf)
  const leave = leaveYear({
    year,
    entitlement: await entitlementOf(tx, person.id, year),
    absences: spans,
    times,
    isHoliday,
  })
  const previous = leaveYear({
    year: year - 1,
    entitlement: await entitlementOf(tx, person.id, year - 1),
    absences: spans,
    times,
    isHoliday,
  })
  const inYear = rows.filter((row) => row.lastDay >= yearOf(year).from)
  const holidays = holidaysAround(setting, inYear)
  const today = todayInGermany()
  const day = today.startsWith(`${String(year)}-`) ? today : yearOf(year).from

  return {
    person: { id: person.id, name: person.name, joinedOn: person.joinedOn, leftOn: person.leftOn },
    year,
    state: setting?.state ?? null,
    leave,
    restBefore: Math.max(previous.restHalfDays, 0),
    education: await educationFacts(tx, person, day),
    absences: await withTerms(
      tx,
      person,
      inYear.map((row) => viewOf(row, { others: spans, times, isHoliday }, holidays)),
      inYear,
    ),
  }
}

/** The year of a person for the office. */
export async function personYear(
  tx: TenantTransaction,
  personId: string,
  year: number,
): Promise<PersonYear> {
  return yearOfPerson(tx, await personOf(tx, personId), year)
}

/** The year of whoever asks, with what they have after it. */
export interface OwnYear extends PersonYear {
  /**
   * Their absences that begin after the year, whatever year that is: one
   * asked for in December for the next year would otherwise show nowhere, and
   * could not be taken back, until the year is over (#1297).
   */
  readonly later: readonly AbsenceView[]
}

/** The year of whoever asks, or nothing where they have no file in this business. */
export async function ownYear(
  tx: TenantTransaction,
  userId: string,
  year: number,
): Promise<OwnYear | null> {
  const person = await personOfUser(tx, userId)

  return person === null
    ? null
    : { ...(await yearOfPerson(tx, person, year)), later: await laterOfPerson(tx, person, year) }
}

/** The absences of a person that begin after a year, each with what it counts. */
async function laterOfPerson(
  tx: TenantTransaction,
  person: { readonly id: string; readonly joinedOn: IsoDate | null },
  year: number,
): Promise<readonly AbsenceView[]> {
  const { to } = yearOf(year)
  const rows = await absencesBetween(tx, [person.id], yearOf(year + 1).from, '9999-12-31')
  const later = rows.filter((row) => row.firstDay > to)

  if (later.length === 0) {
    return []
  }

  const setting = await holidaySettingOf(tx)
  const isHoliday = holidaysOf(setting)
  const times = (await timesOf(tx, [person.id])).get(person.id) ?? []
  const others = rows.map(spanOf)
  const holidays = holidaysAround(setting, later)

  return withTerms(
    tx,
    person,
    later.map((row) => viewOf(row, { others, times, isHoliday }, holidays)),
    later,
  )
}

/** A request on the list of the office, with what is left after it and who is away at the same time. */
export interface RequestView extends AbsenceView {
  readonly name: string
  /** For leave for further education, what is left of its period, not of the leave of the year. */
  readonly restAfterHalfDays: number
  /** For leave for further education, the days of its period; otherwise nothing. */
  readonly entitledHalfDays: number | null
  /** For leave for further education, its period; otherwise nothing. */
  readonly period: { readonly from: IsoDate; readonly to: IsoDate } | null
  readonly alsoAway: readonly {
    readonly name: string
    readonly firstDay: IsoDate
    readonly lastDay: IsoDate
  }[]
}

/** The business for a year: everybody's leave and sickness, and the requests still open. */
export interface Overview {
  readonly year: number
  readonly state: HolidaySetting['state'] | null
  readonly people: readonly {
    readonly id: string
    readonly name: string
    readonly leave: LeaveYear
    /** Away today, with the kind, until when. */
    readonly awayToday: { readonly kind: AbsenceKind; readonly lastDay: IsoDate } | null
  }[]
  readonly requests: readonly RequestView[]
}

export async function overview(
  tx: TenantTransaction,
  year: number,
  today: IsoDate,
): Promise<Overview> {
  const { from, to } = yearOf(year)
  const setting = await holidaySettingOf(tx)
  const isHoliday = holidaysOf(setting)
  const staff = (await tx.select().from(people).where(isNull(people.deletedAt))).filter(
    (person) =>
      (person.joinedOn === null || person.joinedOn <= to) &&
      (person.leftOn === null || person.leftOn >= from),
  )
  const ids = staff.map((person) => person.id)
  const times = await timesOf(tx, ids)
  const rows = await absencesBetween(tx, ids, from, to)
  // Open requests are listed whatever year they fall in.
  const open =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(absences)
          .where(
            and(
              inArray(absences.personId, ids),
              isNull(absences.deletedAt),
              eq(absences.state, 'requested'),
            ),
          )
          .orderBy(asc(absences.firstDay))
  const entitlements =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(leaveEntitlements)
          .where(
            and(
              inArray(leaveEntitlements.personId, ids),
              eq(leaveEntitlements.year, year),
              isNull(leaveEntitlements.deletedAt),
            ),
          )
  const names = new Map(staff.map((person) => [person.id, person.name]))
  const spansOf = (personId: string) => rows.filter((row) => row.personId === personId).map(spanOf)
  const holidays = holidaysAround(setting, open)

  const peopleOfYear = staff
    .map((person) => {
      const own = rows.filter((row) => row.personId === person.id)
      const away = own.find(
        (row) => row.state === 'approved' && row.firstDay <= today && row.lastDay >= today,
      )

      return {
        id: person.id,
        name: person.name,
        leave: leaveYear({
          year,
          entitlement: entitlements.find((row) => row.personId === person.id) ?? null,
          absences: own.map(spanOf),
          times: times.get(person.id) ?? [],
          isHoliday,
        }),
        awayToday: away ? { kind: away.kind, lastDay: away.lastDay } : null,
      }
    })
    .sort((one, other) => one.name.localeCompare(other.name, 'de'))

  const requests: RequestView[] = []

  for (const row of open) {
    const personTimes = times.get(row.personId) ?? []
    const own = (await absencesBetween(tx, [row.personId], row.firstDay, row.lastDay)).map(spanOf)
    const view = viewOf(row, { others: own, times: personTimes, isHoliday }, holidays)
    const requestYear = Number(row.firstDay.slice(0, 4))
    const yearRows =
      requestYear === year
        ? spansOf(row.personId)
        : (
            await absencesBetween(
              tx,
              [row.personId],
              yearOf(requestYear).from,
              yearOf(requestYear).to,
            )
          ).map(spanOf)
    const leave = leaveYear({
      year: requestYear,
      entitlement: await entitlementOf(tx, row.personId, requestYear),
      absences: yearRows,
      times: personTimes,
      isHoliday,
    })
    const alsoAway = (await absencesBetween(tx, ids, row.firstDay, row.lastDay))
      .filter(
        (other) =>
          other.personId !== row.personId &&
          other.state === 'approved' &&
          overlaps(spanOf(other), spanOf(row)),
      )
      .map((other) => ({
        name: names.get(other.personId) ?? '',
        firstDay: other.firstDay,
        lastDay: other.lastDay,
      }))

    const person = staff.find((one) => one.id === row.personId)

    if (row.kind === 'education_leave' && person !== undefined) {
      const facts = await educationFacts(tx, person, row.firstDay)
      const [withTerm] = await withTerms(tx, person, [view], [row])
      // Only the days within the period of its first day; a course over the
      // turn of a period takes the rest from the next one.
      const inPeriod =
        facts.period === null
          ? 0
          : (countAbsence(spanOf(row), {
              others: own,
              times: personTimes,
              isHoliday,
              from: facts.period.from,
              to: facts.period.to,
            }).leaveHalfDays ?? 0)

      requests.push({
        ...(withTerm ?? view),
        name: names.get(row.personId) ?? '',
        restAfterHalfDays: facts.restHalfDays - inPeriod,
        entitledHalfDays: facts.entitledHalfDays,
        period: facts.period,
        alsoAway,
      })
      continue
    }

    requests.push({
      ...view,
      name: names.get(row.personId) ?? '',
      restAfterHalfDays: leave.restHalfDays - (view.leaveHalfDays ?? 0),
      entitledHalfDays: null,
      period: null,
      alsoAway,
    })
  }

  return { year, state: setting?.state ?? null, people: peopleOfYear, requests }
}

/** The days of an absence as a form hands them over. */
export interface AbsenceInput {
  readonly kind?: unknown
  readonly firstDay?: unknown
  readonly lastDay?: unknown
  readonly startsAtNoon?: unknown
  readonly endsAtNoon?: unknown
  readonly note?: unknown
}

function checked(input: AbsenceInput, kind: AbsenceKind) {
  const values = {
    kind,
    firstDay: input.firstDay,
    lastDay: input.lastDay,
    startsAtNoon: input.startsAtNoon === true,
    endsAtNoon: input.endsAtNoon === true,
    note: typeof input.note === 'string' && input.note.trim() !== '' ? input.note.trim() : null,
  }
  const problem = Object.values(absenceProblems(values))[0]

  if (problem !== undefined) {
    throw new AbsenceRefused(problem)
  }

  return values as typeof values & { firstDay: IsoDate; lastDay: IsoDate }
}

/**
 * Holds the absences of a person until the transaction ends. Every write that
 * checks them for an overlap takes it before it reads them, so that two such
 * writes for the same person run one after the other and the second sees
 * what the first wrote; read without, two overlapping requests, or two
 * approvals at once, both found the days free. A lock of its own, and not
 * one on a row, which a person asking for leave may not be allowed to lock.
 */
export async function holdAbsencesOf(tx: TenantTransaction, personId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`absences:${personId}`}, 0))`,
  )
}

/**
 * Refuses an absence that shares a half day with another that still counts:
 * a sickness with a sickness, and leave of either kind with leave of either
 * kind, since nobody takes leave and leave for further education on the same
 * day.
 */
export async function refuseOverlap(
  tx: TenantTransaction,
  personId: string,
  span: Span,
  except?: string,
) {
  await holdAbsencesOf(tx, personId)

  const near = await tx
    .select()
    .from(absences)
    .where(
      and(
        eq(absences.personId, personId as PersonId),
        isLeave(span.kind) ? ne(absences.kind, 'sickness') : eq(absences.kind, 'sickness'),
        ne(absences.state, 'rejected'),
        isNull(absences.deletedAt),
        lte(absences.firstDay, span.lastDay),
        gte(absences.lastDay, span.firstDay),
      ),
    )

  if (near.some((row) => row.id !== except && overlaps(spanOf(row), span))) {
    throw new AbsenceOverlaps(
      span.kind === 'sickness'
        ? 'An diesen Tagen ist schon eine Krankheit eingetragen.'
        : 'An diesen Tagen ist schon Urlaub eingetragen oder beantragt.',
    )
  }
}

/** Leave or a sickness the office enters for a person: approved from the start. */
export async function enter(
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
  input: AbsenceInput & { readonly personId?: unknown },
  now: Date,
): Promise<Row> {
  if (!(absenceKinds as readonly unknown[]).includes(input.kind)) {
    throw new AbsenceRefused('Wählen Sie Urlaub, Krankheit oder Bildungsurlaub.')
  }

  const values = checked(input, input.kind as AbsenceKind)
  const person = await personOf(tx, typeof input.personId === 'string' ? input.personId : '')

  if (values.kind === 'education_leave') {
    // Under the lock of the person, which setting the state takes as well.
    await holdAbsencesOf(tx, person.id)
    await refuseWithoutLaw(tx, person.id, values.firstDay, await holidaySettingOf(tx))
  }

  await refuseOverlap(tx, person.id, { ...values, state: 'approved' })

  const [created] = await tx
    .insert(absences)
    .values({
      ...values,
      tenantId,
      personId: person.id,
      state: 'approved',
      decidedBy: userId,
      decidedAt: now,
    })
    .returning()

  if (!created) {
    throw new Error('The absence was not written.')
  }

  return created
}

async function absenceOf(tx: TenantTransaction, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(absences)
    .where(and(eq(absences.id, id as AbsenceId), isNull(absences.deletedAt)))

  if (!row) {
    throw new AbsenceNotFound()
  }

  return row
}

/**
 * Other days, halves or note for an absence; its kind stays. Read again
 * under the lock of the person's absences, and written only while it is
 * still as it was read: a request taken back or decided in between is not
 * changed on the state it had before.
 */
export async function change(tx: TenantTransaction, id: string, input: AbsenceInput): Promise<Row> {
  await holdAbsencesOf(tx, (await absenceOf(tx, id)).personId)

  const row = await absenceOf(tx, id)
  const values = checked(
    {
      firstDay: input.firstDay ?? row.firstDay,
      lastDay: input.lastDay ?? row.lastDay,
      startsAtNoon: input.startsAtNoon ?? row.startsAtNoon,
      endsAtNoon: input.endsAtNoon ?? row.endsAtNoon,
      note: input.note === undefined ? row.note : input.note,
    },
    row.kind,
  )

  if (row.kind === 'education_leave') {
    // A course still asked for keeps its days and its last day for an answer,
    // which the law of the state at the request fixed (#1294); the office
    // decides it, and the person asks again for other days.
    if (row.state === 'requested') {
      throw new AbsenceRefused(
        'Ein offener Antrag auf Bildungsurlaub lässt sich nicht ändern. Geben Sie ihn frei oder lehnen Sie ihn ab; für andere Tage beantragt die Person neu.',
      )
    }

    await refuseWithoutLaw(tx, row.personId, values.firstDay, await holidaySettingOf(tx))
  }

  if (row.state !== 'rejected') {
    await refuseOverlap(tx, row.personId, { ...values, state: row.state }, row.id)
  }

  const changes = {
    firstDay: values.firstDay,
    lastDay: values.lastDay,
    startsAtNoon: values.startsAtNoon,
    endsAtNoon: values.endsAtNoon,
    note: values.note,
  }
  const [changed] = await tx
    .update(absences)
    .set(changes)
    .where(and(eq(absences.id, row.id), eq(absences.state, row.state), isNull(absences.deletedAt)))
    .returning()

  if (!changed) {
    // Taken out, which says the absence is gone, or decided meanwhile.
    await absenceOf(tx, id)

    throw new AbsenceRefused('Diese Abwesenheit hat sich inzwischen geändert. Bitte neu öffnen.')
  }

  return changed
}

/** Takes an absence out, by marking it; the change log keeps it. */
export async function remove(tx: TenantTransaction, id: string, now: Date): Promise<void> {
  const row = await absenceOf(tx, id)

  await tx.update(absences).set({ deletedAt: now }).where(eq(absences.id, row.id))
}

/** The office approves a request or turns it down, with an answer the person reads. */
export async function decide(
  tx: TenantTransaction,
  userId: string,
  id: string,
  decision: 'approve' | 'reject',
  answer: unknown,
  now: Date,
): Promise<Row> {
  // Read under the lock of the person's absences, as `change` does: read
  // before it, an approval checked the days a change had just moved.
  await holdAbsencesOf(tx, (await absenceOf(tx, id)).personId)

  const row = await absenceOf(tx, id)

  if (row.state !== 'requested') {
    throw new AbsenceRefused('Über diesen Antrag ist schon entschieden.')
  }

  const text = typeof answer === 'string' && answer.trim() !== '' ? answer.trim() : null

  if (text !== null && text.length > 500) {
    throw new AbsenceRefused('Die Antwort hat höchstens 500 Zeichen.')
  }

  if (decision === 'approve') {
    await refuseOverlap(tx, row.personId, { ...spanOf(row), state: 'approved' }, row.id)
  } else {
    // The day of the check is the one after the lock, which may have waited past midnight.
    refuseLateRejection(row, new Date(Math.max(now.getTime(), Date.now())))
  }

  // Still requested at the moment of the write: taken back or decided by
  // somebody else in between, it is not decided over again.
  const [decided] = await tx
    .update(absences)
    .set({
      state: decision === 'approve' ? 'approved' : 'rejected',
      answer: decision === 'approve' ? null : text,
      decidedBy: userId,
      decidedAt: now,
    })
    .where(stillRequested(row.id))
    .returning()

  if (!decided) {
    // Taken back, which says the request is gone, or decided.
    await absenceOf(tx, id)

    throw new AbsenceRefused('Über diesen Antrag ist schon entschieden.')
  }

  return decided
}

/** The days of leave of a person for a year and what came over, in half days. */
export async function setEntitlement(
  tx: TenantTransaction,
  tenantId: TenantId,
  personId: string,
  year: number,
  input: { readonly entitledHalfDays?: unknown; readonly carriedHalfDays?: unknown },
) {
  const values = {
    year,
    entitledHalfDays: input.entitledHalfDays,
    carriedHalfDays: input.carriedHalfDays,
  }
  const problem = Object.values(entitlementProblems(values))[0]

  if (problem !== undefined) {
    throw new AbsenceRefused(problem)
  }

  const person = await personOf(tx, personId)
  const current = await entitlementOf(tx, person.id, year)
  const halves = {
    entitledHalfDays: values.entitledHalfDays as number,
    carriedHalfDays: values.carriedHalfDays as number,
  }

  if (current) {
    const [changed] = await tx
      .update(leaveEntitlements)
      .set(halves)
      .where(eq(leaveEntitlements.id, current.id))
      .returning()

    return changed ?? current
  }

  const [created] = await tx
    .insert(leaveEntitlements)
    .values({ tenantId, personId: person.id, year, ...halves })
    .returning()

  return created
}

/**
 * The most requests of one person that wait for the office at once. The list
 * of the office works out for each what is left after it and who else is
 * away, so that without an end to them one person could hold it up for all.
 */
export const mostOpenRequests = 50

/** Leave whoever asks wants: requested, for the office to decide. */
export async function requestLeave(
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
  input: AbsenceInput,
): Promise<Row> {
  const person = await personOfUser(tx, userId)

  if (person === null) {
    throw new AbsenceRefused(
      'Für dich gibt es in diesem Betrieb noch keine Akte. Das Büro legt sie an.',
    )
  }

  const values = checked(input, requestedKind(input.kind))

  // The state is read under the lock of the person, which setting it takes as
  // well, and the open requests are counted under it.
  await holdAbsencesOf(tx, person.id)

  const [waiting] = await tx
    .select({ requests: countRows() })
    .from(absences)
    .where(
      and(
        eq(absences.personId, person.id),
        eq(absences.state, 'requested'),
        isNull(absences.deletedAt),
      ),
    )

  if ((waiting?.requests ?? 0) >= mostOpenRequests) {
    throw new AbsenceRefused(
      `Du hast schon ${String(mostOpenRequests)} offene Anträge. Warte, bis das Büro entschieden hat, oder ziehe einen zurück.`,
    )
  }

  // The last day the office can turn a course down, and the state whose law
  // set it, the one the person works in now (#1294), kept with the request.
  let answerBy: IsoDate | null = null
  let lawState: string | null = null

  if (values.kind === 'education_leave') {
    // Read once: a change of it meanwhile would otherwise take the law from
    // the state before and the holidays from the one after.
    const setting = await holidaySettingOf(tx)
    const rule = await refuseWithoutLaw(tx, person.id, values.firstDay, setting)

    answerBy = educationLeaveAnswerBy(
      rule,
      todayInGermany(),
      values.firstDay,
      answerHolidays(setting, rule),
    )
    lawState = rule.state
  }

  await refuseOverlap(tx, person.id, { ...values, state: 'requested' })

  const [created] = await tx
    .insert(absences)
    .values({ ...values, tenantId, personId: person.id, state: 'requested', answerBy, lawState })
    .returning()

  if (!created) {
    throw new Error('The request was not written.')
  }

  return created
}

/**
 * The kind somebody asks for: leave unless they ask for leave for further
 * education. A sickness is never asked for, it is entered by the office; a
 * request that names one is leave, as it always was.
 */
function requestedKind(kind: unknown): 'vacation' | 'education_leave' {
  return kind === 'education_leave' ? 'education_leave' : 'vacation'
}

/** Takes back a request of one's own the office has not decided yet. */
export async function withdraw(
  tx: TenantTransaction,
  userId: string,
  id: string,
  now: Date,
): Promise<void> {
  const person = await personOfUser(tx, userId)
  const row = await absenceOf(tx, id)

  if (person === null || row.personId !== person.id) {
    throw new AbsenceNotFound()
  }

  if (row.state !== 'requested') {
    throw new AbsenceRefused(withdrawnTooLate)
  }

  // A course past its last day for an answer counts as granted by the law
  // (#1294), as if the office had approved it, even before the pass writes so.
  if (
    row.kind === 'education_leave' &&
    row.answerBy !== null &&
    todayInGermany(now) > row.answerBy
  ) {
    throw new AbsenceRefused(withdrawnTooLate)
  }

  // Still requested at the moment of the write, not only when it was read: a
  // decision of the office in between would otherwise be taken out with it.
  const [taken] = await tx
    .update(absences)
    .set({ deletedAt: now })
    .where(stillRequested(row.id))
    .returning({ id: absences.id })

  if (!taken) {
    await absenceOf(tx, id)

    throw new AbsenceRefused(withdrawnTooLate)
  }
}

const withdrawnTooLate =
  'Über diesen Antrag ist schon entschieden; zurückziehen kann ihn nur das Büro.'

/** A request nobody decided and nobody took back, as it stands when a statement writes it. */
function stillRequested(id: string) {
  return and(
    eq(absences.id, id as AbsenceId),
    eq(absences.state, 'requested'),
    isNull(absences.deletedAt),
  )
}

/** Who is away when, for whoever plans: the kind only for whoever keeps absences. */
export interface PlanningEntry {
  readonly personId: string
  readonly name: string
  readonly kind: AbsenceKind | 'absent'
  readonly firstDay: IsoDate
  readonly lastDay: IsoDate
  readonly startsAtNoon: boolean
  readonly endsAtNoon: boolean
}

/** At most this many days at once, a year and a month. */
export const planningDays = 400

export async function planning(
  tx: TenantTransaction,
  from: IsoDate,
  to: IsoDate,
  seesKinds: boolean,
): Promise<readonly PlanningEntry[]> {
  const staff = await tx
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(isNull(people.deletedAt))
  const names = new Map(staff.map((person) => [person.id, person.name]))
  const rows = await absencesBetween(tx, [...names.keys()], from, to)

  return rows
    .filter((row) => row.state === 'approved')
    .map((row) => ({
      personId: row.personId,
      name: names.get(row.personId) ?? '',
      kind: seesKinds ? row.kind : 'absent',
      firstDay: row.firstDay,
      lastDay: row.lastDay,
      startsAtNoon: row.startsAtNoon,
      endsAtNoon: row.endsAtNoon,
    }))
}

/** The holidays of the business for a year, or of another state to look at before saving. */
export interface HolidayView {
  readonly state: HolidaySetting['state'] | null
  readonly local: readonly string[]
  readonly shown: HolidaySetting['state'] | null
  /** The local holidays of the state shown, each with its day in the year. */
  readonly options: readonly (LocalHoliday & { readonly on: IsoDate | null })[]
  readonly holidays: readonly Holiday[]
}

export async function holidayView(
  tx: TenantTransaction,
  year: number,
  look?: unknown,
): Promise<HolidayView> {
  const setting = await holidaySettingOf(tx)
  const shown = isFederalState(look) ? look : (setting?.state ?? null)

  if (shown === null) {
    return { state: null, local: [], shown: null, options: [], holidays: [] }
  }

  const local = setting !== null && setting.state === shown ? setting.local : []

  return {
    state: setting?.state ?? null,
    local: setting?.local ?? [],
    shown,
    options: localHolidaysOf(shippedRules, shown).map((option) => ({
      ...option,
      on:
        holidaysIn(shippedRules, { state: shown, local: [option.key] }, year).find(
          (holiday) => holiday.key === option.key,
        )?.on ?? null,
    })),
    holidays: holidaysIn(shippedRules, { state: shown, local }, year),
  }
}

/** Where the business is, and which of the local holidays of its state it counts. */
export async function setHolidays(
  tx: TenantTransaction,
  tenantId: TenantId,
  input: { readonly state?: unknown; readonly local?: unknown },
): Promise<HolidaySetting> {
  if (!isFederalState(input.state)) {
    throw new AbsenceRefused('Wählen Sie ein Bundesland.')
  }

  const offered = new Set(localHolidaysOf(shippedRules, input.state).map((holiday) => holiday.key))
  const local = Array.isArray(input.local) ? [...new Set(input.local)] : []

  if (local.some((key) => typeof key !== 'string' || !offered.has(key))) {
    throw new AbsenceRefused('Ein örtlicher Feiertag gehört nicht zu diesem Bundesland.')
  }

  const [current] = await tx.select().from(holidaySettings).where(isNull(holidaySettings.deletedAt))
  const values = { state: input.state, localHolidays: local as string[] }

  if (current) {
    await tx.update(holidaySettings).set(values).where(eq(holidaySettings.id, current.id))
  } else {
    await tx.insert(holidaySettings).values({ tenantId, ...values })
  }

  return { state: input.state, local: values.localHolidays }
}

/** How a span of days would count for a person, before it is saved. */
export interface DayCount {
  readonly workingHalfDays: number
  /** Null for a sickness. */
  readonly leaveHalfDays: number | null
  readonly holidays: number
  /**
   * What is left of the leave of the year of the first day after this and
   * every open request; for leave for further education, of its period.
   */
  readonly restAfterHalfDays: number
  /** For leave for further education, the law and the terms if it were asked for today. */
  readonly education: {
    readonly facts: EducationLeaveFacts
    readonly terms: EducationLeaveTerms | null
  } | null
}

async function countFor(
  tx: TenantTransaction,
  person: { id: string; joinedOn: IsoDate | null },
  input: AbsenceInput,
  kind: AbsenceKind,
  /** The absence the office is changing: its days count once, as the new ones. */
  except?: string,
): Promise<DayCount> {
  const values = checked(input, kind)
  const year = Number(values.firstDay.slice(0, 4))
  const { from, to } = yearOf(year)
  const setting = await holidaySettingOf(tx)
  const isHoliday = holidaysOf(setting)
  const times = (await timesOf(tx, [person.id])).get(person.id) ?? []
  const rows = (
    await absencesBetween(
      tx,
      [person.id],
      from < values.firstDay ? from : values.firstDay,
      to > values.lastDay ? to : values.lastDay,
    )
  ).filter((row) => row.id !== except)
  const spans = rows.map(spanOf)
  const count = countAbsence({ ...values, state: 'requested' }, { others: spans, times, isHoliday })
  const leave = leaveYear({
    year,
    entitlement: await entitlementOf(tx, person.id, year),
    absences: spans,
    times,
    isHoliday,
  })
  const holidays = holidaysAround(setting, [values]).filter(
    (on) => on >= values.firstDay && on <= values.lastDay,
  ).length

  if (kind === 'education_leave') {
    const facts = await educationFacts(tx, person, values.firstDay, except)
    const { rule } = await ruleOfPerson(tx, person.id, values.firstDay, setting)
    const inPeriod =
      facts.period === null
        ? 0
        : (countAbsence(
            { ...values, state: 'requested' },
            { others: spans, times, isHoliday, from: facts.period.from, to: facts.period.to },
          ).leaveHalfDays ?? 0)

    return {
      workingHalfDays: count.workingHalfDays,
      leaveHalfDays: count.leaveHalfDays,
      holidays,
      restAfterHalfDays: facts.restHalfDays - facts.requestedHalfDays - inPeriod,
      education: {
        facts,
        terms:
          rule === null ? null : termsOf(rule, values, todayInGermany(), person.joinedOn, setting),
      },
    }
  }

  return {
    workingHalfDays: count.workingHalfDays,
    leaveHalfDays: count.leaveHalfDays,
    holidays,
    restAfterHalfDays: leave.restHalfDays - leave.requestedHalfDays - (count.leaveHalfDays ?? 0),
    education: null,
  }
}

/** The count of a span for a person of the business, for the form of the office. */
export async function countForPerson(
  tx: TenantTransaction,
  personId: string,
  input: AbsenceInput,
  except?: string,
): Promise<DayCount> {
  const kind = (absenceKinds as readonly unknown[]).includes(input.kind)
    ? (input.kind as AbsenceKind)
    : 'vacation'

  return countFor(tx, await personOf(tx, personId), input, kind, except)
}

/** The count of a span of leave for whoever asks, for their request. */
export async function countForMe(
  tx: TenantTransaction,
  userId: string,
  input: AbsenceInput,
): Promise<DayCount> {
  const person = await personOfUser(tx, userId)

  if (person === null) {
    throw new AbsenceNotFound()
  }

  return countFor(tx, person, input, requestedKind(input.kind))
}
