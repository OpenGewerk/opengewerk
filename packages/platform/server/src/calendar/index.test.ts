import { describe, expect, it } from 'vitest'

import { calendarAddress } from './index.js'

describe('the address of a calendar', () => {
  it('stands under the address of the instance, with or without slashes at its end', () => {
    expect(calendarAddress('https://beispiel.example', 'abc')).toBe(
      'https://beispiel.example/calendar/abc.ics',
    )
    expect(calendarAddress('https://beispiel.example///', 'abc')).toBe(
      'https://beispiel.example/calendar/abc.ics',
    )
    expect(calendarAddress('', 'abc')).toBe('/calendar/abc.ics')
  })
})
