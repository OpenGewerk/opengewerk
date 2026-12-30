import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0204 (#333), with a statement of a bank, with one that has a transaction, and without. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0204_bank.sql'), 'utf8')
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
})

afterAll(async () => {
  await admin.end()
})

/** The tables of the bank still there after the rollback, in a transaction thrown away. */
async function tablesAfter(read: 'nothing' | 'empty statement' | 'transaction'): Promise<string[]> {
  const client = await admin.connect()

  try {
    await client.query('begin')

    if (read !== 'nothing') {
      await client.query(
        `with account as (insert into bank_accounts (tenant_id, name, iban) values ($1, 'Konto', 'DE02120300000000202051') returning id),
              file as (insert into files (tenant_id, sha256, size_bytes, media_type) values ($1, repeat('a', 64), 1, 'application/xml') returning sha256),
              statement as (insert into bank_statements (tenant_id, file_sha256, file_name, made_on) select $1, sha256, 'auszug.xml', current_date from file returning id)
         select account.id as account, statement.id as statement from account, statement`,
        [tenant],
      )
    }

    if (read === 'transaction') {
      await client.query(
        `insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, purpose)
           select $1, (select id from bank_accounts), (select id from bank_statements), 'k', '2026-11-01', 100, ''`,
        [tenant],
      )
    }

    await client.query(rollback)

    const { rows } = await client.query<{ name: string }>(
      "select tablename as name from pg_tables where schemaname = 'public' and tablename like 'bank\\_%' order by 1",
    )

    return rows.map((row) => row.name)
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the bank', () => {
  it('takes every table where no statement was read', async () => {
    expect(await tablesAfter('nothing')).toEqual([])
  })

  it('stops while there is a statement, for it belongs to the books', async () => {
    for (const read of ['transaction', 'empty statement'] as const) {
      await expect(tablesAfter(read)).rejects.toThrow(/die Rücknahme von 0204 bricht ab/)
    }
  })
})
