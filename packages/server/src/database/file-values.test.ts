import { createHash } from 'node:crypto'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { waitingFor } from '../api/test-hold.js'
import { connect, resetToMigrated } from './test-database.js'

// A file of the store goes for good once no key names it and no value does
// (opengewerk#911). The keys onto `files` hold their files by themselves; a
// value holds its file only if `application_file_named_by_a_value` asks it.
// So every column of type jsonb is placed here: how a row names a file in it,
// written as a row that does, or null where it names no file. A new column of
// the type stops this test until somebody has placed it, and the function has
// to find the file in every column that names one.

/** Writes a row of a tenant that names a file by its hash in the column. */
type NamingRow = (tenant: string, hash: string) => Promise<void>

/** Writes a document whose content names a file as its logo or as its letter paper (#1411). */
async function documentNaming(
  picture: 'logo' | 'paper',
  tenant: string,
  hash: string,
): Promise<void> {
  const { rows: customers } = await admin.query<{ id: string }>(
    "insert into customers (tenant_id, kind, name) values ($1, 'business', 'Logo GmbH') returning id",
    [tenant],
  )
  const { rows: documents } = await admin.query<{ id: string }>(
    `insert into documents (tenant_id, customer_id, kind, document_date)
     values ($1, $2, 'quote', '2026-10-01') returning id`,
    [tenant, customers[0]?.id],
  )

  await admin.query(
    'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
    [
      tenant,
      documents[0]?.id,
      JSON.stringify({
        issuer: { [picture]: { fileId: newId(), sha256: hash, mediaType: 'image/png' } },
      }),
    ],
  )
}

const jsonbColumns: Readonly<Record<string, NamingRow | null>> = {
  // The files a price list import read, by their hash.
  'article_imports.files': async (tenant, hash) => {
    const { rows } = await admin.query<{ id: string }>(
      "insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id",
      [tenant],
    )

    await admin.query(
      `insert into article_imports (tenant_id, supplier_id, files, valid_from)
       values ($1, $2, $3, '2026-10-01')`,
      [tenant, rows[0]?.id, JSON.stringify([{ name: 'preise.001', sha256: hash, bytes: 3 }])],
    )
  },
  'article_imports.summary': null,
  // The logo of the letterhead a document was written with; its letter paper
  // stands beside it and has a test of its own below.
  'document_snapshots.content': (tenant, hash) => documentNaming('logo', tenant, hash),
  // The payment term and cash discount an issued document froze (#329), figures and no file.
  'documents.issued_payment_term': null,
  // The totals an issued document froze (#1035), figures and no file.
  'documents.issued_totals': null,
  // What a recurring invoice took from its contract (#1037), figures and no file.
  'documents.taken_over': null,
  'early_start_requests.wording': null,
  'funding_programs.evidence': null,
  // The steps of a cash discount of an invoice of a supplier (#338), figures and no file.
  'incoming_invoices.discounts': null,
  'instance_settings.measures': null,
  'instance_settings.subprocessors': null,
  // How a document is laid out on the letter paper (#1411); its file has a key of its own.
  'letterheads.paper_draft_layout': null,
  'letterheads.paper_layout': null,
  // The part of an invoice a cash discount granted with an allocation stands for (#329).
  'payment_allocations.discount_split': null,
  // Of a refund or a setting off, the part of releases it gives back (#330), figures and no file.
  'payment_allocations.returned_split': null,
  // The part of an invoice an allocation of a payment pays (#327), figures and no file.
  'payment_allocations.split': null,
  // What the files of a month were written with (#348): numbers of the tax firm.
  'payroll_exports.settings': null,
  // The number of each kind of pay in the payroll program (#348), and no file.
  'payroll_settings.wage_types': null,
  // The protocols of a handover, by their ids.
  'pv_handovers.content': null,
  // What the rules found in an e-invoice (#337). Its file is named by a column of its own.
  'received_invoices.findings': null,
  // What a device wanted and the server found for a record that changed in
  // two places. A version of the archive that came back names its files in
  // `wanted`, which the run over what nobody filed asks on its own
  // (`take_unfiled_files`, opengewerk#1520); what the server found or the
  // device had seen stands in a record, which names its file by a key. A file
  // that goes with its record goes all the same.
  'sync_conflicts.found': null,
  'sync_conflicts.seen': null,
  'sync_conflicts.wanted': null,
  // The figures a VAT return was handed in with (#342).
  'vat_returns.figures': null,
}

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
})

