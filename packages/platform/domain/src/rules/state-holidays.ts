import holidays from './state-law/holidays.json' with { type: 'json' }
import type { RuleRecord } from './rule.js'

/**
 * The public holidays of the federal states, a package of rule records like
 * any other (ADR 0018). It stands in a module of its own so that whoever only
 * counts days off loads the holidays and not the rest of the law of the
 * states: a page that shows a calendar has no use for the inspections of a
 * garage.
 */
export interface StateHolidayPackage {
  readonly package: string
  readonly note: string
  readonly records: readonly RuleRecord[]
}

export const stateHolidays = holidays as StateHolidayPackage
