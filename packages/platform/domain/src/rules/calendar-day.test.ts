import { describe, expect, it } from 'vitest'

import { isCalendarDay } from './calendar-day.js'

describe('a day of the calendar', () => {
  it('is one the calendar has, from the year 1000 on', () => {
    for (const day of ['2026-12-22', '2028-02-29', '2026-02-28', '1000-01-01', '9999-12-31']) {
      expect([day, isCalendarDay(day)]).toEqual([day, true])
    }
  })

  it('is none the calendar does not have, no other notation and no other value', () => {
    for (const none of [
      '2026-02-30',
      '2027-02-29',
      '2026-13-01',
      '2026-00-10',
      '2026-04-31',
      '0000-01-01',
      '0026-03-01',
      '0202-10-01',
      '0999-12-31',
      '26-03-01',
      '2026-3-1',
      '01.03.2026',
      '2026-03-01T00:00:00Z',
      ' 2026-03-01',
      '',
      20_260_301,
      null,
      undefined,
      new Date('2026-03-01T00:00:00Z'),
    ]) {
      expect([none, isCalendarDay(none)]).toEqual([none, false])
    }
  })
})
