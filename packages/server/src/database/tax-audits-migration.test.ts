import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0215 (#345), with and without an audit and somebody who audits. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0215_tax_audits.sql'), 'utf8')
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query(
    `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor) values
       ($1, 'owner', 'Inhaber', '{journal.read,tax_audit.manage,tax_audit.read}', true, true),
       ($1, 'bookkeeping', 'Buchhaltung', '{journal.read,tax_audit.manage}', false, true),
       ($1, 'tax_auditor', 'Betriebsprüfung', '{tax_audit.read}', false, true)`,
    [tenant],
  )
})

afterAll(async () => {
  await admin.end()
})

/** The roles left after the rollback, with `before` first, in a transaction thrown away. */
async function rolledBack(before: string): Promise<string[]> {
  const client = await admin.connect()

  try {
    await client.query(`begin; set local session_replication_role = replica; ${before};
      set local session_replication_role = origin;`)
    await client.query(rollback)

    const { rows } = await client.query<{ key: string; rights: string[] }>(
      'select key, rights from tenant_roles where tenant_id = $1 order by id',
      [tenant],
    )

    return rows.map(({ key, rights }) => `${key}: ${rights.join(', ')}`)
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the tax audits', () => {
  it('takes the role and the two rights', async () => {
    expect(await rolledBack('select 1')).toEqual([
      'owner: journal.read',
      'bookkeeping: journal.read',
    ])
  })

  it('stops while somebody has the role or an open invitation to it, and while there is an audit', async () => {
    await expect(
      rolledBack(
        `insert into memberships (tenant_id, user_id, roles) values ('${tenant}', 'paul', '{tax_auditor}')`,
      ),
    ).rejects.toThrow(/mit der Rolle Betriebsprüfung; die Rücknahme von 0215 bricht ab/)
    await expect(
      rolledBack(
        `insert into invitations (tenant_id, email, name, roles, token_hash, expires_at, invited_by)
           values ('${tenant}', 'paul@finanzamt.example', 'Paul', '{tax_auditor}', '${newId()}', now() + interval '1 day', 'lena')`,
      ),
    ).rejects.toThrow(/offene Einladungen mit der Rolle Betriebsprüfung/)
    await expect(
      rolledBack(
        `insert into tax_audits (tenant_id, from_day, until_day, open_until, created_by)
           values ('${tenant}', '2024-01-01', '2024-12-31', '2026-12-31', 'lena')`,
      ),
    ).rejects.toThrow(/Es gibt Betriebsprüfungen/)
  })
})
