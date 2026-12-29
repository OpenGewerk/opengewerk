import {
  type Id,
  type SignInMethod,
  signInMethods,
  type TenantId,
} from '@opengewerk/platform-domain'
import { and, asc, eq, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { everyTenant } from '../database/every-tenant.js'
import { holdTenantWrites } from '../database/write-order.js'
import { authSessions, memberships, tenantSessions } from '../schema.js'
import {
  closeAsNoted,
  finishClosings,
  goneSession,
  type NotedClosing,
  type NotedSession,
  noteClosingOf,
  notLeftToANote,
  sessionsNotedIn,
} from './closings.js'
import { eachInTurn } from './each-in-turn.js'
import { recordGonePasskeys } from './gone-passkeys.js'
import { holdAccount } from './hold-account.js'
import { takeNotesAway } from './notes.js'
import { finishRemovals } from './passkeys.js'
import { beforeItsEnd, pastItsEnd } from './last-day.js'
import { finishOpenings, sessionsToOpen } from './openings.js'
import { finishTelling } from './told-tenants.js'
import { type RepeatingJob, startRepeating } from '../start/repeat.js'

/**
 * A session that is gone, with what its stretch of work in a tenant needs:
 * when it ran out, where that is known and is why it went.
 */
export interface EndedSession {
  readonly id: string
  readonly userId: string
  readonly tenantId: string | null
  readonly expiresAt?: Date
}

/**
 * Closes the stretches of work the sessions had open in a tenant, as signing
 * out closes them: the row is the tenant's record that somebody worked in it,
 * and an open one would say they still do. A stretch ends when its session
 * ran out, or now where it went before that. One transaction per tenant, so
 * that each change lands in that tenant's log, under the reason the caller
 * names, or else whether the sessions ran out or were ended, and in the name
 * of the person whose action ended them, where one did. Says how many it
 * closed; one closed before is not counted again.
 *
 * Where the access of the person in the tenant ended before the stretch would
 * (opengewerk#1030), it ends with the access and for that reason, on every
 * way a session goes, not only in the pass: signing out after midnight, a
 * device cut off by its person or by the office, a switch to another tenant,
 * a new password or better-auth taking a session out whose cookie came back.
 * Whichever came first is when the work ended. A block and the removal of the
 * data of an access close the stretches themselves, and ask
 * `endPastLastDayOf` first.
 */
export async function endStretchesOf(
  database: Database,
  sessions: readonly EndedSession[],
  how: {
    readonly now?: Date
    readonly reason?: string
    readonly actor?: string
    /**
     * Only stretches begun before this moment (#1047): a switch leaves alone
     * what began after it. As PostgreSQL wrote it, to the microsecond: a
     * `Date` would cut it to the millisecond and pass over a stretch begun
     * within that millisecond before the switch.
     */
    readonly startedBefore?: string
    /** Only this one of the stretches a session has in the tenant. */
    readonly stretch?: Id<'tenant-session'>
  } = {},
): Promise<number> {
  let closed = 0
  const now = how.now ?? new Date()
  const { reason, actor, startedBefore, stretch } = how
  const these = [
    ...(startedBefore === undefined
      ? []
      : [sql`${tenantSessions.startedAt} < ${startedBefore}::timestamptz`]),
    ...(stretch === undefined ? [] : [eq(tenantSessions.id, stretch)]),
  ]
  const byTenant = new Map<TenantId, EndedSession[]>()

  for (const session of sessions) {
    if (session.tenantId !== null) {
      const tenantId = session.tenantId as TenantId
      const group = byTenant.get(tenantId)

      if (group === undefined) {
        byTenant.set(tenantId, [session])
      } else {
        group.push(session)
      }
    }
  }

  const endOf = (session: EndedSession) =>
    session.expiresAt !== undefined && session.expiresAt < now ? session.expiresAt : now

  const endIn = async (tenantId: TenantId, all: readonly EndedSession[]): Promise<void> => {
    // Whose access here ended, and when: midnight after the last day, in
    // Germany, as the day itself is counted (`last-day.ts`).
    const users = [...new Set(all.map((session) => session.userId))]
    const accessEnded = await database.forTenant({ tenantId }, (tx) =>
      tx
        .select({
          userId: memberships.userId,
          endedAt: sql<
            Date | string
          >`((${memberships.lastDay} + 1)::timestamp at time zone 'Europe/Berlin')`,
        })
        .from(memberships)
        .where(
          and(eq(memberships.tenantId, tenantId), inArray(memberships.userId, users), pastItsEnd()),
        ),
    )
    const accessEnd = new Map(accessEnded.map((row) => [row.userId, new Date(row.endedAt)]))
    const withTheAccess: EndedSession[] = []
    const ended: EndedSession[] = []

    for (const session of all) {
      const over = accessEnd.get(session.userId)

      if (over !== undefined && over < endOf(session)) {
        withTheAccess.push(session)
      } else {
        ended.push(session)
      }
    }

    if (withTheAccess.length > 0) {
      closed += await database.forTenant({ tenantId, reason: 'membership.end' }, async (tx) => {
        let done = 0

        await holdTenantWrites(tx)

        for (const session of withTheAccess) {
          const over = accessEnd.get(session.userId) ?? now
          const rows = await tx
            .update(tenantSessions)
            .set({
              endedAt: sql`greatest(${tenantSessions.startedAt}, ${over.toISOString()}::timestamptz)`,
            })
            .where(
              and(
                eq(tenantSessions.tenantId, tenantId),
                eq(tenantSessions.sessionId, session.id),
                eq(tenantSessions.userId, session.userId),
                isNull(tenantSessions.endedAt),
                ...these,
              ),
            )
            .returning({ id: tenantSessions.id })

          done += rows.length
        }

        return done
      })
    }

    if (ended.length === 0) {
      return
    }

    const expired = ended.every(
      (session) => session.expiresAt !== undefined && session.expiresAt <= now,
    )

    await database.forTenant(
      {
        tenantId,
        reason: reason ?? (expired ? 'session.expire' : 'session.end'),
        ...(actor === undefined ? {} : { userId: actor }),
      },
      async (tx) => {
        await holdTenantWrites(tx)

        for (const session of ended) {
          const end = endOf(session)

          // Never before the stretch began: one a session opened a moment
          // after the time this close was worked out ends where it began.
          const done = await tx
            .update(tenantSessions)
            .set({
              endedAt: sql`greatest(${tenantSessions.startedAt}, ${end.toISOString()}::timestamptz)`,
            })
            .where(
              and(
                eq(tenantSessions.tenantId, tenantId),
                eq(tenantSessions.sessionId, session.id),
                eq(tenantSessions.userId, session.userId),
                isNull(tenantSessions.endedAt),
                ...these,
              ),
            )
            .returning({ id: tenantSessions.id })

          closed += done.length
        }
      },
    )
  }

  // One whose log refuses keeps the work in no other open.
  await eachInTurn(
    [...byTenant].map(
      ([tenantId, all]) =>
        () =>
          endIn(tenantId, all),
    ),
  )

  return closed
}

/** The first moment the database took one of the sessions out, or now for none. */
export function firstOf(removed: readonly { readonly at: Date | string }[]): Date {
  return (
    removed.reduce<Date | null>((first, row) => {
      const at = new Date(row.at)

      return first === null || at < first ? at : first
    }, null) ?? new Date()
  )
}

/** What a session is written with that opens its stretch of work by itself. */
export interface CarriedSession {
  readonly id: string
  readonly userId: string
  readonly activeTenantId?: string | null | undefined
  readonly deviceId?: string | null | undefined
  readonly signInMethod?: string | null | undefined
}

/**
 * A session better-auth writes in the place of another, when the app is set
 * up or the second factor changes, takes over the tenant the old one had
 * chosen, while the old one and its stretch of work end (opengewerk#1029). It
 * works on in that tenant, so it opens a stretch of its own there, as choosing
 * the tenant does: without one the tenant's log would say the work ended when
 * the app was set up, and the sign out later would find nothing to close. Only
 * such a session is born with a tenant; every other one chooses it after.
 *
 * Only where the person still works there, as choosing the tenant asks: not
 * blocked and not past the last day. And only for a session that still lives:
 * a revocation that takes it out while the stretch is being opened found
 * nothing to close, so the stretch is looked at again once it is written and
 * closed here when its session is gone, as what took it out noted it
 * (`closeAsNoted`). No lock on the session row, which the
 * tenant's half of the transaction could not reach, and which a block, holding
 * the membership first, would wait on in the other order.
 *
 * The answer does not wait for this longer than a person may (opengewerk#1424),
 * so the session may have moved on by the time the log is free: a stretch
 * written after it left for another tenant closes here too, and one of a
 * session that has chosen this tenant itself meanwhile is left out, since that
 * choice opened its own. Where even the log came free too late, the hourly pass
 * is what gets here (`finishOpenings`): the stretch then begins at `at`, when
 * the session did, and ends when what ended it says it did.
 */
export async function carryStretch(
  database: Database,
  session: CarriedSession,
  appSetUp: boolean,
  at: Date,
): Promise<void> {
  const { activeTenantId, deviceId, signInMethod } = session

  if (!activeTenantId) {
    return
  }

  const tenantId = activeTenantId as TenantId
  const reason = appSetUp ? 'second-factor.app' : 'session.start'

  const opened = await database.forTenant(
    { tenantId, userId: session.userId, reason, deviceId: deviceId ?? undefined },
    async (tx) => {
      // Before the membership and the stretch, as everybody who closes one
      // takes it (opengewerk#1400): what the choices before this one opened is
      // seen, and those after it see this one.
      await holdTenantWrites(tx)

      const [begun] = await tx
        .select({ id: tenantSessions.id })
        .from(tenantSessions)
        .where(and(eq(tenantSessions.tenantId, tenantId), eq(tenantSessions.sessionId, session.id)))
        .orderBy(asc(tenantSessions.startedAt))
        .limit(1)

      // From a choice of the session itself, or from a try before this one that
      // went no further: the look at the session below is right for both.
      if (begun) {
        return begun
      }

      // Read under the log of the tenant, which a block takes as well: one that
      // came first is seen here, and one that comes after finds this stretch and
      // closes it. No lock on the membership: a block holds it before the log,
      // and the two would wait for each other.
      const [member] = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, tenantId),
            eq(memberships.userId, session.userId),
            isNull(memberships.blockedAt),
            beforeItsEnd(),
          ),
        )

      if (!member) {
        return null
      }

      const [written] = await tx
        .insert(tenantSessions)
        .values({
          tenantId,
          userId: session.userId,
          sessionId: session.id,
          deviceId: deviceId ?? null,
          signInMethod: signInMethods.includes(signInMethod as SignInMethod)
            ? (signInMethod as SignInMethod)
            : 'password',
          startedAt: at,
        })
        .returning({ id: tenantSessions.id })

      return written ?? null
    },
  )

  if (!opened) {
    return
  }

  const [alive] = await database.forInstance((tx) =>
    tx
      .select({ tenantId: authSessions.activeTenantId })
      .from(authSessions)
      .where(eq(authSessions.id, session.id)),
  )

  if (alive?.tenantId === tenantId) {
    return
  }

  if (await closeAsNoted(database, session.id, tenantId)) {
    return
  }

  await endStretchesOf(database, [{ id: session.id, userId: session.userId, tenantId }], {
    // Without a note: the person moved the session on; who ended one that is
    // gone is not known.
    ...(alive ? { reason: 'session.switch', actor: session.userId } : { reason: 'session.revoke' }),
    // Not one the session opened itself since, back in this tenant.
    stretch: opened.id,
  })
}

