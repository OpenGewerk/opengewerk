import { describe, expect, it } from 'vitest'

import type { IsoDate } from '@opengewerk/domain'

import { endOfBerlinDay, endOfDay } from './push.js'

/**
 * The end of the day in Berlin a push message holds until, by the calendar:
 * on the days the clocks change, the day has 25 or 23 hours, and it still
 * ends at midnight.
 */
describe('the end of a day in Berlin', () => {
  it('is midnight on an ordinary day', () => {
    expect(endOfDay(new Date('2027-06-15T10:00:00Z')).toISOString()).toBe(
      '2027-06-15T22:00:00.000Z',
    )
  })

  it('is midnight on the day the clocks go back, an hour later than 24 hours on', () => {
    // 01:30 summer time on 31 October 2027.
    expect(endOfDay(new Date('2027-10-30T23:30:00Z')).toISOString()).toBe(
      '2027-10-31T23:00:00.000Z',
    )
  })

  it('is midnight of a day named by its date, in summer and in winter (CodeRabbit on #1302)', () => {
    expect(endOfBerlinDay('2026-07-15' as IsoDate).toISOString()).toBe('2026-07-15T22:00:00.000Z')
    expect(endOfBerlinDay('2026-12-15' as IsoDate).toISOString()).toBe('2026-12-15T23:00:00.000Z')
    expect(endOfBerlinDay('2027-10-31' as IsoDate).toISOString()).toBe('2027-10-31T23:00:00.000Z')
  })

  it('is midnight on the day the clocks go forward', () => {
    // 01:30 winter time on 28 March 2027.
    expect(endOfDay(new Date('2027-03-28T00:30:00Z')).toISOString()).toBe(
      '2027-03-28T22:00:00.000Z',
    )
  })
})
