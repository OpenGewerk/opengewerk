import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0201 (#1325), with and without a purchase in the EU among the invoices. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0201_eu_purchases.sql'), 'utf8')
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

/** Writes a part of an invoice with a tax, after the rollback or before it, in a transaction thrown away. */
async function written(tax: string, order: 'before' | 'after') {
  const client = await admin.connect()
  const write = async () => {
    // The invoice it belongs to is a matter of its key, which the rollback leaves.
    await client.query('set local session_replication_role = replica')
    await client.query(
      `insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents)
         values ($1, $2, 1, '3425', $3, 10000, 0)`,
      [tenant, newId<'incoming-invoice'>(), tax],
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

describe('the rollback of the purchases in the EU', () => {
  it('takes their taxes where there is none, and leaves the others', async () => {
    for (const tax of ['eu_standard', 'eu_reduced', 'eu_zero', 'eu_service']) {
      await expect(written(tax, 'after')).rejects.toMatchObject({
        constraint: 'incoming_invoice_positions_tax_known',
      })
    }

    await expect(written('reverse_charge', 'after')).resolves.toBeUndefined()
  })

  it.each(['eu_standard', 'eu_reduced', 'eu_zero', 'eu_service'])(
    'stops while there is %s',
    async (tax) => {
      await expect(written(tax, 'before')).rejects.toThrow(/Rücknahme von 0201 bricht ab/)
    },
  )
})