/** Sessions a round took out, and the notes of what is to be closed for them. */
interface Taken {
  readonly sessions: EndedSession[]
  readonly notes: NotedClosing[]
}

/** Closes the stretches of sessions that ran out, when each did, and takes their notes away. */
async function closeTaken(
  database: Database,
  { sessions, notes }: Taken,
  now: Date,
): Promise<void> {
  // All of them together, a tenant whose log is busy is waited for once.
  await endStretchesOf(database, sessions, { now })

  // One whose session is still to open its stretch stays for that, as in
  // `closings.ts`: the log was busy or refused for as long as the session ran.
  const toOpen = await sessionsToOpen(
    database,
    notes.flatMap(({ closing }) => closing.sessions.map(({ id }) => id)),
  )
  const done = notes.filter(({ closing }) => !closing.sessions.some(({ id }) => toOpen.has(id)))

  // A round's together, not a transaction for every account.
  for (let from = 0; from < done.length; from += sweepBatch) {
    await takeNotesAway(
      database,
      done.slice(from, from + sweepBatch).map(({ key }) => key),
    )
  }
}

/** How many rows one round of a pass takes, so that no statement grows with the backlog. */
const sweepBatch = 1000

/**
 * Takes out every session that ran out (opengewerk#1029) and every one whose
 * access ended (opengewerk#1030), and says how many went.
 *
 * A session ends when its time is up (`session-lifetime.ts`). Its row stayed
 * after that: better-auth deletes it only when the same cookie comes back, and
 * a browser that is never opened again, or a device left for longer than the
 * cookie lives, never sends it. The row kept the network address, the browser
 * and the device until a new password, a lock or the account took it, while
 * the deletion concept promises that it goes once the session has ended.
 *
 * In rounds of a bounded size, the oldest first, until a round comes back
 * short: a backlog of any size goes in one pass, and no statement carries more
 * keys than PostgreSQL takes. In each round the rows go first and the
 * stretches of work of exactly the rows that went are closed after, as
 * everywhere a session ends: a renewal that is being committed while the pass
 * runs keeps its row, and with it its stretch. When each ran out is noted in
 * the transaction its row goes with (opengewerk#1403): where the close fails
 * after the delete, also at the second try at the end, or the server stops in
 * between, the next pass closes it at that time (`finishClosings`). Neither that
 * nor an account that cannot be taken ends the rounds: it throws the first
 * failure once everybody else had their turn. The run acts for no person, like
 * the other jobs in the background.
 */
