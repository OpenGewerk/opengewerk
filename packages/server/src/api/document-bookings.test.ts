import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { gatherAccessReport } from '../privacy/access-report.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * An issued document books into the journal in the transaction that issues
 * it (#322; decided by Moritz on 30.11.2026), on the day of the work under
 * accrual accounting and the date of the invoice under cash accounting, into
 * the first open month where that one is closed. Its cancellation reverses
 * the booking. A business without a chart keeps no journal and issues as
 * before.
 */

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

interface Business {
  readonly id: TenantId
  readonly office: string
  readonly owner: string
  readonly customerId: string
  readonly jobId: string
}

interface DocumentRow {
  readonly id: string
  readonly status: string
  readonly number: string | null
  readonly documentDate: string
}

interface Line {
  readonly account: string
  readonly side: string
  readonly amount_cents: number
}

function http() {
  return request(app.getHttpServer())
}

async function business(name: string, setup: { chart?: 'skr03'; cash?: boolean } = {}) {
  const id = newId<'tenant'>() as TenantId

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)

  if (setup.chart) {
    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      id,
      setup.chart,
    ])
  }

  const office = as(id, 'office')
  const owner = as(id, 'owner')

  if (setup.cash) {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner)
      .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
      .expect(201)
  }

  const customer = await http()
    .post('/customers')
    .set('x-test-identity', office)
    .send({ kind: 'private', name: 'Familie Berg', ...invoiceable })
    .expect(201)
  const customerId = (customer.body as { id: string }).id
  const job = await http()
    .post('/jobs')
    .set('x-test-identity', office)
    .send({ customerId, kind: 'project', designation: 'Zählerschrank Lindenweg' })
    .expect(201)

  return { id, office, owner, customerId, jobId: (job.body as { id: string }).id } as Business
}

/** A draft of 1.240,00 € and 6,5 hours at 78,00 €: 1.747,00 € net, 331,93 € tax. */
async function draft(of: Business, kind: string, period: Record<string, string>) {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', of.office)
    .send({
      customerId: of.customerId,
      jobId: of.jobId,
      kind,
      documentDate: '2026-09-18',
      ...period,
    })
    .expect(201)
  const document = created.body as DocumentRow

  for (const line of [
    {
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 124_000,
    },
    { designation: 'Arbeitszeit', quantityMilli: 6500, unit: 'hour', unitPriceCents: 7800 },
  ]) {
    await http()
      .post(`/documents/${document.id}/lines`)
      .set('x-test-identity', of.office)
      .send(line)
      .expect(201)
  }

  return document
}

function issue(of: Business, documentId: string, body: object = {}) {
  return http().post(`/documents/${documentId}/issue`).set('x-test-identity', of.office).send(body)
}

/**
 * The final invoice after an issued progress invoice, with 100,00 € net of
 * work added to what the progress invoice billed, issued with nothing
 * received on it.
 */
async function finalAfter(of: Business, progress: DocumentRow) {
  const final = (
    await http()
      .post(`/documents/${progress.id}/successors`)
      .set('x-test-identity', of.office)
      .send({ kind: 'final_invoice', documentDate: '2026-09-21' })
      .expect(201)
  ).body as DocumentRow

  await http()
    .post(`/documents/${final.id}/lines`)
    .set('x-test-identity', of.office)
    .send({
      designation: 'Messung und Protokoll',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 10_000,
    })
    .expect(201)
  await issue(of, final.id, { received: { [progress.number ?? '']: 0 } }).expect(201)

  return final
}

/** The booking of a document, with its lines in their order. */
async function bookingOf(documentId: string) {
  const { rows } = await admin.query<{
    id: string
    kind: string
    booked_on: string
    document_date: string
    reverses_id: string | null
    cash_accounting: boolean | null
  }>(
    `select id, kind, to_char(booked_on, 'YYYY-MM-DD') as booked_on,
            to_char(document_date, 'YYYY-MM-DD') as document_date, reverses_id, cash_accounting
       from journal_entries where document_id = $1`,
    [documentId],
  )
  const entry = rows[0]

  if (!entry) {
    return null
  }

  const lines = await admin.query<Line>(
    'select account, side, amount_cents::int from journal_lines where entry_id = $1 order by position',
    [entry.id],
  )

  return { ...entry, lines: lines.rows, count: rows.length }
}

const period = { serviceFrom: '2026-09-01', serviceUntil: '2026-09-15' }

