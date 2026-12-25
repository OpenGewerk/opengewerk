import { randomUUID } from 'node:crypto'

import type { TenantId } from '@opengewerk/platform-domain'

import type { Database, TenantTransaction } from '../database/database.js'
import type { revokeCredentials } from './credentials.js'
import { eachInTurn } from './each-in-turn.js'
import { leaveNote, notesOf, takeNoteAway } from './notes.js'
import { endStretchesOf } from './session-sweep.js'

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
  readonly actor: string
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

/** `noteClosing` for the sessions a count of the credentials took out. */
export async function noteClosingOfRevoked(
  tx: TenantTransaction,
  userId: string,
  { ended, at }: Pick<Awaited<ReturnType<typeof revokeCredentials>>, 'ended' | 'at'>,
  reason: string,
  // Who closes them, the person unless somebody else acts (opengewerk#1048).
  actor: string = userId,
): Promise<NotedClosing | null> {
  return noteClosing(tx, {
    sessions: ended.flatMap(({ id, tenantId, expiresAt }) =>
      tenantId === null ? [] : [{ id, userId, tenantId, expiresAt: expiresAt.toISOString() }],
    ),
    at: at.toISOString(),
    reason,
    actor,
  })
}

/**
 * Closes what a note says, tenant by tenant, and takes the note away. Those
 * that had run out by then end when they did, as run out and in no name. One
 * tenant that fails does not keep the others from it, and the note stays.
 */
async function close(database: Database, { key, closing }: NotedClosing): Promise<void> {
  const { reason, actor, startedBefore } = closing
  const now = new Date(closing.at)
  const sessions = closing.sessions.map(({ expiresAt, ...session }) => ({
    ...session,
    ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt) }),
  }))
  const ranOut = (session: { readonly expiresAt?: Date }) =>
    session.expiresAt !== undefined && session.expiresAt <= now

  await eachInTurn(
    [...new Set(sessions.map((session) => session.tenantId))].map((tenantId) => async () => {
      const here = sessions.filter((session) => session.tenantId === tenantId)

      await endStretchesOf(
        database,
        here.filter((session) => !ranOut(session)),
        { now, reason, actor, ...(startedBefore === undefined ? {} : { startedBefore }) },
      )
      await endStretchesOf(database, here.filter(ranOut), { now })
    }),
  )
  await takeNoteAway(database, key)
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

/**
 * The sessions whose stretches in a tenant a note still has to close, for the
 * ways that close what they find open at a time of their own: they leave those
 * to the note, also where the pass could not follow it this time. Read once a
 * session is known to be gone or elsewhere, since its note came with that.
 */
export async function sessionsNotedIn(
  database: Database,
  tenantId: TenantId,
): Promise<readonly string[]> {
  const notes = await notesOf<Closing>(database, closingNotes)

  return notes.flatMap(({ value }) =>
    value.sessions.filter((session) => session.tenantId === tenantId).map(({ id }) => id),
  )
}

/** Closes what a change left to be closed and nobody closed since, for the hourly pass. */
export async function finishClosings(database: Database): Promise<void> {
  const notes = await notesOf<Closing>(database, closingNotes)

  await eachInTurn(
    notes.map(
      ({ key, value }) =>
        () =>
          close(database, { key, closing: value }),
    ),
  )
}