export async function sweepExpiredSessions(
  database: Database,
  now: Date = new Date(),
  batch: number = sweepBatch,
): Promise<number> {
  let gone = 0
  const failures: unknown[] = []
  // The rows that went and whose stretches could not be closed, with the notes
  // that say so.
  const pending: Taken = { sessions: [], notes: [] }
  // Whose sessions could not be taken, for the rounds after to leave out.
  const stuck: string[] = []

  // The accesses past their last day first: a session still alive when its
  // access ended ends with the access, at the end of that day, and not when
  // it ran out later (opengewerk#1030). The sessions of a tenant where that
  // failed wait for the next pass, the rounds would take them for run out at
  // the wrong time and for the wrong reason; those of the other tenants go on.
  // Without even the list of tenants all of them wait. The orphans run in any
  // case, and the first failure is the one reported.
  let held: readonly TenantId[] = []
  let unsettled = false

  try {
    const lastDays = await endPastLastDays(database, batch)

    held = lastDays.held
    gone += lastDays.removed
    failures.push(...lastDays.failures)
  } catch (error) {
    unsettled = true
    failures.push(error)
  }

  const settled =
    held.length === 0
      ? undefined
      : or(isNull(authSessions.activeTenantId), notInArray(authSessions.activeTenantId, [...held]))

  // The orphans are closed also after a round failed, so that the stretches
  // of rows that went before the failure do not wait for the next pass.
  try {
    for (; !unsettled;) {
      const expired = await database.forInstance((tx) =>
        tx
          .select({
            id: authSessions.id,
            userId: authSessions.userId,
            tenantId: authSessions.activeTenantId,
            expiresAt: authSessions.expiresAt,
          })
          .from(authSessions)
          .where(
            and(
              lte(authSessions.expiresAt, now),
              settled,
              stuck.length === 0 ? undefined : notInArray(authSessions.userId, stuck),
            ),
          )
          .orderBy(asc(authSessions.expiresAt), asc(authSessions.id))
          .limit(batch),
      )

      if (expired.length === 0) {
        break
      }

      // One account after the other: a session that is held at this moment
      // keeps nobody else's new password waiting (CodeRabbit on #1396). Their
      // stretches close once all of them had their turn: neither an account
      // that cannot be taken nor a tenant whose log refuses keeps the session
      // of somebody else (the review).
      const taken: Taken = { sessions: [], notes: [] }
      const take = async (userId: string, sessions: typeof expired) => {
        const { rows, note } = await database.forInstance(async (tx) => {
          await holdAccount(tx, userId)

          const rows = await tx
            .delete(authSessions)
            .where(
              and(
                inArray(
                  authSessions.id,
                  sessions.map((session) => session.id),
                ),
                lte(authSessions.expiresAt, now),
                settled,
              ),
            )
            .returning(goneSession)

          return { rows, note: await noteClosingOf(tx, rows, now, { reason: 'session.expire' }) }
        })

        taken.sessions.push(...rows)

        if (note !== null) {
          taken.notes.push(note)
        }
      }

      for (const [userId, sessions] of byAccount(expired)) {
        try {
          await take(userId, sessions)
        } catch (error) {
          stuck.push(userId)
          failures.push(error)
        }
      }

      gone += taken.sessions.length

      try {
        await closeTaken(database, taken, now)
      } catch (error) {
        pending.sessions.push(...taken.sessions)
        pending.notes.push(...taken.notes)
        failures.push(error)
      }

      // A short round was the last. A full one goes on even when it took
      // nothing: a row it left was renewed meanwhile, or is of an account left
      // out from here on, and has left the selection, which counts against the
      // same moment, so the next round reads others and the rounds end.
      if (expired.length < batch) {
        break
      }
    }
  } catch (error) {
    failures.push(error)
  }

  // The stretches that could not be closed after their rows went, once more.
  // What is left after that the notes keep for the next pass, and the orphans
  // below leave it alone (`notLeftToANote`).
  if (pending.sessions.length > 0) {
    try {
      await closeTaken(database, pending, now)
    } catch {
      // The failure of the round is the one reported.
    }
  }

  try {
    await endOrphanedStretches(database, batch)
  } catch (error) {
    failures.push(error)
  }

  if (failures.length > 0) {
    throw failures[0]
  }

  return gone
}

