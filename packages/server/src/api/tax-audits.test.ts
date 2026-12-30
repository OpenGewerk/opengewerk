import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addDays,
  auditCsv,
  auditDtdFile,
  type AuditRow,
  auditTables,
  berlinClock,
  type RoleKey,
  type TenantId,
} from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import { DtdValidator, XmlDocument, XmlDtd, type XmlValidateError } from 'libxml2-wasm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { holdQuery } from './test-hold.js'
import { testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The data access of a tax audit (#345), through HTTP: the auditor reads an
 * open audit, its days and nothing else, and the files handed over hold the
 * same rows and describe them as they are.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const somebody = (userId: string, tenantId: TenantId, ...roles: RoleKey[]) =>
  JSON.stringify({ userId, tenantId, roles })
const owner = somebody('moritz', north, 'owner')
const bookkeeping = somebody('bea', north, 'bookkeeping')
const office = somebody('britta', north, 'office')
const adviser = somebody('karla', north, 'tax_adviser')
const auditor = somebody('paul', north, 'tax_auditor')
const elsewhere = somebody('moritz', south, 'owner')
const today = berlinClock(new Date()).day
const yesterday = addDays(today, -1)

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let invoice: string

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put' | 'patch',
  path: string,
  status: number,
  who: string,
  body: Body = {},
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

const audit = async (from: string, until: string, openUntil = today, who = owner) =>
  String((await call('post', '/tax-audits', 201, who, { from, until, openUntil }))['id'])

async function table(id: string, key: string, query = '', who = auditor) {
  const page = (await call('get', `/tax-audit-data/${id}/${key}${query}`, 200, who)) as unknown as {
    rows: Body[]
    total: number
  }
  const columns = auditTables.find((each) => each.key === key)?.columns ?? []

  // Whatever is asked: a row has the columns of its table and nothing else.
  for (const row of page.rows) {
    expect([key, Object.keys(row).sort()]).toEqual([key, columns.map((each) => each.key).sort()])
  }

  return page
}

/** The entries of an archive by their name, stored or deflated. */
async function filesOf(id: string, who = owner): Promise<Map<string, string>> {
  const answer = await request(app.getHttpServer())
    .post(`/tax-audits/${id}/files`)
    .set('x-test-identity', who)
    .buffer(true)
    .parse((response, done) => {
      const pieces: Buffer[] = []

      response.on('data', (piece: Buffer) => pieces.push(piece))
      response.on('end', () => {
        done(null, Buffer.concat(pieces))
      })
    })
    .expect(201)
  const bytes = answer.body as Buffer
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - 22
  const files = new Map<string, string>()
  let at = view.getUint32(end + 16, true)

  expect(answer.headers['content-type']).toBe('application/zip')
  expect(answer.headers['cache-control']).toBe('no-store')

  for (let index = 0; index < view.getUint16(end + 10, true); index += 1) {
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const offset = view.getUint32(at + 42, true)
    const start =
      offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)

    files.set(
      bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'),
      bytes.subarray(start, start + size).toString('utf8'),
    )
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }

  return files
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'audits-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
      }),
    ],
  }).compile()

  app = built.createNestApplication({ rawBody: true })
  await app.init()
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('moritz', 'Moritz Meister', 'moritz@nord.example.de'), ('bea', 'Bea Buch', 'bea@nord.example.de'),
       ('britta', 'Britta Büro', 'britta@nord.example.de'), ('karla', 'Karla Kanzlei', 'karla@kanzlei.example'),
       ('paul', 'Paul Prüfer', 'paul@finanzamt.example')`,
  )

  for (const [id, name] of [
    [north, 'Elektro Nord GmbH'],
    [south, 'Elektro Süd GmbH'],
  ] as const) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
    await readyToInvoice(admin, id)
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [id])
  }

  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'moritz', '{owner}'), ($1, 'bea', '{bookkeeping}'), ($1, 'britta', '{office}'),
       ($1, 'karla', '{tax_adviser}'), ($1, 'paul', '{tax_auditor}'), ($2, 'moritz', '{owner}')`,
    [north, south],
  )

  const customer = String(
    (
      await call('post', '/customers', 201, office, {
        kind: 'private',
        name: 'Familie "Berg"; Süd',
        ...invoiceable,
      })
    )['id'],
  )
  const { id } = await call('post', '/documents', 201, office, {
    customerId: customer,
    kind: 'final_invoice',
    documentDate: today,
    serviceFrom: '2026-10-01',
    serviceUntil: '2026-10-30',
  })

  await call('post', `/documents/${String(id)}/lines`, 201, office, {
    designation: 'Zählerschrank setzen',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: 100_000,
  })
  invoice = String((await call('post', `/documents/${String(id)}/issue`, 201, office))['number'])
  // A booking of a day before any audit of today, which it must not show.
  await admin.query(
    `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
     with entry as (
       insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
         values ('${north}', 2024, 1, 'manual', '2024-05-02', '2024-05-02', 'Miete Mai', 'skr03', 'moritz') returning id)
     insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
       select '${north}', id, position, account, side, 50000
         from entry, (values (1, '4210', 'debit'), (2, '1200', 'credit')) as lines (position, account, side);
     commit;`,
  )

  // A journal longer than a page of the screen.
  await admin.query(
    `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
     with entry as (
       insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
         values ('${north}', 2021, 1, 'manual', '2021-05-02', '2021-05-02', 'Sammelbuchung', 'skr03', 'moritz') returning id)
     insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
       select '${north}', id, position, '4210', 'debit', 1000 - position from entry, generate_series(1, 120) as position;
     commit;`,
  )
}, 120_000)

