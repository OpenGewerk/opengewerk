import type { TenantId } from '@opengewerk/platform-domain'
import { and, eq, isNull, sql } from 'drizzle-orm'

import { hashToken, mintToken } from '../authentication/invitation.js'
import type { Database, TenantTransaction } from '../database/database.js'
import type { CalendarFeedsTable } from '../database/schema/calendar-feeds.js'

/**
 * The own calendar of a person as a building block (opengewerk#291): the
 * address a calendar subscribes to, made, shown once, ended, and found again
 * from the token a calendar asks with.
 *
 * A person makes the address of their calendar themselves and sees it once:
 * what stays behind is the hash of its token, as for the link of an
 * invitation. A new address ends the one before it at once, which is how a
 * lost one is locked.
 *
 * The calendar asks without a session. `findCalendar` names the tenant and the
 * person behind a token; what goes into the calendar, and whether the person
 * still works there, the application decides, and so does the route. An
 * address that was ended answers best with a calendar without events, so that
 * the calendar subscribed to it empties itself on its next fetch.
 *
 * The table comes from the application (`calendarFeedsSchema`), and so does
 * the function `calendar_feed_for(hash text)` in its migration, which runs as
 * the owner and returns `feed`, `business`, `company`, `person` and `ended`.
 */

/** Where the calendar of a person stands: since when it has an address, or none. */
export interface OwnCalendar {
  readonly since: Date | null
}

/** A new address, shown this once. */
export interface MadeCalendar {
  readonly address: string
  readonly since: Date
}

/** Whose calendar a token opens. */
export interface FoundCalendar {
  readonly tenantId: TenantId
  /** The name of the tenant, for the name of the calendar. */
  readonly tenantName: string
  readonly userId: string
  /** Whether the address was ended; its calendar then holds no events. */
  readonly ended: boolean
}

/** The address of a calendar, under the address of the instance. */
export function calendarAddress(origin: string, token: string): string {
  // The slashes at the end go one by one, without a pattern that backtracks.
  let end = origin.length

  while (end > 0 && origin[end - 1] === '/') {
    end -= 1
  }

  return `${origin.slice(0, end)}/calendar/${token}.ics`
}

export async function ownCalendar(
  tx: TenantTransaction,
  feeds: CalendarFeedsTable,
  userId: string,
): Promise<OwnCalendar> {
  const [open] = await tx
    .select({ since: feeds.createdAt })
    .from(feeds)
    .where(and(eq(feeds.userId, userId), isNull(feeds.endedAt)))

  return { since: open?.since ?? null }
}

/** Ends the open address of a person, if there is one; true where there was. */
export async function endCalendar(
  tx: TenantTransaction,
  feeds: CalendarFeedsTable,
  userId: string,
  now: Date,
): Promise<boolean> {
  const ended = await tx
    .update(feeds)
    .set({ endedAt: now, updatedAt: now })
    .where(and(eq(feeds.userId, userId), isNull(feeds.endedAt)))
    .returning({ id: feeds.id })

  return ended.length > 0
}

/** A new address for a person, which ends the one before it in the same step. */
export async function makeCalendar(
  tx: TenantTransaction,
  feeds: CalendarFeedsTable,
  person: { readonly tenantId: TenantId; readonly userId: string },
  origin: string,
  now: Date,
): Promise<MadeCalendar> {
  await endCalendar(tx, feeds, person.userId, now)

  const { token, hash } = mintToken()

  await tx.insert(feeds).values({
    tenantId: person.tenantId,
    userId: person.userId,
    tokenHash: hash,
    createdAt: now,
    updatedAt: now,
  })

  return { address: calendarAddress(origin, token), since: now }
}

/** The row `calendar_feed_for` hands back. */
interface FeedRow {
  readonly feed: string
  readonly business: TenantId
  readonly company: string
  readonly person: string
  readonly ended: string | Date | null
}

/**
 * Whose calendar a token opens, or null where no address has it: found
 * outside any tenant, by the hash of the token alone.
 */
export async function findCalendar(
  database: Database,
  token: string,
): Promise<FoundCalendar | null> {
  const hash = hashToken(token)
  const found = await database.forInstance((tx) =>
    tx.execute(sql`select * from calendar_feed_for(${hash})`),
  )
  const row = found.rows[0] as FeedRow | undefined

  if (!row) {
    return null
  }

  return {
    tenantId: row.business,
    tenantName: row.company,
    userId: row.person,
    ended: row.ended !== null,
  }
}
