import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connect, resetToMigrated, rollbackTo } from './test-database.js'

/** The rollback of 0209 (#1349), with and without a tax on a service from the EU on its own day. */

const rollback = rollbackTo('0209_service_tax_day.sql')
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

/** Whether the column is left after the rollback, with an approved invoice, in a transaction thrown away. */
async function rolledBack(serviceTax: string) {
  const client = await admin.connect()

  try {
    await client.query('begin')
    // Whose the invoice is and what was booked is a matter of its keys.
    await client.query('set local session_replication_role = replica')
    await client.query(
      `insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts,
                                      particulars, net_cents, tax_cents, gross_cents, state, journal_entry_id, own_tax_entry_id,
                                      service_tax_entry_id)
         values ($1, gen_random_uuid(), 'F-1', 'F-1', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, 'approved',
                 gen_random_uuid(), gen_random_uuid(), ${serviceTax})`,
      [tenant],
    )
    await client.query(rollback)

    const { rowCount } = await client.query(
      "select 1 from information_schema.columns where table_name = 'incoming_invoices' and column_name = 'service_tax_entry_id'",
    )

    return rowCount
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the tax on a service on its own day', () => {
  it('takes the column where no invoice has one', async () => {
    expect(await rolledBack('null')).toBe(0)
  })

  it('stops while an invoice has one', async () => {
    await expect(rolledBack('gen_random_uuid()')).rejects.toThrow(/Rücknahme von 0209 bricht ab/)
  })
})
