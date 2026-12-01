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
 * come in on it by then and asks for the rest itself: whole on the progress
 * invoice such a payment would book its tax or revenue a second time, whole on
 * the final invoice it could be more than that asks. So it makes up first what
 * the final invoice took off as received and is no longer recorded, then goes
 * to the final invoice as far as that is open, and the rest is credit.
 */

/** The migrations up to 0166, the last of the release before #327. */
const beforeOpenItems = 167

const tenant = newId<'tenant'>()
const customer = newId<'customer'>()

// Paid in part before its final invoice, then once more after it.
const progress = newId<'document'>()
const final = newId<'document'>()
const before = newId<'payment'>()
const after = newId<'payment'>()
const later = newId<'payment'>()

// Paid before its final invoice, removed after it and recorded anew.
const progressAgain = newId<'document'>()
const finalAgain = newId<'document'>()
const anew = newId<'payment'>()
const anewToo = newId<'payment'>()

let admin: Pool
let folder: string

/** What a final invoice froze: what it bills, and what came in on the progress invoice. */
function frozen(number: string, billedCents: number, receivedCents: number): string {
  return JSON.stringify({
    billed: { grossCents: billedCents },
    deductions: [
      { number, billed: { grossCents: 100_000 }, received: { grossCents: receivedCents } },
    ],
  })
}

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
              ('${final}', '${tenant}', '${customer}', 'final_invoice', 'issued', 'RE-2026-0002', '2026-10-20'),
              ('${progressAgain}', '${tenant}', '${customer}', 'progress_invoice', 'issued', 'AR-2026-0003', '2026-10-01'),
              ('${finalAgain}', '${tenant}', '${customer}', 'final_invoice', 'issued', 'RE-2026-0004', '2026-10-20');
     insert into document_snapshots (tenant_id, document_id, content, created_at)
       values ('${tenant}', '${final}', '${frozen('AR-2026-0001', 30_000, 20_000)}', '2026-10-20T10:00:00Z'),
              ('${tenant}', '${finalAgain}', '${frozen('AR-2026-0003', 10_000, 40_000)}', '2026-10-20T10:00:00Z');
     insert into payments (id, tenant_id, document_id, amount_cents, received_on, created_at)
       values ('${before}', '${tenant}', '${progress}', 20000, '2026-10-10', '2026-10-10T09:00:00Z'),
              ('${after}', '${tenant}', '${progress}', 50000, '2026-10-25', '2026-10-25T09:00:00Z'),
              ('${later}', '${tenant}', '${progress}', 15000, '2026-10-26', '2026-10-26T09:00:00Z'),
              ('${anew}', '${tenant}', '${progressAgain}', 45000, '2026-10-10', '2026-10-21T09:00:00Z'),
              ('${anewToo}', '${tenant}', '${progressAgain}', 20000, '2026-10-12', '2026-10-22T09:00:00Z');
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin.end()
})

/** Where a payment went after the migration, by invoice. */
async function allocationsOf(payment: string): Promise<[string, number][]> {
  const { rows } = await admin.query<{ document_id: string; amount_cents: number }>(
    'select document_id, amount_cents from payment_allocations where payment_id = $1',
    [payment],
  )

  return rows
    .map((row): [string, number] => [row.document_id, row.amount_cents])
    .sort(([a], [b]) => a.localeCompare(b))
}

describe('a payment from before #327 on a progress invoice', () => {
  it('stays there when it came in before the final invoice took the invoice off', async () => {
    expect(await allocationsOf(before)).toEqual([[progress, 20_000]])
  })

  it('goes to the final invoice as far as that is open when it came after, and the rest is credit', async () => {
    // The final invoice took off the 200,00 that had come in and asks 300,00:
    // of the 500,00 after it, 300,00 go there and 200,00 stay credit.
    expect(await allocationsOf(after)).toEqual([[final, 30_000]])
  })

  it('is all credit when one after it already took what the final invoice asks', async () => {
    expect(await allocationsOf(later)).toEqual([])
  })

  it('makes up on the progress invoice first what the final invoice took off and is no longer recorded', async () => {
    // Taken off as received: 400,00, of which nothing is recorded before the
    // final invoice any more. So 400,00 of the payment recorded anew go to the
    // progress invoice, the 50,00 beyond to the final invoice, which asks 100,00.
    expect(await allocationsOf(anew)).toEqual(
      [
        [progressAgain, 40_000],
        [finalAgain, 5_000],
      ].sort(([a], [b]) => String(a).localeCompare(String(b))),
    )
  })

  it('makes up only once what the final invoice took off, for the next one recorded anew', async () => {
    // The 400,00 are made up by the payment before it, and of the 100,00 the
    // final invoice asks 50,00 are left: 50,00 go there, 150,00 stay credit.
    expect(await allocationsOf(anewToo)).toEqual([[finalAgain, 5_000]])
  })
})
