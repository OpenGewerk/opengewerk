import type {
  AbsenceKind,
  AbsenceState,
  FederalState,
  Holiday,
  IsoDate,
  LeaveYear,
  LocalHoliday,
} from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/**
 * Leave and sickness (#288) and the public holidays they count with, as the
 * server hands them out. Every count is the server's, from `domain`; a screen
 * only shows it.
 */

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
  readonly decidedAt: string | null
  /** When the office recorded that the arbitration board is called for a course (#1294). */
  /** Missing from a server of the version before. */
  readonly arbitrationAt?: string | null
  readonly workingHalfDays: number
  readonly leaveHalfDays: number | null
  readonly sickHalfDays: number
  readonly holidays: number
  /** For leave for further education, its terms by the law of the person's state (#1294). */
  readonly terms: EducationLeaveTerms | null
}

/** The terms of a request for leave for further education (#1294). */
export interface EducationLeaveTerms {
  /** Nothing where the person works in a state without such a law by now. */
  readonly announceBy: IsoDate | null
  readonly late: boolean
  /** The last day the office can turn it down; after it, it counts as granted. */
  readonly answerBy: IsoDate | null
  readonly early: boolean
  readonly source: string
  /** Whether the office can record now that the arbitration board is called. */
  readonly arbitration: boolean
}

/** The law of a state for leave for further education, as the server reads it (#1294). */
export interface EducationLeaveLaw {
  readonly source: string
  readonly reviewed: boolean
  readonly days: number
  readonly periodYears: 1 | 2
  readonly waitingMonths: number
  readonly noticeWeeks: number
  readonly deemedGranted: 'after_request' | 'before_start' | 'never'
  readonly deemedGrantedWeeks: number | null
  readonly smallEmployer: string | null
  /** Missing from a server of the version before (#1314). */
  readonly refusals?: readonly string[]
  /** What the package says of the law beyond its numbers, shown as it is. */
  readonly note: string | null
}

/** The leave for further education of a person in the period of a day (#1294). */
export interface EducationLeaveFacts {
  readonly state: FederalState | null
  readonly stateName: string | null
  readonly own: boolean
  readonly law: EducationLeaveLaw | null
  /** The first law still to come; missing from a server of the version before (#1297). */
  readonly ahead?: { readonly from: IsoDate; readonly law: EducationLeaveLaw } | null
  readonly period: { readonly from: IsoDate; readonly to: IsoDate } | null
  readonly entitledHalfDays: number
  readonly approvedHalfDays: number
  readonly requestedHalfDays: number
  readonly restHalfDays: number
  readonly waitedOn: IsoDate | null
}

export interface RequestView extends AbsenceView {
  readonly name: string
  readonly restAfterHalfDays: number
  /** For leave for further education, the days of its period. */
  readonly entitledHalfDays: number | null
  readonly period: { readonly from: IsoDate; readonly to: IsoDate } | null
  readonly alsoAway: readonly {
    readonly name: string
    readonly firstDay: IsoDate
    readonly lastDay: IsoDate
  }[]
}

export interface AbsenceOverview {
  readonly year: number
  readonly state: FederalState | null
  readonly people: readonly {
    readonly id: string
    readonly name: string
    readonly leave: LeaveYear
    readonly awayToday: { readonly kind: AbsenceKind; readonly lastDay: IsoDate } | null
  }[]
  readonly requests: readonly RequestView[]
}

export interface PersonYear {
  readonly person: {
    readonly id: string
    readonly name: string
    readonly joinedOn: IsoDate | null
    readonly leftOn: IsoDate | null
  }
  readonly year: number
  readonly state: FederalState | null
  readonly leave: LeaveYear
  readonly restBefore: number
  /** Missing from a server of the version before, which knows no leave for further education. */
  readonly education?: EducationLeaveFacts
  readonly absences: readonly AbsenceView[]
}

/** The days of an absence as a form sends them. */
export interface AbsenceDays {
  readonly firstDay: IsoDate
  readonly lastDay: IsoDate
  readonly startsAtNoon: boolean
  readonly endsAtNoon: boolean
  readonly note?: string | null
}

export interface HolidayView {
  readonly state: FederalState | null
  readonly local: readonly string[]
  readonly shown: FederalState | null
  readonly options: readonly (LocalHoliday & { readonly on: IsoDate | null })[]
  readonly holidays: readonly Holiday[]
}

/** A period of leave for further education: "2027", or "2027/2028" for two years. */
export function periodText(period: { readonly from: IsoDate; readonly to: IsoDate }): string {
  const from = period.from.slice(0, 4)
  const to = period.to.slice(0, 4)

  return from === to ? from : `${from}/${to}`
}

/** Everything the screens of absences read, so that a change makes all of them read again. */
export const absencesKey = ['absences'] as const

/** The holidays of the business are kept under `absencesKey`, which go by them. */
export const holidaysKey = [...absencesKey, 'holidays'] as const

