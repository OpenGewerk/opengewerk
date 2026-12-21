import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0198 (#342), on a business with and without a VAT return it handed in. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0198_vat_returns.sql'), 'utf8')
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query('insert into journal_periods (tenant_id, year, month) values ($1, 2026, 9)', [
    tenant,
  ])
})

afterAll(async () => {
  await admin.end()
})

/** What the rollback leaves, run in a transaction thrown away afterwards. */
async function rolledBack(before: string) {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query(before)
    await client.query(rollback)

    const { rows } = await client.query<{ returns: string | null; closed: number }>(
      `select to_regclass('vat_returns')::text as returns,
              (select count(*)::int from journal_periods where tenant_id = $1) as closed`,
      [tenant],
    )

    return rows
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the VAT returns', () => {
  it('takes the table where none was handed in, and leaves the months closed', async () => {
    expect(await rolledBack('select 1')).toEqual([{ returns: null, closed: 1 }])
  })

  it('stops while there is one, for nothing else says what the tax office was told', async () => {
    await expect(
      rolledBack(
        `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
           values ('${tenant}', 2026, 9, 1, '2026-10-09', 0, '{}')`,
      ),
    ).rejects.toThrow(/die Rücknahme von 0198 bricht ab/)
  })
})