let north: Business

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-buchung-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  north = await business('Elektro Nord GmbH', { chart: 'skr03' })
})

afterAll(async () => {
  try {
    await app.close()
  } finally {
    try {
      await database.close()
    } finally {
      await admin.end()
      rmSync(storageRoot, { recursive: true, force: true })
    }
  }
})

describe('an issued invoice', () => {
  /**
   * A booking is never changed or removed. It names the customer through the
   * document alone, which has a way to be emptied, and is in the answer the
   * customer gets to a request for access (Art. 15 GDPR).
   */
  it('is in the answer to a request for access of its customer, and names the customer only through the document', async () => {
    const invoice = await draft(north, 'final_invoice', period)

    await issue(north, invoice.id).expect(201)

    const booking = await bookingOf(invoice.id)
    const report = await database.forTenant({ tenantId: north.id }, (tx) =>
      gatherAccessReport(tx, 'customer', north.customerId),
    )
    const { rows } = await admin.query<{ text: string }>(
      'select text from journal_entries where id = $1',
      [booking?.id],
    )

    expect(report?.tables.get('journal_entries')?.map((row) => row['id'])).toContain(booking?.id)
    // With what it booked, and not its head alone.
    expect(
      report?.tables
        .get('journal_lines')
        ?.filter((row) => row['entry_id'] === booking?.id)
        .map((row) => row['account']),
    ).toEqual(['1400', '8400', '1776'])
    expect(rows[0]?.text).not.toContain('Berg')
  })

  it('books on the day of the work, receivables against revenue and tax due, naming its document', async () => {
    const invoice = await draft(north, 'final_invoice', period)
    const issued = (await issue(north, invoice.id).expect(201)).body as DocumentRow

    expect(await bookingOf(invoice.id)).toMatchObject({
      kind: 'regular',
      booked_on: '2026-09-15',
      document_date: issued.documentDate,
      // The taxation goes with the booking (#1230).
      cash_accounting: false,
      count: 1,
      lines: [
        { account: '1400', side: 'debit', amount_cents: 207_893 },
        { account: '8400', side: 'credit', amount_cents: 174_700 },
        { account: '1776', side: 'credit', amount_cents: 33_193 },
      ],
    })
  })

  it('is reversed by its cancellation, which the reversal names', async () => {
    const invoice = await draft(north, 'final_invoice', period)

    await issue(north, invoice.id).expect(201)

    const original = await bookingOf(invoice.id)

    // Cancelled three days later, so that the two documents carry two dates.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 3 * 86_400_000)

    let cancellation: DocumentRow
    let cancelledOn: string

    try {
      cancellation = (
        await http()
          .post(`/documents/${invoice.id}/cancellation`)
          .set('x-test-identity', north.office)
          .expect(201)
      ).body as DocumentRow
      cancelledOn = todayInGermany()
    } finally {
      vi.useRealTimers()
    }

    const reversal = await bookingOf(cancellation.id)

    expect(cancellation.documentDate).toBe(cancelledOn)
    expect(cancellation.documentDate).not.toBe(original?.document_date)
    expect(reversal).toMatchObject({
      kind: 'reversal',
      reverses_id: original?.id,
      booked_on: cancelledOn,
      // It names the cancellation, so it carries the cancellation's date.
      document_date: cancellation.documentDate,
      lines: [
        { account: '1400', side: 'credit', amount_cents: 207_893 },
        { account: '8400', side: 'debit', amount_cents: 174_700 },
        { account: '1776', side: 'debit', amount_cents: 33_193 },
      ],
    })
  })

  it('goes into the first open month where the month of the work is closed', async () => {
    await http()
      .post('/journal/periods')
      .set('x-test-identity', north.owner)
      .send({ year: 2026, month: 8 })
      .expect(201)

    const invoice = await draft(north, 'final_invoice', {
      serviceFrom: '2026-08-03',
      serviceUntil: '2026-08-20',
    })

    await issue(north, invoice.id).expect(201)

    expect(await bookingOf(invoice.id)).toMatchObject({ booked_on: '2026-09-01' })
  })

  it('stays a draft with no number when its booking fails, the booking being part of the issue', async () => {
    const invoice = await draft(north, 'final_invoice', period)

    // A booking already names the draft, so that a second one is refused.
    await admin.query(
      `begin;
       set local app.user_id = 'test';
       with entry as (
         insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, document_id)
         values ('${north.id}', 'skr03', 'regular', '2026-09-15', '2026-09-15', 'Vorher', '${invoice.id}')
         returning id
       )
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
       select '${north.id}', id, p, a, s, 100 from entry,
              (values (1, '1400', 'debit'), (2, '8400', 'credit')) as l(p, a, s);
       update journal_entries set posted_at = now() where document_id = '${invoice.id}';
       commit;`,
    )

    const refused = await issue(north, invoice.id)

    expect(refused.status).toBeGreaterThanOrEqual(400)

    const { rows } = await admin.query<{ status: string; number: string | null }>(
      'select status, number from documents where id = $1',
      [invoice.id],
    )
    expect(rows[0]).toEqual({ status: 'draft', number: null })
  })
})

