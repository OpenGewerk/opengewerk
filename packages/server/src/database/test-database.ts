import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { shippedRoles } from '@opengewerk/domain'
import { testDatabase } from '@opengewerk/platform-server/testing'
import type { Pool } from 'pg'

import { migrationsFolder } from './migrations.js'
import { madeWithLists } from './schema/made.js'

// The kit is the foundation's (ADR 0010): an empty database, the migrations
// run the way an installation runs them, and the two roles to look through.
// Bound here to this application, so that a test names one module for all of
// it.

export * from '@opengewerk/platform-server/testing'
export { migrationsFolder }

export const {
  testDatabaseUrl,
  connect,
  ownerDatabaseUrl,
  applicationDatabaseUrl,
  resetSchema,
  applyMigrations,
  resetToMigrated,
  revertMigration,
  revertAllMigrations,
  migrationsFolderUpTo,
  applyFoundation,
  foundationDeviations,
} = testDatabase({
  migrationsFolder,
  defaultUrl: 'postgres://opengewerk:opengewerk@127.0.0.1:5433/opengewerk_test',
  startHint: 'docker compose -f docker/compose.test.yaml up -d',
  // The tables of the foundation with the lists of this application, so that
  // the comparison with the building blocks covers them too.
  made: madeWithLists,
})

/**
 * What takes back a migration and every one after it, the newest first, as
 * somebody does who goes back to an older version. A later table that points
 * at what a migration made then needs no line in the test of its rollback.
 */
export function rollbackTo(name: string): string {
  const down = join(migrationsFolder, 'down')

  return readdirSync(down)
    .filter((file) => file >= name)
    .sort()
    .reverse()
    .map((file) => readFileSync(join(down, file), 'utf8'))
    .join('\n')
}

/** Something a statement can be sent through: a pool, or one connection of it. */
interface Statements {
  query(text: string, values?: unknown[]): Promise<unknown>
}

/**
 * Gives businesses that were written by hand the roles a business starts
 * with, as the first run and the area of the instance write them (ADR 0010).
 *
 * A test that inserts the row of a business and nothing else has one in which
 * nobody holds a right: what somebody may do is read from these rows. Only a
 * test that signs somebody in or hands out roles notices; one that names its
 * people in a header gets their rights from the roles in the code.
 *
 * Sent as whoever set the connection up, which in a test is the superuser.
 * The application writes the same rows through `writeRoles`, inside the
 * business; the tests of the first run and of further businesses go that way.
 */
export async function shipRoles(through: Statements, ...tenantIds: string[]): Promise<void> {
  for (const tenantId of tenantIds) {
    for (const role of shippedRoles) {
      await through.query(
        `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, $2, $3, $4, $5, $6)`,
        [tenantId, role.key, role.label, [...role.rights], role.leads, role.secondFactor],
      )
    }
  }
}

/**
 * Waits until another session waits for a lock, one whose statement is like
 * `query` when it is given, and one the session `blockedBy` holds when that is
 * given. A test that holds a deletion open knows by it that the other side
 * reached the point where it waits for the deletion to end; a time would not
 * tell. Says false, without waiting longer, once `unless` holds: the other
 * side ended before it came to wait.
 */
export async function sessionWaitsForALock(
  through: Pool,
  query = '%',
  options: { readonly blockedBy?: number; readonly unless?: () => boolean } = {},
): Promise<boolean> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (options.unless?.()) {
      return false
    }

    const { rows } = await through.query<{ waiting: number }>(
      `select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and wait_event_type = 'Lock' and query ilike $1
          and ($2::int is null or $2::int = any(pg_blocking_pids(pid)))`,
      [query, options.blockedBy ?? null],
    )

    if ((rows[0]?.waiting ?? 0) > 0) {
      return true
    }

    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  throw new Error(`No session waits for a lock with a statement like ${query}`)
}

/**
 * Waits until another session waits for a lock with an insert into the
 * outbox: the mail was read before the deletion ended, and is about to be
 * written.
 */
export async function outboxInsertWaits(
  through: Pool,
  options: Parameters<typeof sessionWaitsForALock>[2] = {},
): Promise<boolean> {
  return sessionWaitsForALock(through, 'insert into "mail_outbox"%', options)
}

/**
 * Runs `deletion` in a transaction held open, as a deletion holds the write
 * locks of the business from its first logged change, runs `writing` beside
 * it and ends the deletion once the mail it writes waits for a lock with its
 * insert (GHSA-rwx6-q8x4-7q47): it read before the deletion ended, and what
 * it reads after the insert is the deletion's result. Any other wait, for the
 * shipped instructions made first for one, does not count. `after`, when given, runs once `writing` waits and
 * before the end: a deletion that locked the customer first and writes only
 * then. `waiting`, when given, is the statement the writing waits with in
 * place of the insert into the outbox. Returns what `writing` came to.
 */
export async function whileDeleting<T>(
  through: Pool,
  tenantId: string,
  deletion: { readonly text: string; readonly values: readonly unknown[] },
  writing: () => Promise<T>,
  after?: { readonly text: string; readonly values: readonly unknown[] },
  waiting = 'insert into "mail_outbox"%',
): Promise<T> {
  const deleting = await through.connect()
  let written: Promise<{ value: T } | { error: unknown }> | null = null
  let ended = false

  try {
    const [session] = (await deleting.query<{ pid: number }>('select pg_backend_pid() as pid')).rows
    await deleting.query('begin')
    await deleting.query(
      `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
              set_config('app.reason', 'Gelöscht', true)`,
      [tenantId],
    )
    await deleting.query(deletion.text, [...deletion.values])

    written = writing().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    void written.then(() => {
      ended = true
    })

    // The insert waits for this deletion, not for anything else.
    const waits = await sessionWaitsForALock(through, waiting, {
      ...(session ? { blockedBy: session.pid } : {}),
      unless: () => ended,
    })

    if (!waits) {
      // The writing ended before it came to wait: its own error tells why,
      // and without one it never reached the point the test is about.
      const outcome = await written

      throw 'error' in outcome
        ? outcome.error
        : new Error('The writing ended without waiting for the deletion.')
    }

    if (after) {
      await deleting.query(after.text, [...after.values])
    }

    await deleting.query('commit')

    const outcome = await written

    if ('error' in outcome) {
      throw outcome.error
    }

    return outcome.value
  } finally {
    // Ends the transaction also when a step above failed (after the commit it
    // only warns), gives the connection back whatever the rollback says, and
    // lets the writing end before the test does.
    await deleting.query('rollback').catch(() => undefined)
    deleting.release()
    await written
  }
}
