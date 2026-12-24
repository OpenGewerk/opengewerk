import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0206 (#1329), with and without an account summed up. */

const rollback = readFileSync(
  join(migrationsFolder, 'down', '0206_time_account_carries.sql'),
  'utf8',
)
const tenant = newId<'tenant'>()
const person = newId<'person'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query('insert into people (tenant_id, id, name) values ($1, $2, $3)', [
    tenant,
    person,
    'Jonas Brandt',
  ])
})

afterAll(async () => {
  await admin.end()
})

/** Whether the table is still there after the rollback, in a transaction thrown away. */
async function tableAfter(summedUp: boolean): Promise<boolean> {
  const client = await admin.connect()

  try {
    await client.query('begin')

    if (summedUp) {
      await client.query(
        `insert into time_account_carries (tenant_id, person_id, through_day, balance_minutes)
           values ($1, $2, '2025-11-30', 60)`,
        [tenant, person],
      )
    }

    await client.query(rollback)

    const { rows } = await client.query<{ there: boolean }>(
      "select to_regclass('public.time_account_carries') is not null as there",
    )

    return rows[0]?.there ?? false
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the accounts summed up', () => {
  it('takes the table where there is none', async () => {
    expect(await tableAfter(false)).toBe(false)
  })

  it('stops while there is one, for the days before it may be gone', async () => {
    await expect(tableAfter(true)).rejects.toThrow(/die Rücknahme von 0206 bricht ab/)
  })
})
