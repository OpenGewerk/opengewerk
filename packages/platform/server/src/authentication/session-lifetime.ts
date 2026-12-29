import { type TenantId, unattendedHeader } from '@opengewerk/platform-domain'
import { and, eq, gt, sql } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { authSessions, memberships } from '../schema.js'
import { pastItsEnd } from './last-day.js'

/**
 * How long a session lives.
 *
 * Two lengths, because ADR 0006 describes two places of work. At a desk a
 * screen is left unlocked and a short session is the cheap protection; out
 * on site, on a registered device, a sign in that expires means somebody
 * stands in front of a login form with no network, which is the one moment
 * the whole offline layer exists to avoid.
 *
 * The long one is not unlimited. A device that has not been seen for a month
 * is a device that may have been lost a month ago.
 *
 * Both run from the last time the session was used, not from the sign in:
 * `renewSession` moves them on. A session in daily use does not expire under
 * somebody, and one that lies around does.
 */
export const sessionLifetimes = {
  ordinary: 60 * 60 * 12,
  registeredDevice: 60 * 60 * 24 * 30,
} as const

/**
 * How long after its last renewal a session in use is renewed again. An hour
 * at a desk, a day on a device: often enough that the lifetime counts from
 * the last use near enough, rarely enough that a busy session does not write
 * its row on every request.
 */
const renewalAfter = {
  ordinary: 60 * 60,
  registeredDevice: 60 * 60 * 24,
} as const

/**
 * Whether a request uses the session it comes with. One the page sent by
 * itself, with nobody at it (`unattendedHeader`), does not renew it: a page
 * that is open asks every few seconds what others have changed, and the
 * session of a screen left unlocked would never run out (opengewerk#1460).
 */
export function usesSession(headers: Headers | undefined): boolean {
  return headers?.get(unattendedHeader) !== '1'
}

/** What `renewSession` reads off a session row. */
export interface RenewableSession {
  readonly id: string
  readonly expiresAt: Date | string
  readonly longLived?: boolean | null
  /** The tenant the session works in, where it has chosen one. */
  readonly activeTenantId?: string | null
}

/** Whether the access of this person in this tenant has passed its last day. */
async function pastLastDayIn(database: Database, tenant: string, userId: string): Promise<boolean> {
  const tenantId = tenant as TenantId
  const [ended] = await database.forTenant({ tenantId, userId }, (tx) =>
    tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId), pastItsEnd()))
      .limit(1),
  )

  return ended !== undefined
}

/**
 * Moves the expiry of a session in use to a full lifetime from now, when its
 * last renewal is long enough ago; says whether it did.
 *
 * Ours and not better-auth's (#124). better-auth knows one lifetime and renews
 * every session to it, so a registered device would come back from its first
 * renewal as an ordinary session, and with the short lifetime as its only one
 * the cookie of every device ran out after twelve hours. The cookie now always
 * lives as long as the longest session (`expiresIn` in `authentication.ts`),
 * and the row is what decides: a session whose row has expired is refused and
 * its cookie deleted, however long the cookie would still have lived.
 *
 * An expired session is never renewed. Asking after it is the refusal's job.
 */
export async function renewSession(
  database: Database,
  session: RenewableSession,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const kind = session.longLived ? 'registeredDevice' : 'ordinary'
  const expiresAt = new Date(session.expiresAt).getTime()
  const renewedAt = expiresAt - sessionLifetimes[kind] * 1000

  if (expiresAt <= now.getTime() || now.getTime() - renewedAt < renewalAfter[kind] * 1000) {
    return false
  }

  // A session working in a tenant where the access has passed its last day is
  // refused there on every request, and renewing it would keep alive what
  // the sweep is about to take (opengewerk#1030).
  // A check that fails renews nothing and fails nothing (#1047): the session
  // lives until its present expiry, and the request goes on.
  if (session.activeTenantId) {
    const past = await pastLastDayIn(database, session.activeTenantId, userId).catch(() => true)

    if (past) {
      return false
    }
  }

  // The row decides, at the moment it is written, not the copy the request
  // read nor the time it was read at: a session that ran out while the
  // request was on its way or waited for a connection stays out, and the
  // sweep that has just ended its stretch of work takes it (opengewerk#1029).
  const renewed = await database.forInstance(
    (tx) =>
      tx
        .update(authSessions)
        .set({
          expiresAt: new Date(now.getTime() + sessionLifetimes[kind] * 1000),
          updatedAt: now,
        })
        .where(
          and(eq(authSessions.id, session.id), gt(authSessions.expiresAt, sql`clock_timestamp()`)),
        )
        .returning({ id: authSessions.id }),
    userId,
  )

  return renewed.length > 0
}