/**
 * Ends what a person still has open in a tenant once the last day of their
 * access there has passed (opengewerk#1030). From the next day on every
 * request into the tenant is refused; the sessions working there stayed
 * anyway, and so did the stretch of work, so that the tenant's log said the
 * person was still at work. Now the sessions working in that tenant go, as a
 * block takes them, and the open stretches there close at the end of the last
 * day, which is when the access ended, under a reason of their own. Sessions
 * of the same person in another tenant stay.
 *
 * A session that ran out before the access ended ends when it ran out, under
 * the reason of the expiry: whichever came first, the end of the access or of
 * the session, is when the work ended.
 *
 * Looked at are the people with a session working in the tenant and the ones
 * with a stretch still open there, also one left open by an earlier release
 * or one whose session is gone; both lists are bounded by what is open, not
 * by how many accesses ever ended. Each round holds the memberships it found
 * past their end while it closes (`FOR SHARE`): a last day moved on meanwhile
 * waits for the round, instead of losing its sessions to a round that read it
 * a moment before (`endPastLastDaysOfRound`).
 *
 * Here the stretches close first and the sessions go after, the other way
 * round from everywhere else a session ends. There the order keeps a session
 * that may still work from working on without its stretch; a session of an
 * access past its end does no work, every request into the tenant is refused
 * and none is renewed (`renewSession`). This way a failure loses nothing: a
 * close that fails leaves the sessions, and the next pass does it all again;
 * a delete that fails leaves the sessions, their stretches closed, and the
 * next pass takes them. The sessions it deletes are the ones it read, of the
 * people it closed. A stretch whose session is gone otherwise ends with the access
 * as well, and the orphans leave such stretches to this step
 * (`endOrphanedStretches`). A tenant at a time, the people in rounds of a
 * bounded size. Says how many stretches it closed.
 */
export async function endPastLastDays(
  database: Database,
  batch: number = sweepBatch,
): Promise<LastDaysPass> {
  pieceSize(batch)

  let closed = 0
  const held: TenantId[] = []
  const tally: Tally = { removed: 0, failures: [] }

  for (const tenantId of await everyTenant(database)) {
    try {
      closed += await endPastLastDaysIn(database, tenantId, batch, tally)
    } catch (error) {
      tally.failures.push(error)
      held.push(tenantId)
    }
  }

  return { closed, held, ...tally }
}

/** What the rounds over the last days count as they go, also in one that fails. */
interface Tally {
  removed: number
  readonly failures: unknown[]
}

