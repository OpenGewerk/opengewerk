import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0179 with the moves of keys the change log holds from before it
 * (opengewerk#1215), tested the way an installation goes through it: a
 * database on 0178 with entries of the log, one of them blacked out, then the
 * migrations of this release, and a move after them.
 */

/** The migrations up to 0178, the last before the table of moves. */
const beforeMoves = 179

const tenant = newId<'tenant'>()
const site = newId<'site'>()
const task = newId<'task'>()
const [first, second, third] = [newId<'customer'>(), newId<'customer'>(), newId<'customer'>()]
const otherSite = newId<'site'>()
const laterSite = newId<'site'>()

let admin: Pool
let folder: string | undefined

/** An entry of the log as the trigger wrote it, its fingerprint aside. */
function entry(
  sequence: number,
  table: string,
  record: string,
  operation: string,
  field: string,
  before: string | null,
  after: string | null,
  at: string,
) {
  const value = (text: string | null) => (text === null ? 'null' : `'${text}'`)

  return `('${tenant}', gen_random_uuid(), '${table}', '${record}', '${operation}', '${field}',
           ${value(before)}, ${value(after)}, '${at}', ${String(sequence)}, 'x', 'opengewerk_app')`
}

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeMoves)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The log as that release wrote it, past the triggers that would want a
  // chain: the migration reads only these columns. Their places lie far
  // behind those the chain gives the change after the migration.
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${tenant}', 'Elektro Nord GmbH');
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ${entry(900001, 'sites', site, 'insert', 'customer_id', null, first, '2026-11-01 08:00+01')},
              ${entry(900002, 'sites', site, 'update', 'customer_id', first, second, '2026-11-02 08:00+01')},
              -- Blacked out by a deletion: what it held is gone with it.
              ${entry(900003, 'sites', site, 'update', 'customer_id', null, null, '2026-11-03 08:00+01')},
              ${entry(900004, 'tasks', task, 'update', 'site_id', site, otherSite, '2026-11-04 08:00+01')},
              -- A field that ties nothing to a customer or a site.
              ${entry(900005, 'tasks', task, 'update', 'title', 'Zähler', 'Zähler prüfen', '2026-11-05 08:00+01')},
              -- A table whose rows have no move of this kind.
              ${entry(900006, 'contacts', newId(), 'update', 'customer_id', first, second, '2026-11-06 08:00+01')};
     insert into customers (id, tenant_id, kind, name)
       values ('${first}', '${tenant}', 'private', 'Erste'), ('${third}', '${tenant}', 'private', 'Dritte');
     insert into sites (id, tenant_id, customer_id, designation) values ('${laterSite}', '${tenant}', '${third}', 'Später');
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  await admin.end()

  if (folder !== undefined) {
    rmSync(folder, { recursive: true, force: true })
  }
})

describe('the moves of keys from before 0179 (opengewerk#1215)', () => {
  it('takes every move of a key the log still holds, in its order, and nothing else', async () => {
    const { rows } = await admin.query(
      `select table_name, record_id, field, old_value, new_value, changed_at::text as changed_at
         from key_moves where tenant_id = $1 order by sequence`,
      [tenant],
    )

    expect(rows).toEqual([
      {
        table_name: 'sites',
        record_id: site,
        field: 'customer_id',
        old_value: first,
        new_value: second,
        changed_at: '2026-11-02 07:00:00+00',
      },
      {
        table_name: 'sites',
        record_id: site,
        field: 'customer_id',
        old_value: null,
        new_value: null,
        changed_at: '2026-11-03 07:00:00+00',
      },
      {
        table_name: 'tasks',
        record_id: task,
        field: 'site_id',
        old_value: site,
        new_value: otherSite,
        changed_at: '2026-11-04 07:00:00+00',
      },
    ])
  })

  it('keeps every move from then on, and none of a change that moves nothing', async () => {
    await admin.query(
      `begin;
       select set_config('app.tenant_id', '${tenant}', true);
       update sites set customer_id = '${first}', designation = 'Später, Hof' where id = '${laterSite}';
       update sites set customer_id = '${first}' where id = '${laterSite}';
       update sites set designation = 'Später' where id = '${laterSite}';
       commit;`,
    )

    const { rows } = await admin.query(
      `select field, old_value, new_value from key_moves
        where tenant_id = $1 and table_name = 'sites' and record_id = $2 order by sequence`,
      [tenant, laterSite],
    )

    expect(rows).toEqual([{ field: 'customer_id', old_value: third, new_value: first }])
  })
  it('keeps a move whichever role makes it, a migration of the owner too, and lets the application write none itself', async () => {
    // As a migration that ties data anew: the owner, past the policies of the
    // table it changes, but not past those of the moves.
    await admin.query(
      `begin;
       set local role opengewerk_owner;
       alter table sites no force row level security;
       update sites set customer_id = '${third}' where id = '${laterSite}';
       alter table sites force row level security;
       commit;`,
    )

    const { rows } = await admin.query(
      `select old_value, new_value from key_moves
        where tenant_id = $1 and table_name = 'sites' and record_id = $2 order by sequence`,
      [tenant, laterSite],
    )

    expect(rows.at(-1)).toEqual({ old_value: first, new_value: third })

    // The application moves a row through the trigger.
    await admin.query(
      `begin;
       set local role opengewerk_app;
       select set_config('app.tenant_id', '${tenant}', true);
       select set_config('app.user_id', 'lena', true);
       update sites set customer_id = '${first}' where id = '${laterSite}';
       commit;`,
    )

    expect(
      (
        await admin.query(
          `select old_value, new_value from key_moves
            where tenant_id = $1 and table_name = 'sites' and record_id = $2 order by sequence`,
          [tenant, laterSite],
        )
      ).rows.at(-1),
    ).toEqual({ old_value: third, new_value: first })

    // And writes no move itself.
    const application = await admin.connect()
    let refused = ''

    try {
      await application.query('begin')
      await application.query('set local role opengewerk_app')
      await application.query("select set_config('app.tenant_id', $1, true)", [tenant])
      await application.query(
        `insert into key_moves (tenant_id, table_name, record_id, field, old_value, new_value)
         values ($1, 'sites', $2, 'customer_id', $3, $4)`,
        [tenant, laterSite, third, first],
      )
    } catch (error) {
      refused = (error as Error).message
    } finally {
      await application.query('rollback')
      application.release()
    }

    expect(refused).toContain('permission denied')
  })
})
