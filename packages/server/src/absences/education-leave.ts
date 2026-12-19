import {
  type AbsenceId,
  addDays,
  berlinClock,
  countAbsence,
  type FederalState,
  type HolidaySetting,
  isFederalState,
  type IsoDate,
  type PersonId,
  type TenantId,
  weekdayMinutes,
  weekdays,
  workingTimeOn,
} from '@opengewerk/domain'
import {
  educationLeaveAnnounceBy,
  educationLeaveAnswerBy,
  educationLeaveHalfDays,
  educationLeaveKnowsArbitration,
  educationLeavePeriod,
  type EducationLeaveRule,
  educationLeaveRule,
  educationLeaveRuleAhead,
  educationLeaveRefusals,
  educationLeaveSmallEmployer,
  educationLeaveStateName,
  educationLeaveWaitedOn,
} from '@opengewerk/domain/education-leave'
import type { Database, TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, isNull, lt, min, ne } from 'drizzle-orm'

import { absences, people, personWorkStates } from '../database/schema/index.js'
import {
  AbsenceNotFound,
  AbsenceOverlaps,
  AbsenceRefused,
  absencesBetween,
  holdAbsencesOf,
  holidaySettingOf,
  holidaysOf,
  refuseOverlap,
  timesOf,
} from './absences.js'

/**
 * Leave for further education (#1294, Feature-Gliederung 4.9): which law a
 * person's leave follows, what is left of it in its period, and the terms of
 * a request, from the state law of the foundation through `domain`.
 *
 * The law is the one of the state the person works in: the state of the
 * business, from its holidays, unless the office set another for the person.
 * The waiting time, the notice and the days of a period are hints for the
 * office, which may grant more than the law asks; the day a request counts
 * as granted is not, and after it the request can no longer be turned down.
 */

type Row = typeof absences.$inferSelect

/** The law that holds for a person, in the words and numbers a screen needs. */
export interface EducationLeaveLaw {
  readonly source: string
  readonly reviewed: boolean
  readonly days: number
  readonly periodYears: 1 | 2
  readonly waitingMonths: number
  readonly noticeWeeks: number
  readonly deemedGranted: EducationLeaveRule['deemedGranted']
  readonly deemedGrantedWeeks: number | null
  /** The hint of a small employer with its paragraph, or nothing where the law has none. */
  readonly smallEmployer: string | null
  /** The grounds with a number for turning a request down, after "wenn" (#1314). */
  readonly refusals: readonly string[]
  /**
   * What the package says of the law beyond its numbers, as read at the
   * official source: reasons the employer may turn a course down, what holds
   * for apprentices, exceptions to the fiction. Shown as it is, not acted on.
   */
  readonly note: string | null
}

/** The leave for further education of a person around a day. */
export interface EducationLeaveFacts {
  /** The state whose law holds, or nothing while the business has none. */
  readonly state: FederalState | null
  readonly stateName: string | null
  /** Whether the office set the state for the person, apart from the business. */
  readonly own: boolean
  /** Nothing where the state has no such law. */
  readonly law: EducationLeaveLaw | null
  /** The first law still to come, where the state has none on the day (#1297). */
  readonly ahead: { readonly from: IsoDate; readonly law: EducationLeaveLaw } | null
  /** The period the day falls in; nothing in the year of entry where the law counts from the year after. */
  readonly period: { readonly from: IsoDate; readonly to: IsoDate } | null
  readonly entitledHalfDays: number
  readonly approvedHalfDays: number
  readonly requestedHalfDays: number
  readonly restHalfDays: number
  /** The first day after the waiting time, or nothing for a file without a day of entry. */
  readonly waitedOn: IsoDate | null
}

/** The terms of one request: by when it was to be announced, and until when it can be turned down. */
export interface EducationLeaveTerms {
  /** Nothing where the person works in a state without such a law by now. */
  readonly announceBy: IsoDate | null
  /** Asked for after `announceBy`. */
  readonly late: boolean
  /** The last day it can be turned down; nothing where the law knows no such day. */
  readonly answerBy: IsoDate | null
  /** Its first day lies before the end of the waiting time. */
  readonly early: boolean
  readonly source: string
  /**
   * Whether the office can record now that the arbitration board is called:
   * a request in a state whose law knows it, before its last day for an answer.
   */
  readonly arbitration: boolean
}