beforeEach(async () => {
  await admin.query('truncate tax_audits, access_log')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the auditor', () => {
  it('reads the days of an open audit, and no booking of any other', async () => {
    const now = await audit('2025-01-01', today)
    const before = await audit('2024-01-01', '2024-12-31')

    // The invoice is booked on the last day of its work.
    expect((await table(now, 'journal')).rows).toMatchObject([
      { side: 'Soll', amount: 119_000, bookedOn: '2026-10-30', document: invoice },
      { side: 'Haben', amount: 100_000, bookedOn: '2026-10-30' },
      { side: 'Haben', amount: 19_000, bookedOn: '2026-10-30' },
    ])
    expect((await table(before, 'journal')).rows).toMatchObject([
      { entry: '2024-1', account: '4210', side: 'Soll', amount: 50_000, bookedOn: '2024-05-02' },
      { entry: '2024-1', account: '1200', side: 'Haben', amount: 50_000 },
    ])
    expect((await table(now, 'invoices')).rows).toMatchObject([
      { number: invoice, net: 100_000, tax: 19_000, gross: 119_000 },
    ])
    expect((await table(before, 'invoices')).rows).toEqual([])
    expect((await table(before, 'customers')).rows).toEqual([])
  })

  it('reads what the bank took on the last day of the audit, though it was booked only later', async () => {
    const book = (
      number: number,
      kind: 'manual' | 'regular' | 'reversal',
      documentDate: string,
      reverses: number | null = null,
    ) =>
      admin.query(
        `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
         with entry as (
           insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by, reverses_id)
             values ('${north}', 2023, ${String(number)}, '${kind}', '2023-01-09', '${documentDate}', 'Bank', 'skr03', 'moritz',
                     (select id from journal_entries
                       where tenant_id = '${north}' and year = 2023 and number = ${String(reverses)})) returning id)
         insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
           select '${north}', id, position, account, side, 1200
             from entry, (values (1, '4970', 'debit'), (2, '1200', 'credit')) as lines (position, account, side);
         commit;`,
      )

    await book(1, 'manual', '2022-12-31')
    // Of the same days an incoming invoice, which belongs where it is booked, and a mistake taken back.
    await book(2, 'regular', '2022-12-28')
    await book(3, 'manual', '2022-12-30')
    await book(4, 'reversal', '2022-12-30', 3)

    const before = await audit('2022-01-01', '2022-12-31')
    const after = await audit('2023-01-01', '2023-12-31')
    const fee = { entry: '2023-1', bookedOn: '2023-01-09', documentDate: '2022-12-31' }

    expect((await table(before, 'journal')).rows).toMatchObject([
      { ...fee, account: '4970' },
      { ...fee, account: '1200' },
    ])
    expect((await table(after, 'journal')).rows).toHaveLength(8)
    // Its accounts are there, and their sums are those of the books.
    expect((await table(before, 'accounts')).rows).toMatchObject([
      { account: '1200', debit: 0, credit: 0 },
      { account: '4970', debit: 0, credit: 0 },
    ])
    expect((await table(after, 'accounts')).rows).toMatchObject([
      { account: '1200', debit: 0, credit: 4_800 },
      { account: '4970', debit: 4_800, credit: 0 },
    ])
  })

  it('finds the invoice of a booking, though it is dated after the audit', async () => {
    const october = await audit('2026-10-01', '2026-10-31')

    expect((await table(october, 'journal')).rows).toHaveLength(3)
    expect((await table(october, 'invoices')).rows).toMatchObject([
      { number: invoice, documentDate: today },
    ])
    expect((await table(october, 'customers')).rows).toHaveLength(1)
    expect((await table(october, 'open_items')).rows).toMatchObject([
      { side: 'Kunde', number: invoice, name: 'Familie "Berg"; Süd', open: 119_000 },
    ])
  })

  it('is not told what is open on the invoices of other days', async () => {
    const id = await audit('2024-01-01', '2024-12-31')

    expect((await table(id, 'open_items')).rows).toEqual([])
  })

  it('reads every table there is', async () => {
    const id = await audit('2024-01-01', today)

    for (const { key } of auditTables) {
      await table(id, key)
    }

    await call('get', `/tax-audit-data/${id}/memberships`, 404, auditor)
  })

  it('is told why a page or a search is refused', async () => {
    const id = await audit('2024-01-01', today)
    const refused = async (query: string) =>
      (await call('get', `/tax-audit-data/${id}/journal?${query}`, 400, auditor))['message']

    expect(await refused('page=-1')).toBe('Diese Seite der Tabelle gibt es nicht.')
    expect(await refused(`find=${'x'.repeat(201)}`)).toBe(
      'Gesucht wird nach einem Text mit höchstens 200 Zeichen.',
    )
    expect((await table(id, 'journal', `?find=${'x'.repeat(200)}`)).total).toBe(0)
  })

  it('has no way to anything else, and writes nothing', async () => {
    for (const path of [
      '/journal',
      '/books/documents',
      '/payments/open-items',
      '/customers',
      '/tax-audits',
      '/staff',
      '/access-log',
      '/bank',
    ]) {
      await call('get', path, 403, auditor)
    }

    await call('post', '/tax-audits', 403, auditor, {})
  })

  it('reads nothing once the access is over, by its day or by hand', async () => {
    const id = await audit(today, today)

    await admin.query('update tax_audits set open_until = $1', [yesterday])
    await call('get', `/tax-audit-data/${id}/journal`, 404, auditor)
    expect(await call('get', '/tax-audit-data', 200, auditor)).toEqual([])
    await admin.query('update tax_audits set open_until = $1', [today])
    expect(await call('get', '/tax-audit-data', 200, auditor)).toMatchObject([{ id }])
    await call('put', `/tax-audits/${id}/closed`, 204, owner)
    await call('get', `/tax-audit-data/${id}/journal`, 404, auditor)
    expect(await call('get', '/tax-audit-data', 200, auditor)).toEqual([])
  })

  it('finds and sorts over the whole table, not over a page', async () => {
    const id = await audit('2024-01-01', '2024-12-31')

    expect((await table(id, 'journal', '?find=haben')).rows).toMatchObject([{ account: '1200' }])
    // As it is in the file, and as it stands on the screen.
    for (const written of ['500,00', '500,00 €', '2024-05-02', '02.05.2024']) {
      expect([
        written,
        (await table(id, 'journal', `?find=${encodeURIComponent(written)}`)).total,
      ]).toEqual([written, 2])
    }
    // Only an amount is shown with the sign, a text has it or has it not.
    expect((await table(id, 'journal', `?find=${encodeURIComponent('Mai €')}`)).total).toBe(0)
    expect((await table(id, 'journal', '?sort=account')).rows).toMatchObject([
      { account: '1200' },
      { account: '4210' },
    ])
    expect((await table(id, 'journal', '?sort=account&down=1')).rows).toMatchObject([
      { account: '4210' },
      { account: '1200' },
    ])
  })

  it('finds and sorts past the first page as well', async () => {
    const id = await audit('2021-01-01', '2021-12-31')

    expect(await table(id, 'journal', '?find=8%2C80')).toMatchObject({
      total: 1,
      rows: [{ position: 120, amount: 880 }],
    })

    const [first, second] = [
      await table(id, 'journal', '?sort=amount'),
      await table(id, 'journal', '?sort=amount&page=1'),
    ]

    expect([first.total, first.rows.length, second.rows.length]).toEqual([120, 100, 20])
    expect([first.rows[0]?.['position'], second.rows[19]?.['position']]).toEqual([120, 1])
  })

  it('is written down with what they looked at', async () => {
    const id = await audit(today, today)

    await table(id, 'journal')

    const { entries } = (await call('get', '/access-log', 200, owner)) as unknown as {
      entries: Body[]
    }

    expect(entries).toMatchObject([
      { who: 'Paul Prüfer', path: `/tax-audit-data/${id}/journal`, statusCode: 200 },
    ])
  })
})

