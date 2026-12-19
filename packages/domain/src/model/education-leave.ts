import {
  addDays,
  addMonths,
  type FederalState,
  type IsoDate,
  ruleScopeNames,
} from '@opengewerk/platform-domain'
import {
  inForce,
  shippedStateLaw,
  type StateLawEducationLeave,
} from '@opengewerk/platform-domain/state-law'

import { weekdayOf } from './appointment.js'

/**
 * Leave for further education as a kind of absence (#1294, Feature-Gliederung
 * 4.9): what the law of the state a person works in says about it, read from
 * the state law of the foundation (ADR 0018). Bayern has no law, and a state
 * whose law is not in the package has no leave of this kind either.
 *
 * Everything here is counted in calendar days of the law, in half days of
 * leave like the rest of the absences, and with no clock: a day is a day.
 */

export type EducationLeaveRule = StateLawEducationLeave

/** The law in force in a state on a day, or nothing where the state has none. */
export function educationLeaveRule(state: FederalState, on: IsoDate): EducationLeaveRule | null {
  return inForce(shippedStateLaw.educationLeave, state, on)[0] ?? null
}

/**
 * The first law of a state that is still to come, where none is in force on a
 * day: Sachsen has its first one from 2027, and who wants leave in the spring
 * asks for it in the year before (#1297). Nothing where a law is in force, or
 * none is known. Of a day long ago it is the oldest version in the package,
 * which says nothing about the law before it.
 */
export function educationLeaveRuleAhead(
  state: FederalState,
  on: IsoDate,
): EducationLeaveRule | null {
  if (educationLeaveRule(state, on) !== null) {
    return null
  }

  return (
    shippedStateLaw.educationLeave
      .filter((rule) => rule.state === state && rule.validFrom > on)
      .sort((one, other) => one.validFrom.localeCompare(other.validFrom))[0] ?? null
  )
}

/** A period of leave for further education: whole calendar years. */
export interface EducationLeavePeriod {
  readonly from: IsoDate
  readonly to: IsoDate
}

/**
 * The period a day falls in. Every period is one or two calendar years. Where
 * it is counted from the first leave, that is the earliest one not turned
 * down; until there is one, the period starts with the year of the day. Where
 * it is counted from the year somebody was taken on, or the year after, that
 * is the day of entry in the file; a file without one starts with the year of
 * the day, and the year of entry itself has no period where the law counts
 * from the year after.
 */
export function educationLeavePeriod(
  rule: EducationLeaveRule,
  on: IsoDate,
  facts: { readonly joinedOn: IsoDate | null; readonly firstLeaveYear: number | null },
): EducationLeavePeriod | null {
  const year = Number(on.slice(0, 4))
  const joined = facts.joinedOn === null ? null : Number(facts.joinedOn.slice(0, 4))
  let anchor: number

  switch (rule.periodStart) {
    case 'calendar_year':
      anchor = year
      break
    case 'odd_year':
      anchor = year % 2 === 0 ? year - 1 : year
      break
    case 'first_leave':
      // A day before the first leave there is would itself be the first.
      anchor = Math.min(facts.firstLeaveYear ?? year, year)
      break
    case 'first_employment':
      anchor = joined ?? year
      break
    case 'year_after_entry':
      anchor = joined === null ? year : joined + 1

      if (year < anchor) {
        return null
      }

      break
  }

  const start = anchor + rule.periodYears * Math.floor((year - anchor) / rule.periodYears)

  return {
    from: `${String(start)}-01-01` as IsoDate,
    to: `${String(start + rule.periodYears - 1)}-12-31` as IsoDate,
  }
}

/**
 * The days of a period in half days, for somebody who works on so many days
 * of the week. The law names them for five; whoever works fewer days has
 * fewer, rounded to the nearest half day. Where the period is two years from
 * an odd year, whoever joins in the even year has half of it in that year
 * (Mecklenburg-Vorpommern, Rheinland-Pfalz).
 */