function lawOf(rule: EducationLeaveRule): EducationLeaveLaw {
  return {
    source: rule.source,
    reviewed: rule.reviewed,
    days: rule.days,
    periodYears: rule.periodYears,
    waitingMonths: rule.waitingMonths,
    noticeWeeks: rule.noticeWeeks,
    deemedGranted: rule.deemedGranted,
    deemedGrantedWeeks: rule.deemedGrantedWeeks,
    smallEmployer: educationLeaveSmallEmployer(rule),
    refusals: educationLeaveRefusals(rule),
    note: rule.note ?? null,
  }
}

/** The state the office set for a person, or nothing where it is the business's. */
export async function workStateOf(
  tx: TenantTransaction,
  personId: string,
): Promise<FederalState | null> {
  const [row] = await tx
    .select({ state: personWorkStates.state })
    .from(personWorkStates)
    .where(
      and(eq(personWorkStates.personId, personId as PersonId), isNull(personWorkStates.deletedAt)),
    )

  return row !== undefined && isFederalState(row.state) ? row.state : null
}

/** The state whose law a person's leave follows, and whether it is set for the person. */
export async function stateOfPerson(
  tx: TenantTransaction,
  personId: string,
  setting: HolidaySetting | null,
): Promise<{ readonly state: FederalState | null; readonly own: boolean }> {
  const own = await workStateOf(tx, personId)

  return own !== null ? { state: own, own: true } : { state: setting?.state ?? null, own: false }
}

/** The year of the first leave for further education of a person not turned down. */
async function firstLeaveYear(
  tx: TenantTransaction,
  personId: string,
  except?: string,
): Promise<number | null> {
  const [row] = await tx
    .select({ first: min(absences.firstDay) })
    .from(absences)
    .where(
      and(
        eq(absences.personId, personId as PersonId),
        eq(absences.kind, 'education_leave'),
        ne(absences.state, 'rejected'),
        isNull(absences.deletedAt),
        except === undefined ? undefined : ne(absences.id, except as AbsenceId),
      ),
    )

  return row?.first === null || row?.first === undefined ? null : Number(row.first.slice(0, 4))
}

/** Days of the week with agreed hours in the working time of a day. */
function workingDaysOn(times: Parameters<typeof countAbsence>[1]['times'], on: IsoDate): number {
  const time = workingTimeOn(times, on)

  return time === null ? 0 : weekdays.filter((day) => time[weekdayMinutes[day]] > 0).length
}

/**
 * The rule of a person's state on a day, or nothing. Where the business is
 * comes from whoever asks: the last day for an answer follows its holidays as
 * well, and read once for each, the two could be of different states.
 */
export async function ruleOfPerson(
  tx: TenantTransaction,
  personId: string,
  on: IsoDate,
  setting: HolidaySetting | null,
): Promise<{
  readonly state: FederalState | null
  readonly own: boolean
  readonly rule: EducationLeaveRule | null
}> {
  const { state, own } = await stateOfPerson(tx, personId, setting)

  return { state, own, rule: state === null ? null : educationLeaveRule(state, on) }
}

/**
 * What a person has of their leave for further education in the period of a
 * day: entitled, approved, asked for and left, in half days. A span not yet
 * written, the one somebody is about to ask for, counts as asked for when it
 * is given, and only within the period.
 */
