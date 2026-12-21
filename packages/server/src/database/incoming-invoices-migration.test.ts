import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0197 (#338), on a business with and without an invoice of a supplier. */

const down = (name: string) => readFileSync(join(migrationsFolder, 'down', name), 'utf8')
// The cash book of #1324 points at the payments, and is taken back before them.
const rollback = `${down('0200_supplier_cash.sql')}\n${down('0197_incoming_invoices.sql')}`
const tenant = newId<'tenant'>()
const supplier = newId<'supplier'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query('insert into suppliers (id, tenant_id, name) values ($1, $2, $3)', [
    supplier,
    tenant,
    'Großhandel Müller',
  ])
  await admin.query(
    `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ($1, 'owner', 'Inhaber', '{incoming_invoice.read,incoming_invoice.approve}', true, true)`,
    [tenant],
  )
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

    const { rows } = await client.query<{ rights: string[]; left: number }>(
      `select rights,
              (select count(*)::int from pg_class where relname like 'incoming\\_%' and relkind = 'r') as left
         from tenant_roles where tenant_id = $1`,
      [tenant],
    )

    return rows
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the invoices of suppliers', () => {
  it('takes the tables and the right to approve where none was entered', async () => {
    expect(await rolledBack('select 1')).toEqual([{ rights: ['incoming_invoice.read'], left: 0 }])
  })

  it('stops while there is an invoice, also one turned down', async () => {
    await expect(
      rolledBack(
        `insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on,
           received_on, discounts, particulars, net_cents, tax_cents, gross_cents, state, reason)
         values ('${tenant}', '${supplier}', 'R-1', 'R-1', false, '2026-12-01', '2026-12-02', '[]', '{}', 100, 19, 119,
           'rejected', 'Doppelt')`,
      ),
    ).rejects.toThrow(/die Rücknahme von 0197 bricht ab/)
  })
})
