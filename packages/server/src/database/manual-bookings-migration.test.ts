import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder } from './migrations.js'
import { connect, resetToMigrated } from './test-database.js'

/** The rollback of 0199 (#341), with and without a booking by hand in the journal. */

const rollback = readFileSync(join(migrationsFolder, 'down', '0199_manual_bookings.sql'), 'utf8')
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [tenant])
})

afterAll(async () => {
  await admin.end()
})

/** Writes a booking of a kind, after the rollback or before it, in a transaction thrown away. */
async function written(kind: string, order: 'before' | 'after') {
  const client = await admin.connect()
  const write = async () => {
    const entry = newId<'journal-entry'>()

    await client.query(
      `insert into journal_entries (id, tenant_id, chart, kind, booked_on, document_date, text)
         values ($1, $2, 'skr03', $3, '2026-11-30', '2026-11-30', 'Löhne')`,
      [entry, tenant, kind],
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

describe('the rollback of the bookings by hand', () => {
  it('takes the kind where there is none, and leaves the others', async () => {
    await expect(written('manual', 'after')).rejects.toMatchObject({
      constraint: 'journal_entries_kind_known',
    })
    await expect(written('opening', 'after')).resolves.toBeUndefined()
  })

  it('stops while there is one, for the journal loses no booking', async () => {
    await expect(written('manual', 'before')).rejects.toThrow(/die Rücknahme von 0199 bricht ab/)
  })
})
