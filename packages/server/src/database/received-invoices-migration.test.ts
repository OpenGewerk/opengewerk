import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0196 (#337), on a business with and without an invoice. */

const down = (name: string) => readFileSync(join(migrationsFolder, 'down', name), 'utf8')
const rollback = down('0196_received_invoices.sql')
// The invoices of #338 point at what came in, and the cash book of #1324 at
// their payments: both are taken back before it, the newest first.
const later = `${down('0200_supplier_cash.sql')}\n${down('0197_incoming_invoices.sql')}`
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query(
    `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ($1, 'office', 'Büro', '{payment.read,incoming_invoice.read,incoming_invoice.write}', false, false)`,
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
    await client.query(later)
    await client.query(rollback)

    const { rows } = await client.query<{ rights: string[]; left: string | null }>(
      `select rights, to_regclass('received_invoices')::text as left from tenant_roles where tenant_id = $1`,
      [tenant],
    )

    return rows
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the rollback of the received invoices', () => {
  it('takes the table and the rights where nothing came in', async () => {
    expect(await rolledBack('select 1')).toEqual([{ rights: ['payment.read'], left: null }])
  })

  it('stops while there is an invoice, which the business has to keep', async () => {
    const sha = 'a'.repeat(64)

    await expect(
      rolledBack(
        `insert into files (tenant_id, sha256, size_bytes, media_type) values ('${tenant}', '${sha}', 1, 'application/xml');
         insert into received_invoices (tenant_id, file_sha256, file_name, container, syntax, findings)
           values ('${tenant}', '${sha}', 'Rechnung.xml', 'xml', 'ubl', '[]');`,
      ),
    ).rejects.toThrow(/die Rücknahme von 0196 bricht ab/)
  })
})
