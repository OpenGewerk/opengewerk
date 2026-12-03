import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0173 with the conflicts of the sync that deletions before it left
 * standing (GHSA-6c73-4mm5-wv3m), tested the way an installation goes through
 * it: a database on 0172 with conflicts about rows a deletion under the
 * concept emptied and about others, then the migrations of this release. The
 * change log says which rows a deletion emptied: it blacked out their values
 * with the reason of its kind.
 */

/** The migrations up to 0172, the last before the correction. */
const beforeCorrection = 173

const tenant = newId<'tenant'>()
const other = newId<'tenant'>()
const erased = newId<'customer'>()
const erasedJob = newId<'job'>()
const blackedOut = newId<'customer'>()
const untouched = newId<'customer'>()

const aboutErased = newId()
const aboutErasedJob = newId()
const aboutBlackedOut = newId()
const aboutUntouched = newId()
const otherTable = newId()
const otherTenant = newId()

const customerReason =
  'Gelöscht nach dem Löschkonzept: ein Kunde, mit dem nichts mehr läuft, oder einer, der um das Löschen gebeten hat.'

let admin: Pool
let folder: string

/** An entry of the change log about a row, blacked out with a reason where one is given. */
function entry(table: string, recordId: string, reason: string | null): string {
  const id = newId()
  const redaction =
    reason === null
      ? ''
      : `insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
           values ('${tenant}', '${id}', 'new', '${reason}', 'lena');`

  return `insert into audit_entries (id, tenant_id, change_id, table_name, record_id, operation, field,
            new_value, sequence, hash, database_role)
          values ('${id}', '${tenant}', uuidv7(), '${table}', '${recordId}', 'insert', 'name',
            '"Familie Berg"', nextval('audit_test_sequence'), 'hash', 'opengewerk_app');
          ${redaction}`
}

/** A conflict about a row, with the name of the family in what it keeps. */
function conflict(
  id: string,
  tenantId: string,
  entity: string,
  recordId: string,
  resolved = false,
): string {
  return `insert into sync_conflicts (id, tenant_id, operation_id, entity, record_id, reason, fields,
            wanted, seen, found, device_id, user_id, recorded_at, resolved_at)
          values ('${id}', '${tenantId}', uuidv7(), '${entity}', '${recordId}', 'changed_elsewhere', '{name}',
            '{"name":"Familie Berg neu"}', '{"name":"Familie Berg"}', '{"name":"Familie Berg, Birkenweg 7"}',
            'telefon-tom', 'tom', now(), ${resolved ? 'now()' : 'null'});`
}

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeCorrection)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The rows as that release left them, past the triggers that would want a
  // chain and a person who leads: the migration reads only these columns.
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     create temporary sequence audit_test_sequence;
     insert into tenants (id, name) values ('${tenant}', 'Elektro Nord GmbH'), ('${other}', 'Elektro Süd GmbH');
     ${entry('customers', erased, customerReason)}
     ${entry('jobs', erasedJob, customerReason)}
     -- A value blacked out by hand: its record keeps its values.
     ${entry('customers', blackedOut, 'Auskunft der Person')}
     ${entry('customers', untouched, null)}
     ${conflict(aboutErased, tenant, 'customers', erased)}
     ${conflict(aboutErasedJob, tenant, 'jobs', erasedJob, true)}
     ${conflict(aboutBlackedOut, tenant, 'customers', blackedOut)}
     ${conflict(aboutUntouched, tenant, 'customers', untouched)}
     -- The key of an emptied row under another table, and in another business.
     ${conflict(otherTable, tenant, 'jobs', erased)}
     ${conflict(otherTenant, other, 'customers', erased)}
     commit;`,
  )
  await runMigrations(ownerDatabaseUrl())
}, 120_000)

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin?.end()
})

/** What each conflict keeps, by its id. */
async function conflicts(): Promise<Record<string, { fields: string[]; kept: string }>> {
  const { rows } = await admin.query<{
    id: string
    fields: string[]
    wanted: unknown
    seen: unknown
    found: unknown
  }>('select id, fields, wanted, seen, found from sync_conflicts')

  return Object.fromEntries(
    rows.map((row) => [
      row.id,
      { fields: row.fields, kept: JSON.stringify([row.wanted, row.seen, row.found]) },
    ]),
  )
}

describe('the conflicts of deletions before 0173 (GHSA-6c73-4mm5-wv3m)', () => {
  it('are emptied where a deletion emptied their record, open or resolved', async () => {
    const after = await conflicts()

    expect(after[aboutErased]).toEqual({ fields: [], kept: '[{},{},{}]' })
    expect(after[aboutErasedJob]).toEqual({ fields: [], kept: '[{},{},{}]' })
  })

  it('stay where a value was blacked out by hand or nothing was, and under another table or business', async () => {
    const after = await conflicts()

    for (const id of [aboutBlackedOut, aboutUntouched, otherTable, otherTenant]) {
      expect(after[id]?.fields).toEqual(['name'])
      expect(after[id]?.kept).toContain('Familie Berg, Birkenweg 7')
    }
  })

  it('stand under FORCE again afterwards', async () => {
    const { rows } = await admin.query<{ relname: string; relforcerowsecurity: boolean }>(
      `select relname, relforcerowsecurity from pg_class
        where relname in ('sync_conflicts', 'audit_entries', 'audit_redactions') order by relname`,
    )

    expect(rows).toEqual([
      { relname: 'audit_entries', relforcerowsecurity: true },
      { relname: 'audit_redactions', relforcerowsecurity: true },
      { relname: 'sync_conflicts', relforcerowsecurity: true },
    ])
  })
})