/** What a pass over the last days did, and the tenants whose work it could not close. */
export interface LastDaysPass {
  readonly closed: number
  readonly held: readonly TenantId[]
  /** The sessions it took out, of every tenant, also of one it could not finish. */
  readonly removed: number
  /** Of these tenants, and of sessions that could not be taken after the close. */
  readonly failures: readonly unknown[]
}

/**
 * The stretches of one person in one tenant, before a way that closes them
 * there at its own time and for its own reason (a block, the removal of the
 * data of an access): where the access has ended, they end as the pass would
 * close them (opengewerk#1030), when their session ran out where that came
 * first, else with the access; the caller takes the sessions. Nothing where
 * the access has not ended.
 *
 * One step after the other, each in a transaction of its own, so that none
 * holds a connection while it waits for another: a route calls this, and
 * enough of them at once would take every connection of the pool. Which
 * sessions ran out first and when the others end both come from the end of
 * the access read at the start; the last step holds the membership and closes
 * only while that end still holds. Moved meanwhile, the steps begin again
 * with the new one, a few times at most; then the caller closes them.
 */
export async function endPastLastDayOf(
  database: Database,
  tenantId: TenantId,
  userId: string,
  batch: number = sweepBatch,
): Promise<number> {
  pieceSize(batch)

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const closed = await endPastLastDayOnce(database, tenantId, userId, batch)

    if (closed !== null) {
      return closed
    }
  }

  return 0
}

/**
 * `endPastLastDayOf` before a block or the removal of the data of an access,
 * which go through whatever it does (#1047): a block that fails because a
 * close of the work failed would leave the person in. Their own close ends
 * what is still open then, at their time and for their reason, and the log
 * says that the end of the access could not be written.
 */
export async function endPastLastDayOrLeaveIt(
  database: Database,
  tenantId: TenantId,
  userId: string,
): Promise<void> {
  try {
    await endPastLastDayOf(database, tenantId, userId)
  } catch (error) {
    console.error(
      'Die Arbeitsabschnitte eines abgelaufenen Zugangs ließen sich nicht mit seinem Ende schließen; ' +
        'sie enden mit der Sperre oder dem Entfernen der Daten.',
      error,
    )
  }
}

/** One pass of `endPastLastDayOf`, or null where the end of the access moved meanwhile. */
async function endPastLastDayOnce(
  database: Database,
  tenantId: TenantId,
  userId: string,
  batch: number,
): Promise<number | null> {
  const accessEnd = sql<
    Date | string
  >`((${memberships.lastDay} + 1)::timestamp at time zone 'Europe/Berlin')`
  const ofThePerson = and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))
  const [membership] = await database.forTenant({ tenantId }, (tx) =>
    tx.select({ endedAt: accessEnd }).from(memberships).where(and(ofThePerson, pastItsEnd())),
  )

  if (membership === undefined) {
    return 0
  }

  const over = new Date(membership.endedAt)
  // Held while read, so that a renewal being written is waited for and its
  // expiry is the one read, not the one it replaces (#1047).
  const sessions = await database.forInstance(async (tx) => {
    await holdAccount(tx, userId)

    return tx
      .select({ id: authSessions.id, expiresAt: authSessions.expiresAt })
      .from(authSessions)
      .where(and(eq(authSessions.userId, userId), eq(authSessions.activeTenantId, tenantId)))
      .for('share')
  })
  // Those that ran out before the access ended, first, when they ran out.
  const ranOut = await endStretchesOf(
    database,
    sessions
      .filter((session) => session.expiresAt <= over)
      .map((session) => ({ id: session.id, userId, tenantId, expiresAt: session.expiresAt })),
  )
  // Those that ended before the access did and are still to be closed.
  const noted = await sessionsNotedIn(database, tenantId)
  const withTheAccess = await database.forTenant(
    { tenantId, reason: 'membership.end' },
    async (tx) => {
      const [still] = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(ofThePerson, pastItsEnd(), sql`${accessEnd} = ${over.toISOString()}::timestamptz`),
        )
        .for('share')

      if (still === undefined) {
        return null
      }

      await holdTenantWrites(tx)

      // Never before the stretch began, and in pieces (`inPieces`).
      return inPieces(
        batch,
        (most) =>
          tx
            .select({ id: tenantSessions.id })
            .from(tenantSessions)
            .where(
              and(
                eq(tenantSessions.tenantId, tenantId),
                eq(tenantSessions.userId, userId),
                isNull(tenantSessions.endedAt),
                notLeftToANote(noted),
              ),
            )
            .orderBy(tenantSessions.startedAt, tenantSessions.id)
            .limit(most),
        (ids) =>
          tx
            .update(tenantSessions)
            .set({
              endedAt: sql`greatest(${tenantSessions.startedAt}, ${over.toISOString()}::timestamptz)`,
            })
            .where(and(inArray(tenantSessions.id, ids), isNull(tenantSessions.endedAt)))
            .returning({ id: tenantSessions.id }),
      )
    },
  )

  return withTheAccess === null ? null : ranOut + withTheAccess
}

