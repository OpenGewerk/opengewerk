import type { IsoDate } from '../model/identifier.js'

/**
 * Whether a text is a day the calendar has: 2028-02-29 is, 2027-02-29 is not.
 * No day before the year 1000: nobody means one, a date field tells a year by
 * the digit, 0202 on the way to 2026, and the year 0 the database does not
 * know. It has an entry of its own into the package and stays out of
 * the index: an application may have a function of the same name, and two of
 * them in one star export clash.
 */
export function isCalendarDay(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1000') {
    return false
  }

  const day = new Date(`${value}T00:00:00Z`)

  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
}
