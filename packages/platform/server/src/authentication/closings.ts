import { randomUUID } from 'node:crypto'

import type { TenantId } from '@opengewerk/platform-domain'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { authSessions, tenantSessions } from '../schema.js'
import type { revokeCredentials } from './credentials.js'
import { eachInTurn } from './each-in-turn.js'
import { leaveNote, notesIn, notesOf, takeNoteAway } from './notes.js'
import { sessionsToOpen } from './openings.js'
import { endStretchesOf } from './session-sweep.js'
import { waitedInVain } from './wait-at-most.js'

/**
 * Stretches of work that ended with a change whose answer does not wait for
 * them to close (opengewerk#1377): the log of a tenant may be busy for
 * minutes. What closes them is kept with the change. An orphan the pass finds
 * by itself ends when the pass comes by, in nobody's name, and the tenant
 * would not learn when the work ended, why, and who ended it.
 */
interface Closing {
  readonly sessions: readonly {
    readonly id: string
    readonly userId: string
    readonly tenantId: string
    /** Where it may have run out before: its stretch ends then, as run out. */
    readonly expiresAt?: string
  }[]
  readonly at: string
  readonly reason: string
  /** Nobody where no person ended it: a session that ran out, a command. */
  readonly actor?: string
  /** Only stretches begun before this moment, to the microsecond (`endStretchesOf`). */
  readonly startedBefore?: string
}

/** A closing with the key of its note. */
export interface NotedClosing {
  readonly key: string
  readonly closing: Closing
}

const closingNotes = 'stretches-to-close:'

/**
 * Notes what is to be closed, in the transaction that ends the work, while it
 * is outside of any tenant. Null where nothing was at work in one.
 */
export async function noteClosing(
  tx: TenantTransaction,
  closing: Closing,
): Promise<NotedClosing | null> {
  if (closing.sessions.length === 0) {
    return null
  }

  const key = `${closingNotes}${randomUUID()}`

  await leaveNote(tx, { key, value: closing, at: new Date(closing.at) })

  return { key, closing }
}

/** A session that went, with the tenant it was at work in, if in one. */
export interface GoneSession {
  readonly id: string
  readonly userId: string
  readonly tenantId: string | null
  readonly expiresAt: Date
}

/** What a delete of sessions returns for `noteClosingOf`. */
export const goneSession = {
  id: authSessions.id,
  userId: authSessions.userId,
  tenantId: authSessions.activeTenantId,
  expiresAt: authSessions.expiresAt,
}

/**
 * `noteClosing` for sessions the same transaction took out at `at`, the moment
 * the database did (`clock_timestamp()` of the delete), the first of them where
 * there are several, so that no stretch ends after its session went
 * (opengewerk#1030). Reason and name are of those still to run by then; one that
 * had run out ends when it did, as run out (`close`).
 */
export async function noteClosingOf(
  tx: TenantTransaction,
  gone: readonly GoneSession[],
  at: Date,
  how: { readonly reason: string; readonly actor?: string },
): Promise<NotedClosing | null> {
  return noteClosing(tx, {
    sessions: gone.flatMap(({ id, userId, tenantId, expiresAt }) =>
      tenantId === null ? [] : [{ id, userId, tenantId, expiresAt: expiresAt.toISOString() }],
    ),
    at: at.toISOString(),
    ...how,
  })
}

/** `noteClosingOf` for the sessions a count of the credentials took out. */
export async function noteClosingOfRevoked(
  tx: TenantTransaction,
  userId: string,
  { ended, at }: Pick<Awaited<ReturnType<typeof revokeCredentials>>, 'ended' | 'at'>,
  reason: string,
  // Who closes them, the person unless somebody else acts (opengewerk#1048).
  actor: string = userId,
): Promise<NotedClosing | null> {
  return noteClosingOf(
    tx,
    ended.map((session) => ({ ...session, userId })),
    at,
    { reason, actor },
  )
}

/**
 * Closes what a note says, tenant by tenant, and takes the note away. Those
 * that had run out by then end when they did, as run out and in no name. One
 * tenant that fails does not keep the others from it, and the note stays. One
 * in `busy` is not asked again: a statement waits for its log for minutes, and
 * a note for each account would hold the pass for hours. One that refuses at
 * once is asked for every note, since it may be about that stretch alone.
 *
 * The note also stays while one of the sessions has no stretch yet: one written
 * in the place of another opens it a moment later (`carryStretch`), and closes
 * it with what the note says (`closeAsNoted`).
 */
async function close(
  database: Database,
  { key, closing }: NotedClosing,
  busy = new Map<TenantId, unknown>(),
): Promise<void> {
  const { reason, actor, startedBefore } = closing
  const now = new Date(closing.at)
  const sessions = closing.sessions.map(({ expiresAt, ...session }) => ({
    ...session,
    ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt) }),
  }))
  const ranOut = (session: { readonly expiresAt?: Date }) =>
    session.expiresAt !== undefined && session.expiresAt <= now
  let toOpen = false

  await eachInTurn(
    [...new Set(sessions.map((session) => session.tenantId as TenantId))].map(
      (tenantId) => async () => {
        if (busy.has(tenantId)) {
          throw busy.get(tenantId)
        }

        const here = sessions.filter((session) => session.tenantId === tenantId)

        try {
          // Before they are closed: one that opens in between is closed here,
          // and after it nobody could tell it from one that was there all along.
          if (await mayStillOpen(database, tenantId, here, now)) {
            toOpen = true
          }

          await endStretchesOf(
            database,
            here.filter((session) => !ranOut(session)),
            {
              now,
              reason,
              ...(actor === undefined ? {} : { actor }),
              ...(startedBefore === undefined ? {} : { startedBefore }),
            },
          )
          await endStretchesOf(database, here.filter(ranOut), { now })
        } catch (error) {
          if (waitedInVain(error)) {
            busy.set(tenantId, error)
          }

          throw error
        }
      },
    ),
  )

  if (!toOpen) {
    await takeNoteAway(database, key)
  }
}