/** `endPastLastDays` in one tenant. Says how many stretches it closed. */
async function endPastLastDaysIn(
  database: Database,
  tenantId: TenantId,
  batch: number,
  tally: Tally,
): Promise<number> {
  let closed = 0

  const working = await database.forInstance((tx) =>
    tx
      .selectDistinct({ userId: authSessions.userId })
      .from(authSessions)
      .where(eq(authSessions.activeTenantId, tenantId)),
  )
  const open = await database.forTenant({ tenantId }, (tx) =>
    tx
      .selectDistinct({ userId: tenantSessions.userId })
      .from(tenantSessions)
      .where(and(eq(tenantSessions.tenantId, tenantId), isNull(tenantSessions.endedAt))),
  )
  const people = [...new Set([...working, ...open].map((row) => row.userId))]

  for (let start = 0; start < people.length; start += batch) {
    closed += await endPastLastDaysOfRound(
      database,
      tenantId,
      people.slice(start, start + batch),
      batch,
      tally,
    )
  }

  return closed
}

/**
 * One round of `endPastLastDaysIn`, step by step, each in a transaction of its
 * own, so that none holds a connection while it waits for another: the round
 * that holds the memberships writes into the log of the tenant and with it
 * holds its chain, and a pool taken by writes waiting for that chain would
 * leave the round no connection, and every request of the instance with it.
 *
 * First who of the round is past the end, then their sessions working here,
 * the ones that ran out before the access ended closed when they ran out.
 * Then the round holds the memberships it read (`FOR SHARE`), asks again
 * whether each is still past its end, and closes the other stretches of those
 * with the end of their access, in pieces. A last day moved on meanwhile
 * waits for it, or came first and keeps the person out. Only after its commit
 * the sessions it read go, of those it closed and while they still work here:
 * a session past the end of its access does no work, and a delete that fails
 * leaves them to the next pass, the stretches closed already.
 */
async function endPastLastDaysOfRound(
  database: Database,
  tenantId: TenantId,
  round: readonly string[],
  batch: number,
  tally: Tally,
): Promise<number> {
  const ended = await database.forTenant({ tenantId }, (tx) =>
    tx
      .select({ userId: memberships.userId, lastDay: memberships.lastDay })
      .from(memberships)
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          inArray(memberships.userId, [...round]),
          pastItsEnd(),
        ),
      ),
  )

  if (ended.length === 0) {
    return 0
  }

  // The sessions working there, each with whether it ran out before its access
  // ended: midnight after the last day, in Germany, as the day itself is
  // counted (`last-day.ts`).
  const sessions: { id: string; userId: string; expiresAt: Date | string; ranOut: boolean }[] = []
  const read: typeof ended = []

  for (const person of ended) {
    const { userId, lastDay } = person

    try {
      const working = await database.forInstance(async (instance) => {
        await holdAccount(instance, userId)

        const { rows } = await instance.execute<{
          id: string
          expires_at: Date | string
          ran_out: boolean
        }>(sql`
          select s.id, s.expires_at,
                 s.expires_at <= ((${lastDay}::date + 1)::timestamp at time zone 'Europe/Berlin')
                   as ran_out
            from ${authSessions} s
           where s.user_id = ${userId} and s.active_tenant_id = ${tenantId}
             for share of s`)

        return rows
      })

      for (const row of working) {
        sessions.push({ id: row.id, userId, expiresAt: row.expires_at, ranOut: row.ran_out })
      }

      read.push(person)
    } catch (error) {
      // Theirs stay as they are, and the others go on (CodeRabbit on #1396).
      tally.failures.push(error)
    }
  }

  if (read.length === 0) {
    return 0
  }

  const lastDays = sql.join(
    read.map((row) => sql`(${row.userId}, ${row.lastDay}::date)`),
    sql`, `,
  )

  // Those that ended before the access did and are still to be closed: when,
  // and why, their note says (`closings.ts`).
  const noted = await sessionsNotedIn(database, tenantId)

  // Those end when they ran out, under the reason of the expiry, in a
  // transaction of their own, since the reason is the transaction's.
  const ranOutClosed = await endStretchesOf(
    database,
    sessions
      .filter((session) => session.ranOut)
      .map((session) => ({
        id: session.id,
        userId: session.userId,
        tenantId,
        expiresAt: new Date(session.expiresAt),
      })),
  )

  const { stretches, users } = await database.forTenant(
    { tenantId, reason: 'membership.end' },
    async (tx) => {
      // Each with the last day the round read: which session ran out before
      // the access ended was worked out by it. One moved meanwhile, also to
      // another day past, waits for the next pass, which reads it anew.
      const still = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, tenantId),
            sql`(${memberships.userId}, ${memberships.lastDay}) in (values ${lastDays})`,
            pastItsEnd(),
          ),
        )
        .for('share')

      if (still.length === 0) {
        return { stretches: 0, users: [] as string[] }
      }

      const users = still.map((row) => row.userId)

      await holdTenantWrites(tx)

      // The others with the access, never before the stretch began, the
      // membership asked again in each piece. The stretches of the sessions
      // that ran out are closed and committed by now, so `endedAt` keeps them
      // out, without a list of them.
      const closing = await inPieces(
        batch,
        (open) =>
          tx
            .select({ id: tenantSessions.id })
            .from(tenantSessions)
            .where(
              and(
                eq(tenantSessions.tenantId, tenantId),
                inArray(tenantSessions.userId, users),
                isNull(tenantSessions.endedAt),
                notLeftToANote(noted),
                sql`exists (
                  select 1 from ${memberships}
                   where ${memberships.tenantId} = ${tenantSessions.tenantId}
                     and ${memberships.userId} = ${tenantSessions.userId}
                     and ${pastItsEnd()})`,
              ),
            )
            .orderBy(tenantSessions.startedAt, tenantSessions.id)
            .limit(open),
        (ids) =>
          tx
            .update(tenantSessions)
            .set({
              endedAt: sql`greatest(${tenantSessions.startedAt}, (
                select ((${memberships.lastDay} + 1)::timestamp at time zone 'Europe/Berlin')
                  from ${memberships}
                 where ${memberships.tenantId} = ${tenantSessions.tenantId}
                   and ${memberships.userId} = ${tenantSessions.userId}))`,
            })
            .where(and(inArray(tenantSessions.id, ids), isNull(tenantSessions.endedAt)))
            .returning({ id: tenantSessions.id }),
      )

      return { stretches: closing, users }
    },
  )

  // Then the sessions it read go, as a block takes them, of the people it
  // closed; one that changed to another tenant meanwhile works there and
  // stays. In pieces of the size of a round: the people of a round are
  // bounded, their sessions are not, and a statement takes at most 65,535
  // values.
  const closedFor = new Set(users)
  const going = sessions.filter((session) => closedFor.has(session.userId))

  const take = async (userId: string, theirs: readonly { readonly id: string }[]) => {
    // Counted once the deletes are committed: a later one that fails takes
    // the earlier ones of the account back with it.
    tally.removed += await database.forInstance(async (instance) => {
      let taken = 0

      await holdAccount(instance, userId)

      for (let at = 0; at < theirs.length; at += batch) {
        const rows = await instance
          .delete(authSessions)
          .where(
            and(
              inArray(
                authSessions.id,
                theirs.slice(at, at + batch).map((session) => session.id),
              ),
              eq(authSessions.activeTenantId, tenantId),
            ),
          )
          .returning({ id: authSessions.id })

        taken += rows.length
      }

      return taken
    })
  }

  // One that cannot be taken stays for the next pass, its work closed. It
  // keeps neither the next account nor the sessions of the tenant that ran
  // out, for which this only has to have closed (the review).
  for (const [userId, theirs] of byAccount(going)) {
    try {
      await take(userId, theirs)
    } catch (error) {
      tally.failures.push(error)
    }
  }

  return stretches + ranOutClosed
}

