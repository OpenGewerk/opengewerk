import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** What 0212 (#1473) holds of the tax on imports, and its rollback with and without one. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0212_import_vat.sql'), 'utf8')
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

/** Writes a part of an invoice and runs the rollback, in this order, in a transaction thrown away. */
async function run(...steps: readonly ('rollback' | readonly [string, number, number])[]) {
  const client = await admin.connect()

  try {
    await client.query('begin')

    for (const step of steps) {
      if (step === 'rollback') {
        await client.query(rollback)
        continue
      }

      // The invoice it belongs to is a matter of its key, which the rollback leaves.
      await client.query('set local session_replication_role = replica')
      await client.query(
        `insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents)
           values ($1, $2, 1, '3100', $3, $4, $5)`,
        [tenant, newId<'incoming-invoice'>(), ...step],
      )
    }
  } finally {
    await client.query('rollback')
    client.release()
  }
}

describe('the tax on imports in the database', () => {
  it('stands alone, and every other part has its net amount', async () => {
    await expect(run(['import', 0, 100])).resolves.toBeUndefined()

    for (const refused of [
      ['import', 100, 19],
      ['import', 0, 0],
      ['standard', 0, 19],
      ['none', 100, 19],
    ] as const) {
      await expect(run(refused), refused.join(' ')).rejects.toMatchObject({
        constraint: 'incoming_invoice_positions_amounts',
      })
    }
  })

  it('is taken back where there is none, and stops where there is one', async () => {
    // Amounts the older condition takes, so that it is the tax that is refused.
    await expect(run('rollback', ['import', 100, 0])).rejects.toMatchObject({
      constraint: 'incoming_invoice_positions_tax_known',
    })
    await expect(run('rollback', ['standard', 0, 19])).rejects.toMatchObject({
      constraint: 'incoming_invoice_positions_amounts',
    })
    await expect(run('rollback', ['standard', 100, 19])).resolves.toBeUndefined()
    await expect(run(['import', 0, 100], 'rollback')).rejects.toThrow(
      /Rücknahme von 0212 bricht ab/,
    )
  })
})