export async function educationFacts(
  tx: TenantTransaction,
  person: { readonly id: string; readonly joinedOn: IsoDate | null },
  on: IsoDate,
  /** An absence left out of the count, the one the office is changing. */
  except?: string,
): Promise<EducationLeaveFacts> {
  const setting = await holidaySettingOf(tx)
  const { state, own } = await stateOfPerson(tx, person.id, setting)
  const rule = state === null ? null : educationLeaveRule(state, on)
  const ahead = state === null ? null : educationLeaveRuleAhead(state, on)
  const nothing = {
    state,
    stateName: state === null ? null : educationLeaveStateName(state),
    own,
    law: null,
    ahead: ahead === null ? null : { from: ahead.validFrom, law: lawOf(ahead) },
    period: null,
    entitledHalfDays: 0,
    approvedHalfDays: 0,
    requestedHalfDays: 0,
    restHalfDays: 0,
    waitedOn: null,
  }

  if (rule === null) {
    return nothing
  }

  const period = educationLeavePeriod(rule, on, {
    joinedOn: person.joinedOn,
    firstLeaveYear: await firstLeaveYear(tx, person.id, except),
  })
  const waitedOn = educationLeaveWaitedOn(rule, person.joinedOn)

  if (period === null) {
    return { ...nothing, law: lawOf(rule), waitedOn }
  }

  const isHoliday = holidaysOf(setting)
  const times = (await timesOf(tx, [person.id])).get(person.id) ?? []
  const rows = (await absencesBetween(tx, [person.id], period.from, period.to)).filter(
    (row) => row.id !== except,
  )
  const spans = rows.map((row) => ({
    kind: row.kind,
    state: row.state,
    firstDay: row.firstDay,
    lastDay: row.lastDay,
    startsAtNoon: row.startsAtNoon,
    endsAtNoon: row.endsAtNoon,
  }))
  let approved = 0
  let requested = 0

  for (const span of spans) {
    if (span.kind !== 'education_leave' || span.state === 'rejected') {
      continue
    }

    const count = countAbsence(span, {
      others: spans,
      times,
      isHoliday,
      from: period.from,
      to: period.to,
    })

    if (span.state === 'approved') {
      approved += count.leaveHalfDays ?? 0
    } else {
      requested += count.leaveHalfDays ?? 0
    }
  }

  const entitled = educationLeaveHalfDays(rule, workingDaysOn(times, on), {
    period,
    joinedOn: person.joinedOn,
  })

  return {
    state,
    stateName: educationLeaveStateName(state as FederalState),
    own,
    law: lawOf(rule),
    ahead: null,
    period,
    entitledHalfDays: entitled,
    approvedHalfDays: approved,
    requestedHalfDays: requested,
    restHalfDays: entitled - approved,
    waitedOn,
  }
}

/** The day a request was made, in Germany. */
export function askedOn(row: Pick<Row, 'createdAt'>): IsoDate {
  return berlinClock(row.createdAt).day
}

/**
 * The days that are holidays for the last day for an answer: the ones where
 * the business is, or, until it says so, those of the state whose law sets the
 * day. A person may have a state of their own before the business has one, and
 * without holidays the request would count as granted a day early.
 */
export function answerHolidays(
  setting: HolidaySetting | null,
  rule: EducationLeaveRule,
): (on: IsoDate) => boolean {
  return holidaysOf(setting ?? { state: rule.state, local: [] })
}

/** The terms of a request under a rule, asked on a day. */
export function termsOf(
  rule: EducationLeaveRule,
  span: { readonly firstDay: IsoDate },
  asked: IsoDate,
  joinedOn: IsoDate | null,
  setting: HolidaySetting | null,
): EducationLeaveTerms {
  const announceBy = educationLeaveAnnounceBy(rule, span.firstDay)
  const waitedOn = educationLeaveWaitedOn(rule, joinedOn)

  return {
    announceBy,
    late: asked > announceBy,
    answerBy: educationLeaveAnswerBy(rule, asked, span.firstDay, answerHolidays(setting, rule)),
    early: waitedOn !== null && span.firstDay < waitedOn,
    source: rule.source,
    arbitration: false,
  }
}

/**
 * The office records that the arbitration board is called for a request
 * (#1294, decided by Moritz on 16.12.2026): in a state whose law then lets no
 * fiction begin, and only while its last day for an answer is to come. The
 * day goes, the moment stays; turning it down or approving it stays open, and
 * the change log keeps who recorded it.
 */