/**
 * Whether one of these sessions, gone since `at`, may still open its stretch in
 * the tenant: it has begun none so far, closed or not, and either ten minutes
 * are not over, longer than a statement waits for a busy log, or the hourly pass
 * still has it to open (`openings.ts`). By the clock of the database, which says
 * when they went as well.
 */
async function mayStillOpen(
  database: Database,
  tenantId: TenantId,
  sessions: readonly { readonly id: string }[],
  at: Date,
): Promise<boolean> {
  const ids = [...new Set(sessions.map((session) => session.id))]
  const toOpen = await sessionsToOpen(database)

  return database.forTenant({ tenantId }, async (tx) => {
    const { rows } = await tx.execute<{ over: boolean }>(
      sql`select clock_timestamp() >= ${at.toISOString()}::timestamptz + interval '10 minutes' as over`,
    )

    if (rows[0]?.over !== false && !ids.some((id) => toOpen.has(id))) {
      return false
    }

    const opened = await tx
      .selectDistinct({ id: tenantSessions.sessionId })
      .from(tenantSessions)
      .where(and(eq(tenantSessions.tenantId, tenantId), inArray(tenantSessions.sessionId, ids)))

    return opened.length < ids.length
  })
}

/**
 * Closes the stretch a session has opened in a tenant, begun at `startedAt`,
 * although it was gone or elsewhere by then, as the note of what ended it says,
 * the first where there are several. Says whether there was one.
 */
export async function closeAsNoted(
  database: Database,
  sessionId: string,
  tenantId: TenantId,
  startedAt: Date,
): Promise<boolean> {
  const notes = (await notesOf<Closing>(database, closingNotes))
    .filter(
      ({ value }) =>
        (value.startedBefore === undefined || new Date(value.startedBefore) > startedAt) &&
        value.sessions.some((session) => session.id === sessionId && session.tenantId === tenantId),
    )
    .sort((one, other) => one.at.getTime() - other.at.getTime())

  for (const { key, value } of notes) {
    await closeNoted(database, { key, closing: value })
  }

  return notes.length > 0
}

/**
 * Closes them as far as that works now. The work has ended either way, and
 * nobody is told otherwise because of a log that cannot be written: the note
 * stays, and the hourly pass closes the rest.
 */
export async function closeNoted(database: Database, noted: NotedClosing | null): Promise<void> {
  if (noted === null) {
    return
  }

  await close(database, noted).catch((error: unknown) => {
    console.error(
      'Die Arbeitsabschnitte beendeter Sitzungen ließen sich nicht schließen; ' +
        'der nächste Lauf über die Sitzungen schließt sie.',
      error,
    )
  })
}

/** A session with a note in a tenant, and before when its stretch began, null for any of them. */
export interface NotedSession {
  readonly id: string
  readonly before: string | null
}

/**
 * The sessions with a stretch in a tenant that a note still has to close, for
 * the ways that close what they find open at a time and for a reason of their
 * own (`notLeftToANote`). Read once a session is known to be gone or
 * elsewhere, since its note came with that.
 */
export async function sessionsNotedIn(
  database: Database,
  tenantId: TenantId,
): Promise<readonly NotedSession[]> {
  const notes = await notesOf<Closing>(database, closingNotes)

  return notes.flatMap(({ value }) =>
    value.sessions
      .filter((session) => session.tenantId === tenantId)
      .map(({ id }) => ({ id, before: value.startedBefore ?? null })),
  )
}

/**
 * Leaves out the stretches a note will close, also where the pass could not
 * follow it yet: when they ended, and why, the note says. Not the ones the
 * same session began after it, back in the tenant: those are at work.
 */
export function notLeftToANote(noted: readonly NotedSession[]): SQL {
  return sql`not exists (
    select 1
      from unnest(
             ${sql.param(noted.map(({ id }) => id))}::text[],
             ${sql.param(noted.map(({ before }) => before))}::timestamptz[]
           ) as note(session_id, before)
     where note.session_id = ${tenantSessions.sessionId}
       and (note.before is null or ${tenantSessions.startedAt} < note.before))`
}

/** When a session left a tenant, for each time a note still has its stretch there to close. */
export async function leftAt(
  tx: TenantTransaction,
  sessionId: string,
  tenantId: TenantId,
): Promise<readonly string[]> {
  const notes = await notesIn<Closing>(tx, closingNotes)

  return notes
    .filter(({ value }) =>
      value.sessions.some((session) => session.id === sessionId && session.tenantId === tenantId),
    )
    .map(({ value }) => value.at)
}

/** Closes what a change left to be closed and nobody closed since, for the hourly pass. */
export async function finishClosings(database: Database): Promise<void> {
  const notes = await notesOf<Closing>(database, closingNotes)
  const busy = new Map<TenantId, unknown>()

  await eachInTurn(
    notes.map(
      ({ key, value }) =>
        () =>
          close(database, { key, closing: value }, busy),
    ),
  )
}
