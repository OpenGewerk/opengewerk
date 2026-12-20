import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0193 (#1291), with and without a line of the cash book that names its customer. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0193_named_customers.sql'), 'utf8')
const tenant = newId<'tenant'>()
const customer = newId<'customer'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query(
    "insert into customers (tenant_id, id, kind, name) values ($1, $2, 'private', 'Familie Berg')",
    [tenant, customer],
  )
})

afterAll(async () => {
  await admin.end()
})

/** Whether the column is still there after the rollback, in a transaction thrown away. */
async function columnAfter(named: boolean): Promise<boolean> {
  const client = await admin.connect()

  try {
    await client.query('begin; set local session_replication_role = replica')
    await client.query(
      `insert into cash_entries (tenant_id, number, kind, "on", amount_cents, text, tax, customer_id, created_by)
         values ($1, 1, 'receipt', '2026-11-03', 5000, 'Anzahlung', 'tax_free', $2, 'lena')`,
      [tenant, named ? customer : null],
    )
    await client.query('set local session_replication_role = origin')
    // As the owner of the tables, like on an instance: under FORCE he would
    // see no line, and the superuser of the tests sees them all.
    await client.query('set local role opengewerk_owner')
    await client.query(rollback)

    const { rowCount } = await client.query(
      "select 1 from information_schema.columns where table_name = 'cash_entries' and column_name = 'customer_id'",
    )

    return rowCount === 1
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the customers named in the books', () => {
  it('takes the column where no line of the cash book uses it', async () => {
    expect(await columnAfter(false)).toBe(false)
  })

  it('stops while one does, for the version before would not count it as a contact', async () => {
    await expect(columnAfter(true)).rejects.toThrow(/die Rücknahme von 0193 bricht ab/)
  })
})