describe('a progress invoice', () => {
  it('books on its date with the tax not due, which its payment moves', async () => {
    const invoice = await draft(north, 'progress_invoice', period)
    const issued = (await issue(north, invoice.id).expect(201)).body as DocumentRow

    expect(await bookingOf(invoice.id)).toMatchObject({
      booked_on: issued.documentDate,
      lines: [
        { account: '1400', side: 'debit', amount_cents: 207_893 },
        { account: '8400', side: 'credit', amount_cents: 174_700 },
        { account: '1766', side: 'credit', amount_cents: 33_193 },
      ],
    })
  })

  it('has its unpaid tax fall due with the final work, which the final invoice books', async () => {
    const progress = await draft(north, 'progress_invoice', period)
    const issued = (await issue(north, progress.id).expect(201)).body as DocumentRow
    const final = await finalAfter(north, issued)

    expect(await bookingOf(final.id)).toMatchObject({
      lines: [
        { account: '1400', side: 'debit', amount_cents: 11_900 },
        { account: '8400', side: 'credit', amount_cents: 10_000 },
        { account: '1776', side: 'credit', amount_cents: 35_093 },
        { account: '1766', side: 'debit', amount_cents: 33_193 },
      ],
    })
  })

  it('issued before the business chose its chart, is booked by the final invoice where nothing came in on it, moving no tax', async () => {
    const west = await business('Elektro West GmbH')
    const progress = await draft(west, 'progress_invoice', period)
    const issued = (await issue(west, progress.id).expect(201)).body as DocumentRow

    expect(await bookingOf(progress.id)).toBeNull()

    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      west.id,
      'skr03',
    ])

    const final = await finalAfter(west, issued)

    // The whole work: the progress invoice is owed with the final one, and
    // its tax never came onto the account for tax not due.
    expect(await bookingOf(final.id)).toMatchObject({
      lines: [
        { account: '1400', side: 'debit', amount_cents: 219_793 },
        { account: '8400', side: 'credit', amount_cents: 184_700 },
        { account: '1776', side: 'credit', amount_cents: 35_093 },
      ],
    })
  })
})

describe('the way a business is taxed and set up', () => {
  it('books on the date of the invoice with the tax not due under cash accounting', async () => {
    const east = await business('Elektro Ost GmbH', { chart: 'skr03', cash: true })
    const invoice = await draft(east, 'final_invoice', period)
    const issued = (await issue(east, invoice.id).expect(201)).body as DocumentRow

    expect(await bookingOf(invoice.id)).toMatchObject({
      booked_on: issued.documentDate,
      cash_accounting: true,
      lines: [
        { account: '1400', side: 'debit', amount_cents: 207_893 },
        { account: '8400', side: 'credit', amount_cents: 174_700 },
        { account: '1766', side: 'credit', amount_cents: 33_193 },
      ],
    })
  })

  it('books nothing for a business that has not chosen its chart, and issues all the same', async () => {
    const south = await business('Elektro Süd GmbH')
    const invoice = await draft(south, 'final_invoice', period)

    await issue(south, invoice.id).expect(201)

    expect(await bookingOf(invoice.id)).toBeNull()
  })

  it('cancels an invoice with no booking, from before the chart, and reverses nothing', async () => {
    const east = await business('Elektro Ostsee GmbH')
    const invoice = await draft(east, 'final_invoice', period)

    await issue(east, invoice.id).expect(201)
    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      east.id,
      'skr03',
    ])

    const cancellation = (
      await http()
        .post(`/documents/${invoice.id}/cancellation`)
        .set('x-test-identity', east.office)
        .expect(201)
    ).body as DocumentRow

    expect(cancellation.status).toBe('issued')
    expect(await bookingOf(cancellation.id)).toBeNull()
  })
})