/**
 * Chooses open stretches, at most `batch` at a time, and closes them, again
 * and again until it chooses none: the people or the session a close is for
 * are bounded, the stretches they have open are not, and a statement over all
 * of them at once could outlast the time a statement has (opengewerk#1030).
 * Not until a piece closes none or fewer: a stretch another way closes
 * meanwhile is chosen and then not closed here, and the rest would stay open
 * (#1047). Such a piece waits for that other close, so the next choice sees it
 * closed. Says how many it closed in all.
 */
async function inPieces(
  batch: number,
  choose: (most: number) => Promise<readonly { id: TenantSessionId }[]>,
  close: (ids: TenantSessionId[]) => Promise<readonly unknown[]>,
): Promise<number> {
  let closed = 0

  for (;;) {
    const chosen = await choose(batch)

    if (chosen.length === 0) {
      return closed
    }

    closed += (await close(chosen.map((stretch) => stretch.id))).length
  }
}

/** Sessions by the account they are of, in the order they came. */
function byAccount<Session extends { readonly userId: string }>(
  sessions: readonly Session[],
): ReadonlyMap<string, Session[]> {
  const accounts = new Map<string, Session[]>()

  for (const session of sessions) {
    const theirs = accounts.get(session.userId)

    if (theirs) {
      theirs.push(session)
    } else {
      accounts.set(session.userId, [session])
    }
  }

  return accounts
}

type TenantSessionId = (typeof tenantSessions.$inferSelect)['id']

/** A size for the pieces, before anything is opened: one below 1 would never end. */
function pieceSize(batch: number): number {
  if (!Number.isInteger(batch) || batch < 1) {
    throw new RangeError(`A batch is a whole number of at least 1, not ${String(batch)}`)
  }

  return batch
}

/**
 * Closes the stretches of work whose session is gone without having closed
 * them (opengewerk#1029): the ones better-auth left open before this release,
 * when it took out a session whose cookie came back after it ran out, and any
 * a failure leaves behind. When they really ended is not known any more; they
 * end when the pass closes them, by the clock of the database, so that one that
 * began while the pass ran does not end before it began. A tenant at a time, each in its own log,
 * and the sessions in rounds of a bounded size. Says how many it closed.
 */
