import { and, eq, inArray, like, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { authVerifications } from '../schema.js'

/**
 * What a change leaves to be done once it is through and answered
 * (opengewerk#1377): written in the transaction of the change, so that it is
 * known also where the server stops right after, and taken away once it is
 * done. The hourly pass over the sessions does what is left (`sweepSignIns`).
 */
export interface Note<Value> {
  readonly key: string
  readonly value: Value
  /** When the change was, by the clock of the database. */
  readonly at: Date
}

/** What time it is by the clock of the database, for a note of what just happened. */
export async function databaseClock(tx: TenantTransaction): Promise<Date> {
  const { rows } = await tx.execute<{ now: Date | string }>(sql`select clock_timestamp() as now`)
  const now = rows[0]?.now

  return now === undefined ? new Date() : new Date(now)
}

/** Leaves a note with what else waits on the instance, in the transaction of the change. */
export async function leaveNote(
  tx: TenantTransaction,
  { key, value, at }: Note<unknown>,
): Promise<void> {
  await tx.insert(authVerifications).values({
    id: key,
    identifier: key,
    value: JSON.stringify(value),
    // Nothing it waits for has an end, and the library clears away what ran out.
    expiresAt: sql`now() + interval '10 years'`,
    createdAt: at,
  })
}

const noted = {
  key: authVerifications.id,
  value: authVerifications.value,
  at: authVerifications.createdAt,
}

/** The note under this key, or null where nothing is left to be done. */
export async function noteUnder<Value>(
  database: Database,
  key: string,
  userId: string,
): Promise<Note<Value> | null> {
  const [note] = await database.forInstance(
    (tx) => tx.select(noted).from(authVerifications).where(eq(authVerifications.id, key)),
    userId,
  )

  return note ? { ...note, value: JSON.parse(note.value) as Value } : null
}

/** Which of these keys still have a note. */
export async function keysNoted(
  database: Database,
  keys: readonly string[],
): Promise<ReadonlySet<string>> {
  // As one value: a pass may ask for more keys than a statement takes.
  const left = await database.forInstance((tx) =>
    tx
      .select({ key: authVerifications.id })
      .from(authVerifications)
      .where(sql`${authVerifications.id} = any(${sql.param([...keys])}::text[])`),
  )

  return new Set(left.map(({ key }) => key))
}

/** Every note whose key begins like this, for the hourly pass, or those that say just this. */
export async function notesOf<Value>(
  database: Database,
  prefix: string,
  value?: Value,
): Promise<readonly Note<Value>[]> {
  return database.forInstance((tx) => notesIn<Value>(tx, prefix, value))
}

/** `notesOf` in a transaction under way, while it is outside of any tenant. */
export async function notesIn<Value>(
  tx: TenantTransaction,
  prefix: string,
  value?: Value,
): Promise<readonly Note<Value>[]> {
  const notes = await tx
    .select(noted)
    .from(authVerifications)
    .where(
      and(
        like(authVerifications.id, `${prefix}%`),
        ...(value === undefined ? [] : [eq(authVerifications.value, JSON.stringify(value))]),
      ),
    )

  return notes.map((note) => ({ ...note, value: JSON.parse(note.value) as Value }))
}

/** Takes several notes away at once, for a pass that is done with all of them. */
export async function takeNotesAway(database: Database, keys: readonly string[]): Promise<void> {
  await database.forInstance((tx) =>
    tx.delete(authVerifications).where(inArray(authVerifications.id, [...keys])),
  )
}

/** Takes a note away, once what it says is done. */
export async function takeNoteAway(
  database: Database,
  key: string,
  userId?: string,
): Promise<void> {
  await database.forInstance(
    (tx) => tx.delete(authVerifications).where(eq(authVerifications.id, key)),
    userId,
  )
}
