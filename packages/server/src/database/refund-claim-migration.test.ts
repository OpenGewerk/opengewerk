import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connect, resetToMigrated, rollbackTo } from './test-database.js'

/** The rollback of 0214 (#1319), with and without a claim out of a refund in the journal. */

const rollback = rollbackTo('0214_refund_claim.sql')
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

/** Writes a booking of a kind, after the rollback or before it, in a transaction thrown away. */
async function written(kind: string, order: 'before' | 'after') {
  const client = await admin.connect()
  const write = async () => {
    // The payment and the refund it names are a matter of their keys.
    await client.query('set local session_replication_role = replica')
    await client.query(
      `insert into journal_entries (tenant_id, chart, year, number, kind, booked_on, document_date, text, payment_id, allocation_id)
         values ($1, 'skr03', 2026, 1, $2, '2026-12-20', '2026-12-20', 'Forderung', $3, $4)`,
      [tenant, kind, newId<'payment'>(), newId<'payment-allocation'>()],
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

describe('the rollback of the claims out of refunds', () => {
  it('takes the kind where there is none, and leaves the others', async () => {
    await expect(written('claim', 'after')).rejects.toMatchObject({
      constraint: 'journal_entries_kind_known',
    })
    await expect(written('regular', 'after')).resolves.toBeUndefined()
  })

  it('stops while there is one, for the journal loses no booking', async () => {
    await expect(written('claim', 'before')).rejects.toThrow(/die Rücknahme von 0214 bricht ab/)
  })
})
