import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0203 (#348), with and without overtime paid out. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0203_payroll.sql'), 'utf8')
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
async function tableAfter(
  there: 'nothing' | 'a payout' | 'a payout taken back' | 'a month that went out',
): Promise<boolean> {
  const client = await admin.connect()

  try {
    await client.query('begin')

    if (there === 'a payout' || there === 'a payout taken back') {
      await client.query(
        "insert into overtime_payouts (tenant_id, person_id, month, minutes) values ($1, $2, '2026-11-01', $3)",
        [tenant, person, there === 'a payout' ? 60 : 0],
      )
    }

    if (there === 'a month that went out') {
      await client.query(
        "insert into payroll_exports (tenant_id, month, settings) values ($1, '2026-11-01', '{}')",
        [tenant],
      )
    }

    await client.query(rollback)

    // Any of the five that stayed would hold what went to the payroll.
    const { rows } = await client.query<{ there: boolean }>(
      `select bool_or(to_regclass(name) is not null) as there
         from unnest(array['public.payroll_settings', 'public.payroll_people', 'public.overtime_payouts',
                           'public.payroll_exports', 'public.payroll_lines']) name`,
    )

    return rows[0]?.there ?? false
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the payroll', () => {
  it('takes the tables where no month went out, and nothing is paid out any more', async () => {
    expect(await tableAfter('nothing')).toBe(false)
    expect(await tableAfter('a payout taken back')).toBe(false)
  })

  it.each(['a payout', 'a month that went out'] as const)(
    'stops while there is %s, for nothing else says what was paid',
    async (there) => {
      await expect(tableAfter(there)).rejects.toThrow(/die Rücknahme von 0203 bricht ab/)
    },
  )
})