const json = (body: unknown) => ({ body: JSON.stringify(body) })

export function absenceOverview(year: number): Promise<AbsenceOverview> {
  return request<AbsenceOverview>(`/absences?year=${String(year)}`)
}

export function personYear(personId: string, year: number): Promise<PersonYear> {
  return request<PersonYear>(
    `/absences/people/${encodeURIComponent(personId)}?year=${String(year)}`,
  )
}

/** One's own year, with what begins after it (#1297). */
export interface OwnYear extends PersonYear {
  /** Missing from a server of the version before. */
  readonly later?: readonly AbsenceView[]
}

export function ownYear(year: number): Promise<OwnYear | null> {
  return request<OwnYear | null>(`/absences/mine?year=${String(year)}`)
}

export function enterAbsence(
  personId: string,
  kind: AbsenceKind,
  days: AbsenceDays,
): Promise<AbsenceView> {
  return request<AbsenceView>('/absences', { method: 'POST', ...json({ personId, kind, ...days }) })
}

export function changeAbsence(id: string, days: Partial<AbsenceDays>): Promise<AbsenceView> {
  return request<AbsenceView>(`/absences/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    ...json(days),
  })
}

export function removeAbsence(id: string): Promise<void> {
  return request<void>(`/absences/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function approveRequest(id: string): Promise<AbsenceView> {
  return request<AbsenceView>(`/absences/${encodeURIComponent(id)}/approve`, { method: 'POST' })
}

/** The arbitration board is called for a course (#1294): it no longer counts as granted by itself. */
export function recordArbitration(id: string): Promise<AbsenceView> {
  return request<AbsenceView>(`/absences/${encodeURIComponent(id)}/arbitration`, {
    method: 'POST',
  })
}

export function rejectRequest(id: string, answer: string): Promise<AbsenceView> {
  return request<AbsenceView>(`/absences/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    ...json({ answer }),
  })
}

export function setEntitlement(
  personId: string,
  year: number,
  halves: { readonly entitledHalfDays: number; readonly carriedHalfDays: number },
): Promise<unknown> {
  return request<unknown>(
    `/absences/people/${encodeURIComponent(personId)}/entitlements/${String(year)}`,
    {
      method: 'PUT',
      ...json(halves),
    },
  )
}

export function askForLeave(
  days: AbsenceDays,
  kind: 'vacation' | 'education_leave' = 'vacation',
): Promise<AbsenceView> {
  return request<AbsenceView>('/absences/mine', { method: 'POST', ...json({ kind, ...days }) })
}

/** The state a person works in, for their leave for further education; null is the business's (#1294). */
export function setWorkState(personId: string, state: FederalState | null): Promise<unknown> {
  return request<unknown>(`/absences/people/${encodeURIComponent(personId)}/state`, {
    method: 'PUT',
    ...json({ state }),
  })
}

export function takeBackRequest(id: string): Promise<void> {
  return request<void>(`/absences/mine/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function holidaySettings(year: number, state?: FederalState): Promise<HolidayView> {
  return request<HolidayView>(
    `/holidays?year=${String(year)}${state === undefined ? '' : `&state=${state}`}`,
  )
}

export function setHolidaySettings(
  state: FederalState,
  local: readonly string[],
): Promise<unknown> {
  return request<unknown>('/holidays', { method: 'PUT', ...json({ state, local }) })
}

/** How a span would count, before it is saved. */
export interface DayCount {
  readonly workingHalfDays: number
  readonly leaveHalfDays: number | null
  readonly holidays: number
  readonly restAfterHalfDays: number
  /** For leave for further education, the law and the terms if it were asked for today. */
  readonly education: {
    readonly facts: EducationLeaveFacts
    readonly terms: EducationLeaveTerms | null
  } | null
}

function spanQuery(days: Omit<AbsenceDays, 'note'>): string {
  return new URLSearchParams({
    firstDay: days.firstDay,
    lastDay: days.lastDay,
    startsAtNoon: String(days.startsAtNoon),
    endsAtNoon: String(days.endsAtNoon),
  }).toString()
}

export function daysForPerson(
  personId: string,
  kind: AbsenceKind,
  days: Omit<AbsenceDays, 'note'>,
  /** The absence being changed, which counts once, as its new days. */
  except?: string,
): Promise<DayCount> {
  return request<DayCount>(
    `/absences/people/${encodeURIComponent(personId)}/days?${spanQuery(days)}&kind=${kind}${
      except === undefined ? '' : `&except=${encodeURIComponent(except)}`
    }`,
  )
}

export function daysForMe(
  days: Omit<AbsenceDays, 'note'>,
  kind: 'vacation' | 'education_leave' = 'vacation',
): Promise<DayCount> {
  return request<DayCount>(`/absences/mine/days?${spanQuery(days)}&kind=${kind}`)
}
