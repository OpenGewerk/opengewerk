import {
  type CalendarEntry,
  calendarEventLines,
  calendarFileOf,
  type CalendarProduct,
  calendarZoneLines,
  folded,
} from '@opengewerk/platform-domain'

import { nextOccurrence } from './appointment.js'

/**
 * The own appointments in the own calendar (#291, Feature-Gliederung 4.3): a
 * calendar in the format iCalendar after RFC 5545, which every common calendar
 * subscribes to, Google, Apple, Outlook, Thunderbird, Nextcloud, and on
 * Android ICSx⁵.
 *
 * Read only. The planning board stays the source, and the calendar fetches the
 * whole file again on its own schedule; what changed reaches a person at once
 * by push (#290). How the file is written, series and German time included,
 * is the building block of the foundation (`calendarFileOf`); what stays here
 * is which appointments go in and the invitation a confirmation mail carries.
 * A CalDAV server, read only, would send the same events (#810).
 */

/** The board as the maker of its calendars: the identity of an event stays `…@opengewerk`. */
const planningBoard: CalendarProduct = {
  prodId: '-//OpenGewerk//Plantafel//DE',
  uidDomain: 'opengewerk',
}

/** How far back the calendar holds appointments; everything later is in it. */
export const calendarFeedDaysBack = 90

/**
 * Whether an appointment still belongs in the calendar at a moment: one that
 * ended within the last days the calendar holds, and every one after.
 */
export function inCalendarFeed(
  appointment: Pick<CalendarEntry, 'startsAt' | 'endsAt' | 'rrule' | 'exdates'>,
  now: Date,
): boolean {
  const from = new Date(now.getTime() - calendarFeedDaysBack * 86_400_000)

  if (appointment.rrule === null) {
    return appointment.endsAt.getTime() > from.getTime()
  }

  return nextOccurrence(appointment, from) !== null
}

/**
 * The calendar of one person: its name, and the appointments in it.
 *
 * Lines end in CR LF and are folded after 75 octets, as RFC 5545 asks; an
 * empty list is a calendar without appointments, which a subscribed calendar
 * takes as "there are none" and empties itself.
 */
export function calendarOf(name: string, entries: readonly CalendarEntry[]): string {
  return calendarFileOf(name, entries, planningBoard)
}

/** Who sends a calendar file and who gets it, as a mail address with a name. */
export interface CalendarParty {
  readonly name: string
  readonly address: string
}

/**
 * The calendar file a confirmation mail carries for one appointment (#315):
 * the event of the feed with the method a calendar acts on, the business as
 * organizer and the customer as the one invited. A cancellation keeps the
 * identity and takes the next sequence, so the calendar takes the entry out
 * instead of adding one.
 */
export function invitationOf(
  entry: CalendarEntry,
  parties: { readonly organizer: CalendarParty; readonly attendee: CalendarParty },
  cancelled: boolean,
): string {
  const event = calendarEventLines(entry, planningBoard)
  const party = (role: string, who: CalendarParty) =>
    `${role};CN="${who.name.replace(/["\r\n\\]/g, '')}":mailto:${who.address.replace(/[\s"\\]/g, '')}`

  event.splice(
    event.length - 1,
    0,
    party('ORGANIZER', parties.organizer),
    party('ATTENDEE;ROLE=REQ-PARTICIPANT', parties.attendee),
    ...(cancelled ? ['STATUS:CANCELLED'] : []),
  )

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OpenGewerk//Termin//DE',
    'CALSCALE:GREGORIAN',
    `METHOD:${cancelled ? 'CANCEL' : 'REQUEST'}`,
    ...calendarZoneLines,
    ...event,
    'END:VCALENDAR',
  ]

  return lines.map(folded).join('\r\n') + '\r\n'
}