export function educationLeaveHalfDays(
  rule: EducationLeaveRule,
  workingDays: number,
  facts: {
    readonly period?: EducationLeavePeriod | null
    readonly joinedOn?: IsoDate | null
  } = {},
): number {
  const joined = facts.joinedOn ? Number(facts.joinedOn.slice(0, 4)) : null
  const joinedInSecondYear =
    rule.periodStart === 'odd_year' &&
    facts.period !== null &&
    facts.period !== undefined &&
    joined !== null &&
    joined === Number(facts.period.to.slice(0, 4))
  const days = joinedInSecondYear ? rule.days / 2 : rule.days

  return Math.round((days * 2 * workingDays) / 5)
}

/** The first day after the waiting time, or nothing for a file without a day of entry. */
export function educationLeaveWaitedOn(
  rule: EducationLeaveRule,
  joinedOn: IsoDate | null,
): IsoDate | null {
  return joinedOn === null ? null : addMonths(joinedOn, rule.waitingMonths)
}

/** The last day the leave is to be announced by, so many weeks before its first day. */
export function educationLeaveAnnounceBy(rule: EducationLeaveRule, firstDay: IsoDate): IsoDate {
  return addDays(firstDay, -7 * rule.noticeWeeks)
}

/**
 * The last day the office can turn a request down; from the day after, the
 * request counts as granted. Some states count the weeks from the request,
 * others back from the first day. A request made after that day, too late for
 * the law, starts no such fiction, and neither does a state without one.
 *
 * Counted from the request, a last day on a Saturday, a Sunday or a holiday
 * moves to the next working day, as for anything to be declared within a time
 * (§ 193 BGB). Counted back it stays, as moving it would take from the time
 * the law keeps free before the leave.
 */
export function educationLeaveAnswerBy(
  rule: EducationLeaveRule,
  askedOn: IsoDate,
  firstDay: IsoDate,
  isHoliday: (on: IsoDate) => boolean,
): IsoDate | null {
  if (rule.deemedGranted === 'never' || rule.deemedGrantedWeeks === null) {
    return null
  }

  const weeks = 7 * rule.deemedGrantedWeeks

  if (rule.deemedGranted === 'before_start') {
    const by = addDays(firstDay, -weeks)

    return by < askedOn ? null : by
  }

  let by = addDays(askedOn, weeks)

  // Monday is 0, so a Saturday is 5 and a Sunday 6.
  while (weekdayOf(by) >= 5 || isHoliday(by)) {
    by = addDays(by, 1)
  }

  return by
}

/** The hint of a small employer with its paragraph, or nothing where the law has none. */
export function educationLeaveSmallEmployer(rule: EducationLeaveRule): string | null {
  if (rule.noClaim === null) {
    return null
  }

  const size =
    rule.noClaim.comparison === 'below'
      ? `weniger als ${String(rule.noClaim.employees)}`
      : `höchstens ${String(rule.noClaim.employees)}`

  return (
    `Ein Betrieb mit ${size} Beschäftigten muss keinen Bildungsurlaub geben (${rule.source}). ` +
    'Ob das hier zutrifft, entscheidet der Betrieb.'
  )
}

/**
 * The states whose law lets no request count as granted while the
 * arbitration board is called (Baden-Württemberg, § 7 BzG BW). The package of
 * the state law says so only in its text so far; a field for it comes with
 * #1314, and this list goes then. Decided by Moritz on 16.12.2026: the office
 * records it at the request, while the last day for an answer is to come.
 */
export const educationLeaveArbitrationStates: readonly FederalState[] = ['DE-BW']

/** Whether the office can record the arbitration board for a request in a state. */
export function educationLeaveKnowsArbitration(state: FederalState | null): boolean {
  return state !== null && educationLeaveArbitrationStates.includes(state)
}

/** The name of the state, as a sentence reads it after "in". */
export function educationLeaveStateName(state: FederalState): string {
  return ruleScopeNames[state]
}
