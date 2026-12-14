import {
  type CalendarEntry,
  calendarOf,
  inCalendarFeed,
  type IsoDate,
  type TenantId,
} from '@opengewerk/domain'
import {
  type Database,
  endCalendar as endFeed,
  findCalendar,
  type MadeCalendar,
  makeCalendar as makeFeed,
  type OwnCalendar,
  ownCalendar as ownFeed,
  stillWorks,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { memberships } from '@opengewerk/platform-server/schema'
import { and, eq, isNull } from 'drizzle-orm'

import { appointmentPeople, appointments } from '../database/schema/appointments.js'
import { calendarFeeds } from '../database/schema/calendar-feeds.js'
import { customers } from '../database/schema/customers.js'
import { jobs } from '../database/schema/jobs.js'
import { sites } from '../database/schema/sites.js'

/**
 * The own appointments in the own calendar (#291, Feature-Gliederung 4.3).
 *
 * A person makes the address of their calendar themselves, in the office under
 * "Konto" or on site under "Meine Termine", and sees it once: what stays
 * behind is the hash of its token, as for the link of an invitation. A new
 * address ends the one before it at once, which is how a lost one is locked.
 *
 * The calendar asks without a session. An address that was never made is not
 * there; one that was ended, and the one of somebody who no longer works in
 * the business, answers with a calendar without appointments, so that the
 * calendar subscribed to it empties itself on its next fetch instead of
 * keeping customers and addresses for good.
 */

export type { MadeCalendar, OwnCalendar } from '@opengewerk/platform-server'

export function ownCalendar(tx: TenantTransaction, userId: string): Promise<OwnCalendar> {
  return ownFeed(tx, calendarFeeds, userId)
}

/** Ends the open address of a person, if there is one; true where there was. */
export function endCalendar(tx: TenantTransaction, userId: string, now: Date): Promise<boolean> {
  return endFeed(tx, calendarFeeds, userId, now)
}

/** A new address for a person, which ends the one before it in the same step. */
export function makeCalendar(
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
  origin: string,
  now: Date,
): Promise<MadeCalendar> {
  return makeFeed(tx, calendarFeeds, { tenantId, userId }, origin, now)
}

/**
 * The calendar behind a token as iCalendar, or null where no address has it.
 *
 * Found outside any business through `calendar_feed_for`, then read inside the
 * one it names: the appointments the person goes to, not the ones they were
 * taken off, from 90 days back on.
 */
export async function calendarFor(
  database: Database,
  token: string,
  origin: string,
  now: Date,
): Promise<string | null> {
  const found = await findCalendar(database, token)

  if (!found) {
    return null
  }

  const name = `Termine bei ${found.tenantName}`

  if (found.ended) {
    return calendarOf(name, [])
  }

  const entries = await database.forTenant({ tenantId: found.tenantId, reason: 'calendar' }, (tx) =>
    entriesOf(tx, found.userId, origin, now),
  )

  return calendarOf(name, entries)
}

async function entriesOf(
  tx: TenantTransaction,
  userId: string,
  origin: string,
  now: Date,
): Promise<CalendarEntry[]> {
  const [member] = await tx
    .select({ blockedAt: memberships.blockedAt, lastDay: memberships.lastDay })
    .from(memberships)
    .where(eq(memberships.userId, userId))

  if (!member || !stillWorks(member, now)) {
    return []
  }

  const rows = await tx
    .select({
      id: appointments.id,
      revision: appointments.revision,
      createdAt: appointments.createdAt,
      changedAt: appointments.updatedAt,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      rrule: appointments.rrule,
      exdates: appointments.exdates,
      note: appointments.note,
      jobId: jobs.id,
      number: jobs.number,
      designation: jobs.designation,
      customer: customers.name,
      siteStreet: sites.street,
      siteHouseNumber: sites.houseNumber,
      sitePostalCode: sites.postalCode,
      siteCity: sites.city,
      customerStreet: customers.street,
      customerHouseNumber: customers.houseNumber,
      customerPostalCode: customers.postalCode,
      customerCity: customers.city,
    })
    .from(appointmentPeople)
    .innerJoin(appointments, eq(appointments.id, appointmentPeople.appointmentId))
    .innerJoin(jobs, eq(jobs.id, appointments.jobId))
    .innerJoin(customers, eq(customers.id, jobs.customerId))
    .leftJoin(sites, eq(sites.id, jobs.siteId))
    .where(
      and(
        eq(appointmentPeople.userId, userId),
        isNull(appointmentPeople.deletedAt),
        isNull(appointments.deletedAt),
      ),
    )
    .orderBy(appointments.startsAt)

  const site = origin.replace(/\/+$/, '')

  return rows
    .map((row): CalendarEntry => ({
      uid: row.id,
      revision: row.revision,
      createdAt: row.createdAt,
      changedAt: row.changedAt,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      rrule: row.rrule,
      exdates: daysOf(row.exdates),
      title: `${row.designation}, ${row.customer}`,
      // The place is the site of the job; a job without one is at the customer's.
      place:
        row.siteStreet !== null || row.siteCity !== null
          ? addressOf(row.siteStreet, row.siteHouseNumber, row.sitePostalCode, row.siteCity)
          : addressOf(
              row.customerStreet,
              row.customerHouseNumber,
              row.customerPostalCode,
              row.customerCity,
            ),
      description: [row.number === null ? null : `Auftrag ${row.number}`, row.customer, row.note]
        .filter((line) => line !== null)
        .join('\n'),
      url: site === '' ? null : `${site}/m/auftraege/${row.jobId}`,
    }))
    .filter((entry) => inCalendarFeed(entry, now))
}

function daysOf(value: readonly string[] | null): readonly IsoDate[] {
  return (value ?? []) as readonly IsoDate[]
}

/** "Am Wingertsberg 8, 69214 Eppelheim", from what there is of it, or null. */
function addressOf(
  street: string | null,
  houseNumber: string | null,
  postalCode: string | null,
  city: string | null,
): string | null {
  const line = [street, houseNumber].filter(Boolean).join(' ')
  const place = [postalCode, city].filter(Boolean).join(' ')
  const whole = [line, place].filter((part) => part !== '').join(', ')

  return whole === '' ? null : whole
}
