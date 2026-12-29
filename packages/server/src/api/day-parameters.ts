import { BadRequestException } from '@nestjs/common'
import { type IsoDate, isCalendarDay } from '@opengewerk/domain'

/**
 * The day a parameter of an address names, or null where it names none. One given
 * twice arrives as an array, which slices and compares as well as a text does.
 *
 * That it is a text is asked here and not left to `isCalendarDay` alone, which asks
 * it too: the code scanning of the repository does not look into another package,
 * and would report each use of the day as an array taken for a text (#1412).
 */
export function dayIn(parameter: unknown): IsoDate | null {
  return typeof parameter === 'string' && isCalendarDay(parameter) ? parameter : null
}

/** The days a screen asks about, from one to another, or the answer that they are none. */
export function stretchIn(
  first: unknown,
  last: unknown,
): { readonly from: IsoDate; readonly to: IsoDate } {
  const from = dayIn(first)
  const to = dayIn(last)

  if (from === null || to === null || to < from) {
    throw new BadRequestException(
      'Von und bis sind Tage, geschrieben 2026-10-03, bis nicht vor von.',
    )
  }

  return { from, to }
}
