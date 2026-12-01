import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0167 with the payments a release before it left (#327), tested
 * the way an installation goes through it: a database on 0166 with its rows,
 * then the migrations of this release.
 *
 * Before #327 the office could record a payment on a progress invoice after a
 * final invoice had taken that one off. The final invoice took off what had
 * come in until it was issued and asks for the rest itself: on the progress
 * invoice such a payment would book its tax or revenue a second time, and on
 * the final invoice it could be more than that asks. So it becomes credit of
 * the customer, which the office sets off against the final invoice.
 */

/** The migrations up to 0166, the last of the release before #327. */
const beforeOpenItems = 167

const tenant = newId<'tenant'>()
const customer = newId<'customer'>()
const progress = newId<'document'>()
const final = newId<'document'>()
const before = newId<'payment'>()
const after = newId<'payment'>()

let admin: Pool
let folder: string

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeOpenItems)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The rows as that release wrote them, past the triggers that would want
  // a document with lines and totals: the migration reads only these columns.
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${tenant}', 'Elektro Nord GmbH');
     insert into customers (id, tenant_id, kind, name) values ('${customer}', '${tenant}', 'private', 'Familie Berg');
     insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
       values ('${progress}', '${tenant}', '${customer}', 'progress_invoice', 'issued', 'AR-2026-0001', '2026-10-01'),
              ('${final}', '${tenant}', '${customer}', 'final_invoice', 'issued', 'RE-2026-0002', '2026-10-20');
     insert into document_snapshots (tenant_id, document_id, content, created_at)
       values ('${tenant}', '${final}', '{"deductions": [{"number": "AR-2026-0001"}]}', '2026-10-20T10:00:00Z');
     insert into payments (id, tenant_id, document_id, amount_cents, received_on, created_at)
       values ('${before}', '${tenant}', '${progress}', 20000, '2026-10-10', '2026-10-10T09:00:00Z'),
              ('${after}', '${tenant}', '${progress}', 50000, '2026-10-25', '2026-10-25T09:00:00Z');
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin.end()
})

describe('a payment from before #327 on a progress invoice', () => {
  it('stays there when it came in before the final invoice took the invoice off', async () => {
    const { rows } = await admin.query<{ document_id: string }>(
      'select document_id from payment_allocations where payment_id = $1',
      [before],
    )

    expect(rows).toEqual([{ document_id: progress }])
  })

  it('is credit of the customer when it was recorded after the final invoice took that off', async () => {
    const { rows } = await admin.query<{ customer_id: string; allocations: number }>(
      `select p.customer_id,
              (select count(*)::int from payment_allocations a where a.payment_id = p.id) as allocations
         from payments p where p.id = $1`,
      [after],
    )

    expect(rows).toEqual([{ customer_id: customer, allocations: 0 }])
  })
})
