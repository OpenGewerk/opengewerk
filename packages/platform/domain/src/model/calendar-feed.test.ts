import { describe, expect, it } from 'vitest'

import {
  type CalendarDayEntry,
  type CalendarEntry,
  calendarFileOf,
  type CalendarProduct,
} from './calendar-feed.js'

const product: CalendarProduct = { prodId: '-//Beispiel//Termine//DE', uidDomain: 'beispiel' }

const event = {
  uid: '0190f3a2-7c41-7000-8000-000000000001',
  revision: 2,
  createdAt: new Date('2031-11-01T09:00:00Z'),
  changedAt: new Date('2031-11-02T10:30:00Z'),
  title: 'Prüfung der Notbeleuchtung',
  place: 'Schulzentrum, Hauptstraße 1',
  description: null,
  url: null,
}

/** The lines of a file, unfolded, without the zone. */
function linesOf(file: string): string[] {
  return file.replaceAll('\r\n ', '').split('\r\n')
}

describe('a calendar file', () => {
  it('names the application that made it, in PRODID and in the identity of every event', () => {
    const file = linesOf(calendarFileOf('Termine', [{ ...event, onDay: '2031-11-14' }], product))

    expect(file).toContain('PRODID:-//Beispiel//Termine//DE')
    expect(file).toContain(`UID:${event.uid}@beispiel`)
    expect(file).toContain('SEQUENCE:1')
  })

  it('writes a whole day as a date, up to the day after, without a time or a zone', () => {
    const day: CalendarDayEntry = { ...event, onDay: '2031-12-31' }
    const file = linesOf(calendarFileOf('Termine', [day], product))

    expect(file).toContain('DTSTART;VALUE=DATE:20311231')
    expect(file).toContain('DTEND;VALUE=DATE:20320101')
    expect(file.filter((line) => line.startsWith('DTSTART;TZID'))).toEqual([])
  })

  it('writes an appointment with a time in German time, in winter as in summer', () => {
    const winter: CalendarEntry = {
      ...event,
      startsAt: new Date('2031-01-14T06:00:00Z'),
      endsAt: new Date('2031-01-14T07:30:00Z'),
      rrule: null,
      exdates: [],
    }
    const summer: CalendarEntry = {
      ...winter,
      uid: `${event.uid.slice(0, -1)}2`,
      startsAt: new Date('2031-07-14T05:00:00Z'),
      endsAt: new Date('2031-07-14T06:30:00Z'),
    }
    const file = linesOf(calendarFileOf('Termine', [winter, summer], product))

    expect(file.filter((line) => line.startsWith('DTSTART;'))).toEqual([
      'DTSTART;TZID=Europe/Berlin:20310114T070000',
      'DTSTART;TZID=Europe/Berlin:20310714T070000',
    ])
  })

  it('takes the day in Germany, also shortly after midnight there', () => {
    const late: CalendarEntry = {
      ...event,
      startsAt: new Date('2031-07-13T22:30:00Z'),
      endsAt: new Date('2031-07-13T23:00:00Z'),
      rrule: null,
      exdates: [],
    }

    expect(linesOf(calendarFileOf('Termine', [late], product))).toContain(
      'DTSTART;TZID=Europe/Berlin:20310714T003000',
    )
  })

  it('opens no line of its own from a rule with a line break', () => {
    const series: CalendarEntry = {
      ...event,
      startsAt: new Date('2031-01-14T06:00:00Z'),
      endsAt: new Date('2031-01-14T07:30:00Z'),
      rrule: 'FREQ=WEEKLY\r\nATTENDEE:mailto:x@example.org',
      exdates: [],
    }
    const file = linesOf(calendarFileOf('Termine', [series], product))

    expect(file).toContain('RRULE:FREQ=WEEKLYATTENDEE:mailto:x@example.org')
    expect(file.filter((line) => line.startsWith('ATTENDEE'))).toEqual([])
  })

  it('is a calendar without events for an empty list, which empties a subscribed one', () => {
    const file = linesOf(calendarFileOf('Termine', [], product))

    expect(file.filter((line) => line === 'BEGIN:VEVENT')).toEqual([])
    expect(file).toContain('END:VCALENDAR')
  })
})