export async function recordArbitration(
  tx: TenantTransaction,
  id: string,
  now: Date,
): Promise<Row> {
  const [first] = await tx
    .select({ personId: absences.personId })
    .from(absences)
    .where(and(eq(absences.id, id as AbsenceId), isNull(absences.deletedAt)))

  if (!first) {
    throw new AbsenceNotFound()
  }

  await holdAbsencesOf(tx, first.personId)

  const [row] = await tx
    .select()
    .from(absences)
    .where(and(eq(absences.id, id as AbsenceId), isNull(absences.deletedAt)))

  if (!row) {
    throw new AbsenceNotFound()
  }

  // The law the request was asked for under decides, not the state set for
  // the person today: a state changed in between moves nothing (#1294).
  const lawState = isFederalState(row.lawState) ? row.lawState : null

  if (
    row.kind !== 'education_leave' ||
    row.state !== 'requested' ||
    !educationLeaveKnowsArbitration(lawState, row.firstDay as IsoDate)
  ) {
    throw new AbsenceRefused(
      'Eine Schiedsstelle lässt sich nur für einen offenen Antrag auf Bildungsurlaub in einem Land eintragen, dessen Gesetz sie kennt.',
    )
  }

  if (row.arbitrationAt !== null) {
    throw new AbsenceRefused('Die Schiedsstelle ist für diesen Antrag schon eingetragen.')
  }

  // The day of the check is the one after the lock, as for turning a request down.
  const today = berlinClock(new Date(Math.max(now.getTime(), Date.now()))).day

  if (row.answerBy === null || today > row.answerBy) {
    throw new AbsenceRefused(
      'Die Frist für eine Antwort ist schon vorbei oder läuft nicht; eine Schiedsstelle lässt sich nicht mehr eintragen.',
    )
  }

  const [written] = await tx
    .update(absences)
    .set({ answerBy: null, arbitrationAt: now })
    .where(
      and(
        eq(absences.id, row.id),
        eq(absences.state, 'requested'),
        eq(absences.answerBy, row.answerBy),
        isNull(absences.deletedAt),
      ),
    )
    .returning()

  if (!written) {
    throw new AbsenceRefused('Dieser Antrag hat sich inzwischen geändert. Bitte neu öffnen.')
  }

  return written
}

/** Refuses leave for further education where the state of the person has no such law. */
export async function refuseWithoutLaw(
  tx: TenantTransaction,
  personId: string,
  firstDay: IsoDate,
  setting: HolidaySetting | null,
): Promise<EducationLeaveRule> {
  const { state, rule } = await ruleOfPerson(tx, personId, firstDay, setting)

  if (rule === null) {
    const ahead = state === null ? null : educationLeaveRuleAhead(state, firstDay)

    if (state !== null && ahead !== null) {
      throw new AbsenceRefused(
        // What the package knows, not since when there is a claim: for most
        // states it holds the version that was read, and an older law before it.
        `Für ${educationLeaveStateName(state)} kennt OpenGewerk ein Gesetz über Bildungsurlaub erst ab dem ${ahead.validFrom.split('-').reverse().join('.')}.`,
      )
    }

    throw new AbsenceRefused(
      state === null
        ? 'Bildungsurlaub richtet sich nach dem Land. Das Büro trägt unter „Einstellungen“, „Feiertage“ ein, wo der Betrieb ist.'
        : `In ${educationLeaveStateName(state)} gibt es keinen Bildungsurlaub nach einem Gesetz, das OpenGewerk kennt.`,
    )
  }

  return rule
}

/**
 * Refuses to turn down a request for leave for further education after the
 * last day the law gives for that: from the day after, it counts as granted.
 */
export function refuseLateRejection(row: Row, now: Date): void {
  if (row.kind !== 'education_leave') {
    return
  }

  const answerBy = answerByOf(row)
  const today = berlinClock(now).day

  if (answerBy !== null && today > answerBy) {
    throw new AbsenceRefused(
      `Dieser Bildungsurlaub gilt seit ${germanDay(addDays(answerBy, 1))} als bewilligt, ` +
        'weil bis dahin keine Ablehnung kam. Ablehnen lässt er sich nicht mehr.',
    )
  }
}

/**
 * The last day a request can be turned down, as it was set when it was asked
 * for: a state set for the person or the business later does not move it, nor
 * take away a fiction that has begun.
 */
export function answerByOf(row: Pick<Row, 'answerBy'>): IsoDate | null {
  return row.answerBy
}