export async function endOrphanedStretches(
  database: Database,
  batch: number = sweepBatch,
): Promise<number> {
  pieceSize(batch)

  let closed = 0

  const closeIn = async (tenantId: TenantId): Promise<void> => {
    const open = await database.forTenant({ tenantId }, (tx) =>
      tx
        .selectDistinct({ sessionId: tenantSessions.sessionId })
        .from(tenantSessions)
        .where(and(eq(tenantSessions.tenantId, tenantId), isNull(tenantSessions.endedAt))),
    )

    for (let start = 0; start < open.length; start += batch) {
      const ids = open.slice(start, start + batch).map((row) => row.sessionId)
      // The stretches first, then where their sessions work: what closes is
      // what was read here, by its key, never one a session opened since, and
      // a session that works elsewhere when asked after left a stretch it had
      // here when it was read. Asked the other way round, a session that left
      // and came back between the two would lose the stretch it works in.
      const stretches = await database.forTenant({ tenantId }, (tx) =>
        tx
          .select({ id: tenantSessions.id, sessionId: tenantSessions.sessionId })
          .from(tenantSessions)
          .where(
            and(
              eq(tenantSessions.tenantId, tenantId),
              inArray(tenantSessions.sessionId, ids),
              isNull(tenantSessions.endedAt),
            ),
          ),
      )
      const alive = await database.forInstance((tx) =>
        tx
          .select({ id: authSessions.id, tenantId: authSessions.activeTenantId })
          .from(authSessions)
          .where(inArray(authSessions.id, ids)),
      )
      const living = new Map(alive.map((row) => [row.id, row.tenantId]))
      // When some of these ended, and why, a note says (`closings.ts`).
      const noted = await sessionsNotedIn(database, tenantId)
      // Gone, or working in another tenant since a switch whose close of the
      // stretch here failed (opengewerk#1030): the work of this stretch ended
      // either way. One that chose this tenant again works on in it.
      const groups = [
        {
          reason: 'session.expire',
          stretches: stretches.filter((stretch) => !living.has(stretch.sessionId)),
        },
        {
          reason: 'session.switch',
          stretches: stretches.filter(
            (stretch) =>
              living.has(stretch.sessionId) && living.get(stretch.sessionId) !== tenantId,
          ),
        },
      ]

      // In pieces of the size of a round: the sessions of a round are
      // bounded, their stretches are not, and a statement takes at most
      // 65,535 values.
      for (const { reason, stretches: closing } of groups) {
        for (let piece = 0; piece < closing.length; piece += batch) {
          closed += await closeOrphans(
            database,
            tenantId,
            reason,
            closing.slice(piece, piece + batch).map((stretch) => stretch.id),
            noted,
          )
        }
      }
    }
  }

  // One whose log refuses keeps the work in no other open.
  await eachInTurn((await everyTenant(database)).map((tenantId) => () => closeIn(tenantId)))

  return closed
}

/** Closes these orphans of a tenant now, for that reason. Says how many it closed. */
async function closeOrphans(
  database: Database,
  tenantId: TenantId,
  reason: string,
  ids: readonly (typeof tenantSessions.$inferSelect)['id'][],
  noted: readonly NotedSession[],
): Promise<number> {
  const ended = await database.forTenant({ tenantId, reason }, async (tx) => {
    await holdTenantWrites(tx)

    return tx
      .update(tenantSessions)
      .set({ endedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(tenantSessions.tenantId, tenantId),
          inArray(tenantSessions.id, [...ids]),
          isNull(tenantSessions.endedAt),
          notLeftToANote(noted),
          // Not the stretches of an access past its last day: those end
          // at the end of that day and for that reason (`endPastLastDays`),
          // also after a pass that failed to close them, and one whose
          // last day passed since they were read. Asked as they close.
          sql`not exists (
                  select 1 from ${memberships}
                   where ${memberships.tenantId} = ${tenantSessions.tenantId}
                     and ${memberships.userId} = ${tenantSessions.userId}
                     and ${pastItsEnd()})`,
        ),
      )
      .returning({ id: tenantSessions.id })
  })

  return ended.length
}

/**
 * One pass of the job below: the sessions, and with them the passkeys whose end
 * did not reach the log of a tenant (opengewerk#1377), and the changes of an
 * account a tenant has not heard of yet (opengewerk#1424). After those the
 * stretches still to be opened, which a note of their end waits for, and the ones
 * with such a note, of when they ended and why; the sweep of the sessions
 * leaves those it could not close to that note (`notLeftToANote`). Of the
 * passkeys first those with a note of who deleted them, then those a tenant
 * still has on record although they are gone, under the reason of a passkey
 * removed, since who it was, and how, is not known any more.
 */
export async function sweepSignIns(database: Database): Promise<void> {
  await eachInTurn([
    () => finishTelling(database),
    () => finishOpenings(database),
    () => finishClosings(database),
    () => sweepExpiredSessions(database),
    () => finishRemovals(database),
    async () => recordGonePasskeys(database, await everyTenant(database), 'passkey.remove'),
  ])
}

/**
 * The sweep of the sessions as a job of an instance: ten minutes after the
 * start, then every hour. The deletion concept promises that a session goes
 * at the latest a day after it ran out; a pass every hour keeps that with room
 * to spare, also when the pause counts from the end of a pass and a few passes
 * in a row fail. Not on a closed instance, which writes nothing; the
 * application decides that and does not start it there.
 */
export function startSessionSweep(
  database: Database,
  complain?: (line: string, error: unknown) => void,
): RepeatingJob {
  return startRepeating({
    run: () => sweepSignIns(database),
    intervalMs: 60 * 60 * 1000,
    firstAfterMs: 10 * 60 * 1000,
    failure:
      'Das Aufräumen der Anmeldungen (abgelaufene Sitzungen, gelöschte Passkeys) ist gescheitert, der nächste Lauf kommt in einer Stunde.',
    ...(complain === undefined ? {} : { complain }),
  })
}
