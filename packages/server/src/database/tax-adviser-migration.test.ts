import { rmSync } from 'node:fs'

import { roles } from '@opengewerk/domain'
import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import {
  connect,
  migrationsFolderUpTo,
  ownerDatabaseUrl,
  resetSchema,
  rollbackTo,
} from './test-database.js'

/** The tax adviser (#326) in the businesses from before 0207, and its way back. */

const business = newId<'tenant'>()
const unstarted = newId<'tenant'>()

const rollback = rollbackTo('0207_tax_adviser.sql')

let admin: Pool
let folder: string

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(206)
  await runMigrations(ownerDatabaseUrl(), folder)
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${business}', 'Elektro Nord GmbH'), ('${unstarted}', 'Elektro Spät GmbH');
     insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ('${business}', 'owner', 'Inhaber', '{journal.read}', true, true),
              ('${business}', 'office', 'Büro', '{payment.read}', false, false),
              ('${business}', 'technician', 'Monteur', '{job.read}', false, false),
              ('${business}', 'bookkeeping', 'Buchhaltung', '{journal.read}', false, true);
     commit;`,
  )
  await runMigrations(ownerDatabaseUrl())
}, 120_000)

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin?.end()
})

async function rolesOf(tenantId: string) {
  const { rows } = await admin.query<{ key: string; rights: string[]; second_factor: boolean }>(
    'select key, rights, second_factor from tenant_roles where tenant_id = $1 order by id',
    [tenantId],
  )

  return rows
}

/** The keys left after the rollback, with `before` first, in a transaction thrown away. */
async function rolledBack(before: string): Promise<string[]> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query(before)
    await client.query(rollback)

    const { rows } = await client.query<{ key: string; rights: string[] }>(
      'select key, rights from tenant_roles where tenant_id = $1 order by id',
      [business],
    )

    return rows.map(({ key, rights }) => `${key}: ${rights.join(', ')}`)
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the businesses from before 0207', () => {
  it('get the tax adviser as the code has it, and the questions for whoever answers them', async () => {
    const found = await rolesOf(business)
    const adviser = found.find((each) => each.key === 'tax_adviser')

    expect([adviser?.second_factor, [...(adviser?.rights ?? [])].sort()]).toEqual([
      true,
      [...roles.tax_adviser.permissions].sort(),
    ])
    expect(
      found.filter((each) => each.rights.includes('inquiry.write')).map((each) => each.key),
    ).toEqual(['owner', 'office', 'bookkeeping', 'tax_adviser'])
    // The start of the server writes all of them for a business without any.
    expect(await rolesOf(unstarted)).toEqual([])
  })
})

describe('the rollback of 0207', () => {
  it('leaves the roles as they were', async () => {
    expect(await rolledBack('select 1')).toEqual([
      'owner: journal.read',
      'office: payment.read',
      'technician: job.read',
      'bookkeeping: journal.read',
    ])
  })

  it('stops while somebody has the role, or while there is a question', async () => {
    const past = (statement: string) =>
      `set local session_replication_role = replica; ${statement}; set local session_replication_role = origin;`

    await expect(
      rolledBack(
        past(
          `insert into memberships (tenant_id, user_id, roles) values ('${business}', 'karla', '{tax_adviser}')`,
        ),
      ),
    ).rejects.toThrow(/die Rücknahme von 0207 bricht ab/)
    await expect(
      rolledBack(
        past(
          `insert into invitations (tenant_id, email, name, roles, token_hash, expires_at, invited_by)
             values ('${business}', 'karla@example.org', 'Karla', '{tax_adviser}', '${newId()}', now() + interval '1 day', 'lena')`,
        ),
      ),
    ).rejects.toThrow(/offene Einladungen mit der Rolle Steuerberater/)
    await expect(
      rolledBack(
        past(
          `insert into inquiries (tenant_id, document_id, body, created_by) values ('${business}', gen_random_uuid(), 'Wofür?', 'karla')`,
        ),
      ),
    ).rejects.toThrow(/Sie stehen nirgends sonst; die Rücknahme von 0207 bricht ab/)
  })
})
