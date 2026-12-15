import { isCalendarDay } from '../model/calendar.js'
import { type RuleRecord, RuleError } from './rule.js'
import holidays from './state-law/holidays.json' with { type: 'json' }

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

/**
 * The holidays, with every day checked against the calendar. The rule
 * engine checks scope and overlap when an application loads them; a day
 * like 2026-02-30 it would take, so it is refused here first.
 */
export function checkedHolidays(source: StateHolidayPackage): StateHolidayPackage {
  for (const record of source.records) {
    if (
      !isCalendarDay(record.validFrom) ||
      (record.validUntil !== null && !isCalendarDay(record.validUntil))
    ) {
      throw new RuleError(`Feiertag ${record.key}: validFrom oder validUntil ist kein Tag.`)
    }
  }

  return source
}

export const stateHolidays = /* @__PURE__ */ checkedHolidays(holidays as StateHolidayPackage)
