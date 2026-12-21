import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0202 (#347), with and without a night somebody spent away. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0202_wage_supplements.sql'), 'utf8')
const migration = readFileSync(join(migrationsFolder, '0202_wage_supplements.sql'), 'utf8')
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
async function tableAfter(night: string | null): Promise<boolean> {
  const client = await admin.connect()

  try {
    await client.query('begin')

    if (night !== null) {
      await client.query(
        'insert into nights_away (tenant_id, person_id, night_of) values ($1, $2, $3)',
        [tenant, person, night],
      )
    }

    await client.query(rollback)

    const { rows } = await client.query<{ there: boolean }>(
      "select to_regclass('public.nights_away') is not null as there",
    )

    return rows[0]?.there ?? false
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the nights away', () => {
  it('takes the table where there is none', async () => {
    expect(await tableAfter(null)).toBe(false)
  })

  it('lets the migration run again after it, for the values of the enum stay', async () => {
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query(rollback)
      await client.query(migration)

      const { rows } = await client.query<{ there: boolean }>(
        "select to_regclass('public.nights_away') is not null as there",
      )

      expect(rows[0]?.there).toBe(true)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('stops while there is one, for nothing else says it', async () => {
    await expect(tableAfter('2026-11-10')).rejects.toThrow(/die Rücknahme von 0202 bricht ab/)
  })
})
