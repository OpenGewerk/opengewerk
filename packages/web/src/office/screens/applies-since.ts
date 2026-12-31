import type { IsoDate } from '@opengewerk/domain'
import { date } from '@opengewerk/platform-web/format'

/**
 * How long a setting has stood: "seit dem" its first day, or "ab dem" that day
 * where it is still to come. A second change on one day begins the day after,
 * and the business reads until then what the first one set.
 */
export function appliesSince(period: { readonly validFrom: IsoDate }, on: IsoDate): string {
  return `${period.validFrom > on ? 'ab' : 'seit'} dem ${date(period.validFrom)}`
}
