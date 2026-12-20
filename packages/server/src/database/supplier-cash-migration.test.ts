import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0200 (#1324), with and without a payment out of the cash in the book. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0200_supplier_cash.sql'), 'utf8')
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

/** Writes a line of a kind, after the rollback or before it, in a transaction thrown away. */
async function written(kind: string, order: 'before' | 'after') {
  const client = await admin.connect()
  const write = async () => {
    const payment = newId<'incoming-payment'>()

    // The payment it names is a matter of its key, which the rollback takes as well.
    await client.query('set local session_replication_role = replica')
    await client.query(
      `insert into cash_entries (tenant_id, number, kind, "on", amount_cents${order === 'before' ? ', incoming_payment_id' : ''})
         values ($1, 1, $2, '2026-11-30', 500${order === 'before' ? `, '${payment}'` : ''})`,
      [tenant, kind],
    )
  }

  try {
    await client.query('begin')

    if (order === 'before') {
      await write()
    }

    await client.query(rollback)

    if (order === 'after') {
      await write()
    }
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the payments out of the cash', () => {
  it('takes the kind where there is none, and leaves the others', async () => {
    await expect(written('supplier', 'after')).rejects.toMatchObject({
      // Either names the kinds, and which one is asked first is up to the database.
      constraint: expect.stringMatching(/^cash_entries_(kind_known|direction)$/) as unknown,
    })
    await expect(written('contribution', 'after')).resolves.toBeUndefined()
  })

  it('stops while there is one, for the cash book loses no line', async () => {
    await expect(written('supplier', 'before')).rejects.toThrow(/die Rücknahme von 0200 bricht ab/)
  })
})
