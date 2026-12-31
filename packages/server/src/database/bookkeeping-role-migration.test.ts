import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { roles } from '@opengewerk/domain'
import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder, runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0187 with the businesses of a release before it (#325), tested
 * the way an installation goes through it: a database on 0186 with one
 * business that has its three roles and one that has none yet, then the
 * migrations of this release.
 */

/** The first 187 migrations, 0000 to 0186: the last release before the role. */
const beforeRole = 187

const withRoles = newId<'tenant'>()
const withoutRoles = newId<'tenant'>()

let admin: Pool
let folder: string

const rollback = readFileSync(join(migrationsFolder, 'down', '0187_bookkeeping_role.sql'), 'utf8')

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeRole)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The rows as that release wrote them, past the triggers that would want a
  // log: the migration reads only these columns. The second business is one
  // the release created after its migrations ran and before its start wrote
  // its roles.
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${withRoles}', 'Elektro Nord GmbH'), ('${withoutRoles}', 'Elektro Spät GmbH');
     insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ('${withRoles}', 'owner', 'Inhaber', '{journal.read}', true, true),
              ('${withRoles}', 'office', 'Büro', '{payment.read}', false, false),
              ('${withRoles}', 'technician', 'Monteur', '{job.read}', false, false);
     insert into memberships (tenant_id, user_id, roles) values ('${withRoles}', 'lena', '{owner}');
     commit;`,
  )
  await runMigrations(ownerDatabaseUrl())
}, 120_000)

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin?.end()
})

interface RoleRow {
  readonly key: string
  readonly label: string
  readonly rights: string[]
  readonly leads: boolean
  readonly second_factor: boolean
}

async function rolesOf(tenantId: string): Promise<RoleRow[]> {
  const { rows } = await admin.query<RoleRow>(
    `select key, label, rights, leads, second_factor from tenant_roles
      where tenant_id = $1 order by id`,
    [tenantId],
  )

  return rows
}

/** Runs the rollback in a transaction thrown away afterwards, with `before` first. */
async function rolledBack(before: string): Promise<{ error: string | null; keys: string[] }> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query(before)

    const error = await client.query(rollback).then(
      () => null,
      (failure: unknown) => (failure instanceof Error ? failure.message : String(failure)),
    )

    if (error !== null) {
      return { error, keys: [] }
    }

    const { rows } = await client.query<{ key: string }>(
      'select key from tenant_roles where tenant_id = $1 order by id',
      [withRoles],
    )

    return { error: null, keys: rows.map((row) => row.key) }
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the businesses from before 0187', () => {
  it('get Buchhaltung with the rights and the second factor the code gives it', async () => {
    const rows = await rolesOf(withRoles)

    // The tax adviser came with 0207 (#326), the auditor with 0215 (#345).
    expect(rows.map((row) => row.key)).toEqual([
      'owner',
      'office',
      'technician',
      'bookkeeping',
      'tax_adviser',
      'tax_auditor',
    ])

    const added = rows.find((row) => row.key === 'bookkeeping')

    expect({ ...added, rights: [...(added?.rights ?? [])].sort() }).toEqual({
      key: 'bookkeeping',
      label: roles.bookkeeping.label,
      rights: [...roles.bookkeeping.permissions].sort(),
      leads: false,
      second_factor: true,
    })
  })

  it('keep the rows they had as they were, but for what a later migration adds', async () => {
    const rows = await rolesOf(withRoles)
    // 0196 gives the invoices others write to whoever handles them (#337), and
    // 0197 their approval to the owner (#338); 0207 the questions about a
    // document to whoever works with the books (#326), and 0219 the tax firm to
    // the owner (#351).
    const incoming = ['incoming_invoice.read', 'incoming_invoice.write']

    expect(rows.slice(0, 3).map(({ key, rights }) => ({ key, rights }))).toEqual([
      {
        key: 'owner',
        rights: [
          'journal.read',
          ...incoming,
          'incoming_invoice.approve',
          'inquiry.write',
          'tax_audit.manage',
          'tax_audit.read',
          'tax_firm.manage',
        ],
      },
      { key: 'office', rights: ['payment.read', ...incoming, 'inquiry.write'] },
      { key: 'technician', rights: ['job.read'] },
    ])
  })

  it('leave a business without any role to the start, which writes all of them', async () => {
    // One row here would tell `completeRoles` that the business has its
    // roles, and it would never get the other three.
    expect(await rolesOf(withoutRoles)).toEqual([])
  })

  it('write the role in the log of the business as something the migration did', async () => {
    const { rows } = await admin.query<{ reason: string | null }>(
      `select distinct reason from audit_entries
        where tenant_id = $1 and table_name = 'tenant_roles' and operation = 'insert'`,
      [withRoles],
    )

    expect(rows).toEqual([{ reason: 'migration' }])
  })

  it('keep FORCE where it was', async () => {
    const { rows } = await admin.query<{ relname: string }>(
      `select relname from pg_class
        where relname in ('tenants', 'tenant_roles', 'memberships', 'invitations')
          and not relforcerowsecurity`,
    )

    expect(rows).toEqual([])
  })
})

describe('the rollback of 0187', () => {
  it('takes the role from every business while nobody holds it', async () => {
    expect(await rolledBack('select 1')).toEqual({
      error: null,
      keys: ['owner', 'office', 'technician', 'tax_adviser', 'tax_auditor'],
    })
  })

  it('stops while an account holds the role', async () => {
    const { error } = await rolledBack(
      `set local session_replication_role = replica;
       insert into memberships (tenant_id, user_id, roles) values ('${withRoles}', 'berta', '{office,bookkeeping}');
       set local session_replication_role = origin;`,
    )

    expect(error).toContain('Die Rücknahme von 0187 bricht deshalb ab')
  })

  it('stops while an open invitation names the role, and not for one that is spent', async () => {
    const invite = (state: string) =>
      `set local session_replication_role = replica;
       insert into invitations (tenant_id, email, name, roles, token_hash, expires_at, invited_by${state === 'open' ? '' : ', revoked_at'})
         values ('${withRoles}', 'carla@example.org', 'Carla', '{bookkeeping}', '${newId()}', now() + interval '1 day', 'lena'${state === 'open' ? '' : ', now()'});
       set local session_replication_role = origin;`

    expect((await rolledBack(invite('open'))).error).toContain(
      'Die Rücknahme von 0187 bricht deshalb ab',
    )
    expect((await rolledBack(invite('revoked'))).error).toBeNull()
  })
})