function germanDay(on: IsoDate): string {
  return `${on.slice(8, 10)}.${on.slice(5, 7)}.${on.slice(0, 4)}`
}

/**
 * Sets the state a person works in, or with nothing lets it be the
 * business's again. One row for a person: the one there is changed, a new
 * one written only where there is none.
 */
export async function setWorkState(
  tx: TenantTransaction,
  tenantId: TenantId,
  personId: string,
  input: { readonly state?: unknown },
  now: Date,
): Promise<{ readonly state: FederalState | null }> {
  const [person] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId as PersonId), isNull(people.deletedAt)))
    .for('share')

  if (!person) {
    throw new AbsenceNotFound()
  }

  const state = input.state ?? null

  if (state !== null && !isFederalState(state)) {
    throw new AbsenceRefused('Wählen Sie ein Bundesland oder das Land des Betriebs.')
  }

  // One after the other for the same person, so that two at once do not both find no row.
  await holdAbsencesOf(tx, person.id)

  const [row] = await tx
    .select()
    .from(personWorkStates)
    .where(and(eq(personWorkStates.personId, person.id), isNull(personWorkStates.deletedAt)))

  if (state === null) {
    if (row) {
      await tx
        .update(personWorkStates)
        .set({ deletedAt: now })
        .where(eq(personWorkStates.id, row.id))
    }

    return { state: null }
  }

  if (row) {
    await tx.update(personWorkStates).set({ state }).where(eq(personWorkStates.id, row.id))
  } else {
    await tx.insert(personWorkStates).values({ tenantId, personId: person.id, state })
  }

  return { state }
}

/**
 * Approves every request for leave for further education of a business
 * whose last day for an answer is over (#1294): it counts as granted by the
 * law, and the screens and the time account should say so without anybody
 * clicking. Run with the pass over every business each minute. Each request
 * on its own and only while it is still requested; one that overlaps leave
 * approved meanwhile stays for the office, which has to sort that out.
 * Returns the requests approved, for the message to whoever asked.
 */
export async function grantDeemedEducationLeave(
  database: Database,
  tenantId: TenantId,
  now: Date,
): Promise<readonly string[]> {
  const actor = { tenantId, reason: 'education-leave' }
  const today = berlinClock(now).day
  const waiting = await database.forTenant(actor, (tx) =>
    tx
      .select()
      .from(absences)
      .where(
        and(
          eq(absences.kind, 'education_leave'),
          eq(absences.state, 'requested'),
          isNull(absences.deletedAt),
          lt(absences.answerBy, today),
        ),
      )
      .orderBy(asc(absences.createdAt)),
  )
  const granted: string[] = []

  for (const candidate of waiting) {
    try {
      const done = await database.forTenant(actor, async (tx) => {
        await holdAbsencesOf(tx, candidate.personId)

        const [row] = await tx
          .select()
          .from(absences)
          .where(
            and(
              eq(absences.id, candidate.id),
              eq(absences.state, 'requested'),
              isNull(absences.deletedAt),
            ),
          )

        if (!row) {
          return false
        }

        const answerBy = answerByOf(row)

        if (answerBy === null || today <= answerBy) {
          return false
        }

        try {
          await refuseOverlap(tx, row.personId, { ...row, state: 'approved' }, row.id)
        } catch (error) {
          // Leave approved meanwhile on the same days: the office has to sort
          // that out, and the pass says nothing about it each minute.
          if (error instanceof AbsenceOverlaps) {
            return false
          }

          throw error
        }

        // Still requested and not taken back at the moment of the write: a
        // withdrawal takes no lock of the person and may come in between.
        const written = await tx
          .update(absences)
          .set({ state: 'approved', answer: null, decidedBy: null, decidedAt: now })
          .where(
            and(
              eq(absences.id, row.id),
              eq(absences.state, 'requested'),
              isNull(absences.deletedAt),
            ),
          )
          .returning({ id: absences.id })

        return written.length > 0
      })

      if (done) {
        granted.push(candidate.id)
      }
    } catch (error) {
      console.error('Ein Bildungsurlaub ließ sich nicht als bewilligt eintragen.', error)
    }
  }

  return granted
}
