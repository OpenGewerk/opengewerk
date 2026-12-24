import type { AwayDay, IsoDate, SupplementRow } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/** The wages of a month (#347), as the server works them out from the recorded time. */
export interface PersonWages {
  readonly personId: string
  readonly name: string
  readonly workMinutes: number
  readonly travelMinutes: number
  readonly supplements: readonly SupplementRow[]
  readonly daysAway: readonly AwayDay[]
  /** The nights away, each by the day it began. */
  readonly nights: readonly IsoDate[]
}

export interface WageMonth {
  readonly month: string
  readonly policySet: boolean
  readonly state: string | null
  readonly people: readonly PersonWages[]
}

export const wagesKey = ['wages'] as const

export function wageMonth(month: string): Promise<WageMonth> {
  return request(`/wages/${month}`)
}

/** Enters a night away of somebody, or takes it out again. */
export function setNightAway(personId: string, nightOf: string, away: boolean): Promise<unknown> {
  return request(`/wages/people/${encodeURIComponent(personId)}/nights/${nightOf}`, {
    method: away ? 'PUT' : 'DELETE',
    body: '{}',
  })
}
