import { addDays, type IsoDate } from '@opengewerk/domain'

/** Days in a row, the first and the last among them. */
export interface Days {
  readonly from: IsoDate
  readonly until: IsoDate
}

/**
 * How many days before the last success a fetch begins again. A bank books
 * some transactions with a day that is over; one that is there already is
 * known by its number.
 */
const overlapDays = 10

/**
 * From which day on the bank is asked: the start day, a few days before the
 * last success, or as far back as the bank lets anybody ask, whichever is
 * the latest. `missing` are the days between what was fetched before and this
 * day, which nobody asked for, or null where there are none. The day of the
 * last success is one of them, because it was not over by then. Null as a
 * whole where the start day is still to come, and there is nothing to ask for.
 */
export function fetchFrom({
  startDay,
  lastSuccess,
  today,
  maxDays,
}: {
  readonly startDay: IsoDate
  readonly lastSuccess: IsoDate | null
  readonly today: IsoDate
  readonly maxDays: number | null
}): { readonly from: IsoDate; readonly missing: Days | null } | null {
  if (startDay > today) {
    return null
  }

  const from = [
    startDay,
    ...(lastSuccess === null ? [] : [addDays(lastSuccess, -overlapDays)]),
    ...(maxDays === null ? [] : [addDays(today, -maxDays)]),
  ].reduce((latest, day) => (day > latest ? day : latest))

  // What was before the start day is not wanted, also where it was moved on since.
  const since = lastSuccess !== null && lastSuccess > startDay ? lastSuccess : startDay

  return { from, missing: from > since ? { from: since, until: addDays(from, -1) } : null }
}