afterAll(async () => {
  await admin.end()
})

describe('the values that name a file', () => {
  it('are placed for every column of type jsonb', async () => {
    const { rows } = await admin.query<{ name: string }>(
      `select table_name || '.' || column_name as name from information_schema.columns
        where table_schema = 'public' and data_type = 'jsonb' order by 1`,
    )

    expect(rows.map((row) => row.name)).toEqual(Object.keys(jsonbColumns).sort())
  })

  it('are each found by the application before a file goes for good', async () => {
    const tenant = newId<'tenant'>()
    const named = async (hash: string) =>
      (
        await admin.query<{ named: boolean }>(
          'select public.application_file_named_by_a_value($1, $2) as named',
          [tenant, hash],
        )
      ).rows[0]?.named

    await admin.query("insert into tenants (id, name) values ($1, 'Elektro West GmbH')", [tenant])

    for (const [column, write] of Object.entries(jsonbColumns)) {
      if (write !== null) {
        const hash = createHash('sha256').update(column).digest('hex')

        await write(tenant, hash)
        expect([column, await named(hash)]).toEqual([column, true])
      }
    }

    // The letter paper of a document (#1411), beside the logo in the same column.
    const paper = 'b'.repeat(64)

    await documentNaming('paper', tenant, paper)
    expect(await named(paper)).toBe(true)
    expect(await named('0'.repeat(64))).toBe(false)
  })

  it('are asked only once a transaction about to name the file is done, and then seen', async () => {
    const tenant = newId<'tenant'>()
    const hash = 'e'.repeat(64)

    await admin.query("insert into tenants (id, name) values ($1, 'Elektro Nord GmbH')", [tenant])

    const { rows: suppliers } = await admin.query<{ id: string }>(
      "insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id",
      [tenant],
    )
    const naming = await admin.connect()
    const taking = await admin.connect()

    try {
      // An import, about to name the file and not done yet.
      await naming.query('begin')
      await naming.query("select set_config('app.tenant_id', $1, true)", [tenant])
      await naming.query('select public.file_naming_lock($1)', [tenant])
      await naming.query(
        `insert into article_imports (tenant_id, supplier_id, files, valid_from)
         values ($1, $2, $3, '2026-10-01')`,
        [
          tenant,
          suppliers[0]?.id,
          JSON.stringify([{ name: 'preise.001', sha256: hash, bytes: 3 }]),
        ],
      )

      // A deletion asks whether a value names the file: only after the import.
      await taking.query('begin')

      const asking = taking.query<{ named: boolean }>(
        'select public.file_named_by_a_value($1, $2) as named',
        [tenant, hash],
      )

      await waitingFor(admin, naming, asking)
      await naming.query('commit')

      expect((await asking).rows).toEqual([{ named: true }])
    } finally {
      // The import first: a question still waiting for it ends with it.
      await naming.query('rollback').catch(() => undefined)
      await taking.query('rollback').catch(() => undefined)
      naming.release()
      taking.release()
    }
  })

  it('are locked only for the tenant of the transaction', async () => {
    const tenant = newId<'tenant'>()
    const other = newId<'tenant'>()
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query("select set_config('app.tenant_id', $1, true)", [tenant])
      await expect(client.query('select public.file_naming_lock($1)', [other])).rejects.toThrow(
        'Gesperrt wird nur für den Mandanten der Transaktion.',
      )
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})
