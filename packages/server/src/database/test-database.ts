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
 * Waits until another session waits for a lock with an insert into the
 * outbox. A test that holds a deletion open knows by it that the mail was read
 * before the deletion ended, and is about to be written; a time would not tell.
 */
export async function outboxInsertWaits(through: Pool): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    const { rows } = await through.query<{ waiting: number }>(
      `select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and wait_event_type = 'Lock' and query ilike 'insert into "mail_outbox"%'`,
    )

    if ((rows[0]?.waiting ?? 0) > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  throw new Error('No insert into the outbox waits for a lock')
}