describe('what lessens something', () => {
  const supplier = newId<'supplier'>()
  const [credit, payment] = [newId<'incoming-invoice'>(), newId<'payment'>()]

  beforeAll(async () => {
    // A credit note of a supplier with the money it brought, what a correction
    // of an invoice took back of a payment, and a reminder with its fee.
    await admin.query(
      `begin; set local session_replication_role = replica; set local app.user_id = 'moritz';
       insert into suppliers (id, tenant_id, name) values ('${supplier}', '${north}', 'Elektrogroßhandel Süd');
       insert into incoming_invoices (id, tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on,
                                      discounts, particulars, net_cents, tax_cents, gross_cents, state,
                                      journal_entry_id, decided_by, decided_at)
         values ('${credit}', '${north}', '${supplier}', 'GS-7', 'gs7', true, '2023-03-01', '2023-03-02', '[]', '{}', 100000, 19000, 119000, 'approved',
                 gen_random_uuid(), 'bea', now());
       insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents)
         values ('${north}', '${credit}', 1, '3400', 'standard', 100000, 19000);
       insert into incoming_payments (tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
         values ('${north}', '${credit}', '2023-03-10', 119000, 0, gen_random_uuid());
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         select '${payment}', '${north}', customer_id, 119000, '2023-04-01', 'outside' from documents where number = '${invoice}';
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, correction_id, amount_cents, allocated_on, split)
         select '${north}', '${payment}', 'release', id, id, 23800, '2023-04-05', '{}' from documents where number = '${invoice}';
       with reminder as (
         insert into documents select (jsonb_populate_record(d, jsonb_build_object(
                  'id', gen_random_uuid(), 'kind', 'dunning_notice', 'number', 'MA-1', 'document_date', '2023-05-02',
                  'change_sequence', 0))).* from documents d where d.number = '${invoice}' returning id)
       insert into document_snapshots select (jsonb_populate_record(s, jsonb_build_object(
                'id', gen_random_uuid(), 'document_id', (select id from reminder),
                'content', s.content || '{"kind": "dunning_notice"}'::jsonb))).*
         from document_snapshots s join documents d on d.id = s.document_id where d.number = '${invoice}';
       with entry as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2023, 93, 'manual', '2023-06-01', '2023-06-01', 'Wechselgeld', 'skr03', 'moritz') returning id)
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         select '${north}', id, 1, '1000', 'debit', 5000 from entry;
       insert into cash_entries (tenant_id, number, kind, "on", amount_cents, text)
         values ('${north}', 1, 'contribution', '2023-06-01', 5000, 'Wechselgeld');
       with old as (
         insert into documents select (jsonb_populate_record(d, jsonb_build_object(
                  'id', gen_random_uuid(), 'number', 'RE-1', 'document_date', '2017-05-02', 'change_sequence', 0))).*
           from documents d where d.number = '${invoice}' returning id)
       insert into document_snapshots select (jsonb_populate_record(s, jsonb_build_object(
                'id', gen_random_uuid(), 'document_id', (select id from old),
                'content', s.content - 'billed' - 'deductions'))).*
         from document_snapshots s join documents d on d.id = s.document_id where d.number = '${invoice}';
       with closing as (
         insert into documents select (jsonb_populate_record(d, jsonb_build_object(
                  'id', gen_random_uuid(), 'number', 'SR-1', 'document_date', '2022-05-02', 'change_sequence', 0))).*
           from documents d where d.number = '${invoice}' returning id)
       insert into document_snapshots select (jsonb_populate_record(s, jsonb_build_object(
                'id', gen_random_uuid(), 'document_id', (select id from closing),
                'content', s.content || '{"deductions": [{"billed": {"netCents": 40000, "taxCents": 7600, "grossCents": 47600, "byRate": []}}]}'::jsonb))).*
         from document_snapshots s join documents d on d.id = s.document_id where d.number = '${invoice}';
       commit;`,
    )
  })

  it('carries a minus, so that the sum of a column is right', async () => {
    const id = await audit('2023-01-01', '2023-12-31')
    const amounts = async (key: string) =>
      (await table(id, key)).rows.map((row) => row['gross'] ?? row['amount'] ?? row['net'])

    expect(await amounts('incoming_invoices')).toEqual([-119_000])
    expect((await table(id, 'incoming_positions')).rows).toMatchObject([
      { account: '3400', taxRate: '19 %', net: -100_000, tax: -19_000 },
    ])
    expect(await amounts('incoming_payments')).toEqual([-119_000])
    expect(await amounts('allocations')).toEqual([-23_800])
    expect((await table(id, 'payments')).rows).toMatchObject([
      { id: payment, receivedOn: '2023-04-01', amount: 119_000, reversedOn: null },
    ])
    expect((await table(id, 'cash_book')).rows).toMatchObject([
      { number: 1, on: '2023-06-01', text: 'Wechselgeld', amount: 5_000 },
    ])
  })

  it('says of money what it was for, though the invoice or the payment is of earlier days', async () => {
    const paid = await audit('2023-03-10', '2023-03-10')
    const allocated = await audit('2023-04-05', '2023-04-05')

    expect((await table(paid, 'incoming_invoices')).rows).toEqual([])
    expect((await table(paid, 'incoming_payments')).rows).toMatchObject([
      { invoice: credit, number: 'GS-7', issuedOn: '2023-03-01' },
    ])
    expect((await table(allocated, 'payments')).rows).toEqual([])
    expect((await table(allocated, 'allocations')).rows).toMatchObject([
      {
        payment,
        receivedOn: '2023-04-01',
        customerName: 'Familie "Berg"; Süd',
        document: invoice,
        documentDate: today,
        reversedOn: null,
      },
    ])
    // A payment that was cancelled later is in no table of these days, and
    // what it was for holds no more.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update payments set reversed_on = '2023-04-20', reversed_at = now() where id = '${payment}'; commit;`,
    )
    expect((await table(allocated, 'allocations')).rows).toMatchObject([
      { payment, reversedOn: '2023-04-20' },
    ])
    await admin.query(
      `begin; set local session_replication_role = replica;
       update payments set reversed_on = null, reversed_at = null where id = '${payment}'; commit;`,
    )
  })

  it('holds a payment of the year before that was booked or cancelled in these days', async () => {
    const [cancelled, late, other] = [newId<'payment'>(), newId<'payment'>(), newId<'payment'>()]
    const [paid, lateToo, taken, apart] = [1, 2, 3, 4].map(() => newId<'incoming-payment'>())
    const customer = newId<'customer'>()
    const booking = newId<'journal-entry'>()

    await admin.query(
      `begin; set local session_replication_role = replica; set local app.user_id = 'moritz';
       insert into customers (id, tenant_id, kind, name) values ('${customer}', '${north}', 'private', 'Altkunde');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept) values
         ('${cancelled}', '${north}', '${customer}', 5000, '2014-12-20', 'outside', '2015-01-10', now(), true),
         ('${late}', '${north}', '${customer}', 6000, '2014-12-30', 'booked', null, null, false),
         ('${other}', '${north}', '${customer}', 7000, '2014-12-31', 'outside', null, null, false);
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         select '${north}', '${cancelled}', 'invoice', id, 4000, '2014-12-20' from documents where number = '${invoice}';
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${north}', '${cancelled}', 'refund', 1000, '2014-12-22');
       insert into incoming_payments (id, tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id, cancelled_at) values
         ('${paid ?? ''}', '${north}', '${credit}', '2014-12-10', 100, 0, gen_random_uuid(), '2015-02-01'),
         ('${lateToo ?? ''}', '${north}', '${credit}', '2014-12-11', 200, 0, '${booking}', null),
         ('${taken ?? ''}', '${north}', '${credit}', '2014-12-12', 300, 0, '${customer}', '2016-01-01'),
         ('${apart ?? ''}', '${north}', '${credit}', '2014-12-13', 400, 0, gen_random_uuid(), null);
       insert into journal_entries (id, tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by, payment_id, reverses_id) values
         (gen_random_uuid(), '${north}', 2015, 91, 'regular', '2015-01-02', '2014-12-30', 'Zahlung', 'skr03', 'moritz', '${late}', null),
         ('${booking}', '${north}', 2015, 92, 'regular', '2015-01-02', '2014-12-11', 'Zahlung', 'skr03', 'moritz', null, null),
         (gen_random_uuid(), '${north}', 2015, 93, 'reversal', '2015-01-05', '2014-12-12', 'Storno', 'skr03', 'moritz', null, '${customer}');
       commit;`,
    )

    const id = await audit('2015-01-01', '2015-12-31')

    expect((await table(id, 'payments')).rows.map((row) => row['id'])).toEqual([cancelled, late])
    expect((await table(id, 'customers')).rows.map((row) => row['id'])).toEqual([customer])
    expect((await table(id, 'incoming_payments')).rows.map((row) => row['id'])).toEqual([
      paid,
      lateToo,
      taken,
    ])
    // What was paid back stays paid back, whatever became of the payment.
    expect((await table(id, 'allocations')).rows).toMatchObject([
      { kind: 'Auf eine Rechnung', reversedOn: '2015-01-10' },
      { kind: 'Zurückgezahlt', reversedOn: null },
    ])
  })

  it('names an account by the days it was booked on, though it is gone at the end of the audit', async () => {
    await admin.query(
      `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
       with entry as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2024, 92, 'regular', '2024-06-03', '2024-06-03', 'Erlös', 'skr03', 'moritz') returning id)
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         select '${north}', id, 1, '8195', 'credit', 100 from entry;
       commit;`,
    )

    const name = 'Erlöse als Kleinunternehmer nach § 19 Abs. 1 UStG'
    const { rows } = await table(await audit('2023-01-01', '2025-12-31'), 'accounts')

    expect(rows.find((row) => row['account'] === '8195')).toMatchObject({ name })

    // Taken back when the account was gone, it is still the account of that day.
    await admin.query(
      `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
       with entry as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by, reverses_id)
           select '${north}', 2025, 92, 'reversal', '2025-02-03', '2024-06-03', 'Storno', 'skr03', 'moritz', id
             from journal_entries where tenant_id = '${north}' and year = 2024 and number = 92 returning id)
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         select '${north}', id, 1, '8195', 'debit', 100 from entry;
       commit;`,
    )

    const id = await audit('2025-01-01', '2025-12-31')

    expect(
      (await table(id, 'accounts')).rows.find((row) => row['account'] === '8195'),
    ).toMatchObject({ name, debit: 100, credit: 0 })
    expect((await filesOf(id)).get('accounts.csv')).toContain(name)
  })

  it('names the invoice of a tax the business owes itself, booked in the month of the service', async () => {
    await admin.query(
      `begin; set local session_replication_role = replica; set local app.user_id = 'moritz';
       with tax as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2018, 1, 'regular', '2018-12-20', '2019-01-10', 'Steuer nach § 13b UStG', 'skr03', 'moritz') returning id)
       insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, supplied_on, received_on,
                                      discounts, particulars, net_cents, tax_cents, gross_cents, state,
                                      journal_entry_id, service_tax_entry_id, decided_by, decided_at)
         select '${north}', '${supplier}', '=1+1', '=1+1', false, '2019-01-10', '2018-12-20', '2019-01-11', '[]', '{}', 100000, 0, 100000,
                'approved', gen_random_uuid(), id, 'bea', now() from tax;
       commit;`,
    )

    const id = await audit('2018-01-01', '2018-12-31')

    expect((await table(id, 'incoming_invoices')).rows).toMatchObject([
      { number: '=1+1', issuedOn: '2019-01-10', taxEntry: '2018-1' },
    ])
    expect((await table(id, 'suppliers')).rows).toHaveLength(1)
    // What a supplier wrote is no formula in the file.
    expect((await filesOf(id)).get('incoming_invoices.csv')).toContain(`"'=1+1"`)
  })

  it('is what a final invoice adds to its progress invoices, paid or not', async () => {
    const id = await audit('2022-01-01', '2022-12-31')

    // Of the 400,00 billed before nothing came in: all of it is still to pay.

    expect((await table(id, 'invoices')).rows).toMatchObject([
      { number: 'SR-1', net: 100_000, ownNet: 60_000, ownTax: 11_400, billed: 119_000 },
    ])
  })

  it('is the whole of an invoice from before there were deductions', async () => {
    const id = await audit('2017-01-01', '2017-12-31')

    expect((await table(id, 'invoices')).rows).toMatchObject([
      { number: 'RE-1', gross: 119_000, ownNet: 100_000, billed: 119_000 },
    ])
  })

  it('is joined by the reminders, which are booked as well', async () => {
    const id = await audit('2023-01-01', '2023-12-31')

    expect((await table(id, 'invoices')).rows).toMatchObject([{ number: 'MA-1', kind: 'Mahnung' }])
    expect((await table(id, 'open_items')).rows).toMatchObject([
      { number: 'MA-1', name: 'Familie "Berg"; Süd' },
    ])
  })

  it('is what is open on a credit note of a supplier, named by what cancelled it', async () => {
    await admin.query(
      `begin; set local session_replication_role = replica; set local app.user_id = 'moritz';
       with booked as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2015, 1, 'regular', '2015-12-20', '2015-12-20', 'Gutschrift', 'skr03', 'moritz') returning id),
       cancelled as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by, reverses_id)
           select '${north}', 2016, 1, 'reversal', '2016-01-15', '2016-01-15', 'Storno', 'skr03', 'moritz', id from booked)
       insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on,
                                      discounts, particulars, net_cents, tax_cents, gross_cents, state,
                                      journal_entry_id, decided_by, decided_at)
         select '${north}', '${supplier}', 'GS-8', 'gs8', true, '2015-12-20'::date, '2015-12-21'::date, '[]'::jsonb, '{}'::text[],
                10000, 1900, 11900, 'approved', id, 'bea', now() from booked;
       commit;`,
    )

    // The year after: nothing but the reversal is booked in it.
    const id = await audit('2016-01-01', '2016-12-31')

    expect((await table(id, 'incoming_invoices')).rows).toMatchObject([{ number: 'GS-8' }])
    expect((await table(id, 'open_items')).rows).toMatchObject([
      { side: 'Lieferant', number: 'GS-8', open: -11_900 },
    ])
  })

  it('is told of a customer restricted on a request for deletion as well', async () => {
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, answer_due_on, restricted_at, created_by)
         select tenant_id, customer_id, '${today}', (enum_range(null::erasure_request_channel))[1], 'restricted', '${today}', now(), 'moritz'
           from documents where number = '${invoice}';
       commit;`,
    )

    const id = await audit('2023-01-01', '2023-12-31')

    expect((await table(id, 'open_items')).rows).toMatchObject([
      { number: 'MA-1', name: 'Familie "Berg"; Süd' },
    ])
    expect((await table(id, 'customers')).rows).toHaveLength(1)
    await admin.query(
      `begin; set local session_replication_role = replica; delete from erasure_requests; commit;`,
    )
  })

  it('is in the files as on the screen, every row of every table', async () => {
    const id = await audit('2023-01-01', '2023-12-31')
    const files = await filesOf(id)
    const filled: string[] = []

    for (const each of auditTables) {
      const { rows } = await table(id, each.key)

      expect([each.key, files.get(`${each.key}.csv`)]).toEqual([
        each.key,
        auditCsv(each, rows as unknown as AuditRow[]),
      ])

      if (rows.length > 0) {
        filled.push(each.key)
      }
    }

    // None is compared empty.
    expect(filled).toEqual(auditTables.map((each) => each.key))
    expect(files.get('allocations.csv')).toContain(';-238,00;')

    // More than the screen shows at once.
    const long = await audit('2021-01-01', '2021-12-31')
    const pages = [await table(long, 'journal'), await table(long, 'journal', '?page=1')]
    const journal = auditTables.find((each) => each.key === 'journal')

    if (journal === undefined) {
      throw new Error('There is no journal among the tables.')
    }

    expect(pages.map((page) => page.rows.length)).toEqual([100, 20])
    expect((await filesOf(long)).get('journal.csv')).toBe(
      auditCsv(journal, pages.flatMap((page) => page.rows) as unknown as AuditRow[]),
    )
  })
})

describe('the files handed over', () => {
  it('hold the rows of the tables, and describe every file with its columns', async () => {
    const id = await audit(today, today, today, bookkeeping)
    const files = await filesOf(id, bookkeeping)
    const index = files.get('index.xml') ?? ''

    expect([...files.keys()].sort()).toEqual(
      ['index.xml', auditDtdFile, ...auditTables.map((each) => `${each.key}.csv`)].sort(),
    )

    for (const each of auditTables) {
      const text = files.get(`${each.key}.csv`) ?? ''
      const described = index
        .slice(index.indexOf(`<URL>${each.key}.csv</URL>`))
        .split('</Table>')[0]
      const names = [
        ...(described ?? '').matchAll(/<Variable(?:PrimaryKey|Column)><Name>([^<]*)<\/Name>/g),
      ].map((match) => match[1])

      expect([each.key, text.split('\r\n')[0]]).toEqual([
        each.key,
        names.map((name) => `"${name ?? ''}"`).join(';'),
      ])
    }

    expect(files.get('invoices.csv')?.split('\r\n')[1]).toBe(
      `"${invoice}";"Rechnung";${today.split('-').reverse().join('.')};"${String((await table(id, 'invoices')).rows[0]?.['customer'])}";"Familie ""Berg""; Süd";1000,00;190,00;1190,00;1000,00;190,00;1190,00;`,
    )
    expect(await call('get', '/tax-audits', 200, owner)).toMatchObject([
      { id, exportedAt: expect.any(String) },
    ])
  })

  it('bring the document type of the standard as it is, and the description keeps to it', async () => {
    const files = await filesOf(await audit(today, today, today, bookkeeping), bookkeeping)
    const type = files.get(auditDtdFile) ?? ''

    // The file as it is published; nobody may change it.
    expect(createHash('sha256').update(type).digest('hex')).toBe(
      'af3d4c5a19e991f2d8c53995bc708680bbd7ff9326fde539c55b7e2c63f848a2',
    )

    const text = files.get('index.xml') ?? ''
    const dtd = XmlDtd.fromString(type)
    const index = XmlDocument.fromString(text)
    let faults: string[] = []

    try {
      new DtdValidator(dtd).validate(index)
    } catch (error) {
      faults = (error as XmlValidateError).details.map((each) => each.message.trim())
    } finally {
      index.dispose()
      dtd.dispose()
    }

    // The type is ambiguous about `Media` itself, which is all there is to say,
    // and leaves what stands in it unchecked: its name, and then the tables.
    expect(faults).toEqual([
      'Content model of Media is not deterministic: (Name , Command* , Table* , Command* , AcceptNoTables?)',
    ])
    expect(text.replaceAll(/<Table>.*?<\/Table>/gs, '<Table/>')).toMatch(
      /<Media>\s*<Name>[^<]+<\/Name>\s*(<Table\/>\s*)+<\/Media>/,
    )
  })

  it('fit each other, though a booking is made while they are read', async () => {
    const id = await audit('2020-01-01', '2020-12-31')
    const accounts = holdQuery((text) => text.includes('left join own_accounts'))
    const asked = filesOf(id)

    // The journal is read, its accounts are not yet.
    await accounts.reached
    await admin.query(
      `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
       with entry as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2020, 1, 'manual', '2020-05-02', '2020-05-02', 'Miete Mai', 'skr03', 'moritz') returning id)
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         select '${north}', id, position, account, side, 50000
           from entry, (values (1, '4210', 'debit'), (2, '1200', 'credit')) as lines (position, account, side);
       commit;`,
    )
    accounts.release()

    const rowsOf = (files: Map<string, string>, key: string) =>
      (files.get(`${key}.csv`) ?? '').trim().split('\r\n').length - 1
    const files = await asked

    expect([rowsOf(files, 'journal'), rowsOf(files, 'accounts')]).toEqual([0, 0])

    const after = await filesOf(id)

    expect([rowsOf(after, 'journal'), rowsOf(after, 'accounts')]).toEqual([2, 2])
  })
})

describe('who may', () => {
  it('set an audit up: the owner and the bookkeeping, with days that make sense', async () => {
    await call('get', '/tax-audits', 403, office)
    await call('post', '/tax-audits', 403, adviser, {})

    for (const days of [
      {},
      { from: '2025-01-01', until: '2024-12-31', openUntil: today },
      { from: '2025-02-30', until: '2025-12-31', openUntil: today },
      { from: '2025-01-01', until: '2025-12-31', openUntil: yesterday },
    ]) {
      await call('post', '/tax-audits', 422, owner, days)
    }

    expect(await call('get', '/tax-audits', 200, bookkeeping)).toEqual([])
  })

  it('ends an audit, takes its files and reads its tables, each with a right of its own', async () => {
    const id = await audit(today, today)

    for (const who of [office, adviser, auditor]) {
      await call('put', `/tax-audits/${id}/closed`, 403, who)
      await call('post', `/tax-audits/${id}/files`, 403, who)
    }

    for (const who of [office, adviser, bookkeeping]) {
      await call('get', '/tax-audit-data', 403, who)
      await call('get', `/tax-audit-data/${id}/journal`, 403, who)
    }

    // Nothing of it happened: the audit is open and was handed over to nobody.
    expect(await call('get', '/tax-audits', 200, bookkeeping)).toMatchObject([
      { id, closedAt: null, exportedAt: null },
    ])
    await call('get', `/tax-audit-data/${id}/journal`, 200, auditor)
    await call('put', `/tax-audits/${id}/closed`, 204, bookkeeping)
  })

  it('sees nothing of the audit of another business', async () => {
    const id = await audit(today, today)

    expect(await call('get', '/tax-audits', 200, elsewhere)).toEqual([])
    await call('put', `/tax-audits/${id}/closed`, 422, elsewhere)
    await call('post', `/tax-audits/${id}/files`, 422, elsewhere)
    await call('get', `/tax-audit-data/${id}/journal`, 404, elsewhere)
  })
})
