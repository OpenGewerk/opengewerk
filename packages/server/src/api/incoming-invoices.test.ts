import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addDays, type IsoDate, type TenantId } from '@opengewerk/domain'
import { invoiceParticulars } from '@opengewerk/domain/incoming-invoice'
import {
  Database,
  type FileScanner,
  FileStore,
  newId,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { tasks } from '../database/schema/index.js'
import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { untilWaiting, whileWaiting } from '../database/test-locks.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { taskStillDue } from '../notifications/notify.js'
import { changeIncomingInvoice, enterIncomingInvoice } from '../purchase/incoming-invoices.js'
import { ublInvoice } from '../purchase/test-received.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * Incoming invoices (#338) through HTTP: entered, approved and booked, paid
 * with their discount, and every step back, each by whoever may.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let supplier = ''
let foreignSupplier = ''
let job = ''

/** A scanner that finds something in every file that speaks of it. */
const scanner: FileScanner = {
  available: () => Promise.resolve(true),
  switchedOn: true,
  scan: (bytes) =>
    Promise.resolve(
      Buffer.from(bytes).includes('EICAR')
        ? { state: 'infected', signature: 'Eicar-Test' }
        : { state: 'clean' },
    ),
}

const office = as(north.id, 'office')
const owner = as(north.id, 'owner')
const bookkeeping = as(north.id, 'bookkeeping')

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put',
  path: string,
  status: number,
  body: Body = {},
  who = owner,
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, answer.body]).toEqual([status, expect.anything()])

  return answer.body as Body
}

const said = (body: Body) => String(body['message'])

const part = (change: Body = {}) => ({
  account: '3400',
  tax: 'standard',
  netCents: 100_000,
  taxCents: 19_000,
  jobId: null,
  ...change,
})

const invoice = (change: Body = {}) => ({
  supplierId: supplier,
  number: 'R-4711',
  creditNote: false,
  issuedOn: '2026-10-02',
  suppliedOn: '2026-10-01',
  receivedOn: '2026-10-05',
  dueOn: '2026-11-02',
  discounts: [{ until: '2026-10-12', hundredths: 200 }],
  particulars: [...invoiceParticulars],
  positions: [part()],
  ...change,
})

async function entered(change: Body = {}): Promise<{ id: string; version: number }> {
  const { id } = await call('post', '/incoming-invoices', 201, invoice(change), office)

  return { id: String(id), version: 1 }
}

async function approved(change: Body = {}) {
  const { id } = await entered(change)

  await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 1 })

  return { id, version: 2 }
}

const one = (id: string) => call('get', `/incoming-invoices/${id}`, 200)

/** Debit less credit of every account in the journal, without those at nothing. */
async function balances(): Promise<Record<string, number>> {
  const { rows } = await admin.query<{ account: string; cents: string }>(
    `select account, sum(case side when 'debit' then amount_cents else -amount_cents end) as cents
       from journal_lines where tenant_id = $1 group by account
     having sum(case side when 'debit' then amount_cents else -amount_cents end) <> 0
      order by account`,
    [north.id],
  )

  return Object.fromEntries(rows.map((row) => [row.account, Number(row.cents)]))
}

const planted = async (statement: string, values: unknown[]) =>
  String((await admin.query<{ id: string }>(`${statement} returning id`, values)).rows[0]?.id)

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-incoming-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, { files: new FileStore(storageRoot), scanner }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [north.id])

  supplier = await planted('insert into suppliers (tenant_id, name) values ($1, $2)', [
    north.id,
    'Elektro Großhandel Müller',
  ])
  foreignSupplier = await planted('insert into suppliers (tenant_id, name) values ($1, $2)', [
    south.id,
    'Großhandel Süd',
  ])

  const customer = await planted(
    "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg')",
    [north.id],
  )

  job = await planted(
    "insert into jobs (tenant_id, customer_id, kind, designation) values ($1, $2, 'project', 'Zählerschrank erneuern')",
    [north.id, customer],
  )
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from cash_entries; delete from incoming_payments; delete from incoming_invoice_positions; delete from incoming_invoices;
     delete from journal_lines; delete from journal_entries; delete from journal_periods;
     commit;`,
  )
})

afterEach(() => vi.useRealTimers())

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('an incoming invoice entered', () => {
  it('waits with its values, its parts and the job they belong to, and books nothing yet', async () => {
    const { id } = await entered({
      particulars: ['seller', 'issued_on', 'number', 'supply', 'rates'],
      positions: [part({ jobId: job }), part({ account: '3100', netCents: 5_000, taxCents: 950 })],
    })

    expect(await one(id)).toMatchObject({
      supplierName: 'Elektro Großhandel Müller',
      number: 'R-4711',
      state: 'entered',
      grossCents: 124_950,
      openCents: null,
      version: 1,
      positions: [
        { account: '3400', jobId: job, jobDesignation: 'Zählerschrank erneuern' },
        { account: '3100', jobId: null },
      ],
      // Above 250 euros the invoice has to show these as well.
      missing: ['buyer', 'tax_number', 'supplied_on'],
    })
    expect(await balances()).toEqual({})
  })

  it('says no more what its job is called once the customer of it is restricted (#326)', async () => {
    const other = await planted(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Lang')",
      [north.id],
    )
    const theirs = await planted(
      "insert into jobs (tenant_id, customer_id, kind, designation) values ($1, $2, 'project', 'Wallbox Lang')",
      [north.id, other],
    )
    const { id } = await entered({
      positions: [part({ jobId: job }), part({ jobId: theirs, netCents: 5_000, taxCents: 950 })],
    })

    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         select tenant_id, customer_id, current_date, 'email', 'restricted', now(), current_date + 30 from jobs where id = '${job}';
       commit;`,
    )

    try {
      expect(await one(id)).toMatchObject({
        positions: [
          { jobId: job, jobDesignation: null },
          { jobId: theirs, jobDesignation: 'Wallbox Lang' },
        ],
      })
    } finally {
      await admin.query('delete from erasure_requests')
    }

    expect(await one(id)).toMatchObject({
      positions: [
        { jobId: job, jobDesignation: 'Zählerschrank erneuern' },
        { jobId: theirs, jobDesignation: 'Wallbox Lang' },
      ],
    })
  })

  it('may be changed while it waits, by a form that shows it as it is', async () => {
    const { id } = await entered()
    const change = invoice({
      number: 'R-4712',
      positions: [part({ netCents: 200_000, taxCents: 38_000 })],
    })

    await call('put', `/incoming-invoices/${id}`, 200, { ...change, version: 1 }, office)
    expect(await one(id)).toMatchObject({ number: 'R-4712', grossCents: 238_000, version: 2 })

    // A second form, open since before.
    expect(
      said(await call('put', `/incoming-invoices/${id}`, 409, { ...change, version: 1 }, office)),
    ).toContain('Bitte neu laden')
    await call('post', `/incoming-invoices/${id}/approval`, 409, { version: 1 })
    await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 2 })
    expect(
      said(await call('put', `/incoming-invoices/${id}`, 422, { ...change, version: 3 }, office)),
    ).toContain('schon entschieden')
  })

  it('counts once for a supplier, until it is turned down', async () => {
    const { id } = await entered()

    expect(
      said(await call('post', '/incoming-invoices', 422, invoice({ number: ' r-4711 ' }))),
    ).toContain('schon erfasst')
    // A credit note may carry the same number.
    await entered({ creditNote: true })
    await call('post', `/incoming-invoices/${id}/rejection`, 200, {
      version: 1,
      reason: 'Doppelt berechnet',
    })
    await entered()
  })

  it('is refused with the reason where a value, a supplier, a job or an account does not fit', async () => {
    for (const [change, reason] of [
      [{ number: '' }, 'Rechnungsnummer fehlt'],
      [{ supplierId: foreignSupplier }, 'Lieferanten gibt es nicht'],
      [{ supplierId: 'x' }, 'Lieferanten gibt es nicht'],
      [{ positions: [part({ jobId: newId<'job'>() })] }, 'Aufträge gibt es nicht'],
      [{ positions: [part({ account: '8400' })] }, 'Aufwandskonto'],
      [{ positions: [part({ tax: 'much' })] }, 'besteuert'],
      [{ positions: [part({ taxCents: 7_000 })] }, 'passt nicht zum Satz'],
      [{ positions: 'x' }, 'mindestens einen Betrag'],
      [{ receivedInvoiceId: newId<'received-invoice'>() }, 'E-Rechnung gibt es nicht'],
    ] as const) {
      expect(
        said(await call('post', '/incoming-invoices', 422, invoice(change))),
        reason,
      ).toContain(reason)
    }
  })
})

/** Sends a file as it is, as the office does it. */
const sendFile = (path: string, file: string | Uint8Array, name: string, who = office) =>
  request(app.getHttpServer())
    .post(path)
    .set('x-test-identity', who)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .send(Buffer.from(file))

describe('an incoming invoice entered with what cannot be', () => {
  it('is refused where the day of the supply lies before every rate', async () => {
    expect(
      said(
        await call(
          'post',
          '/incoming-invoices',
          422,
          invoice({ issuedOn: '1206-10-02', suppliedOn: null, receivedOn: '2026-10-05' }),
          office,
        ),
      ),
    ).toContain('zu weit zurück')
  })

  it('is refused before the business has its accounts', async () => {
    expect(
      said(
        await call(
          'post',
          '/incoming-invoices',
          422,
          invoice({ supplierId: foreignSupplier }),
          as(south.id, 'owner'),
        ),
      ),
    ).toContain('Kontenrahmen')
  })

  it('is refused where it does not say whether money goes out or comes in', async () => {
    for (const creditNote of ['true', undefined]) {
      expect(
        said(await call('post', '/incoming-invoices', 422, invoice({ creditNote }), office)),
      ).toContain('Rechnung oder eine Gutschrift')
    }
  })

  it('waits for a supplier somebody is taking out, and is then refused', async () => {
    const other = await admin.connect()

    try {
      await other.query('begin')
      await other.query('update suppliers set deleted_at = now() where id = $1', [supplier])

      const answer = call('post', '/incoming-invoices', 422, invoice(), office)

      await untilWaiting(admin, answer)
      expect(
        (await admin.query('select 1 from pg_locks where not granted')).rowCount,
      ).toBeGreaterThan(0)
      await other.query('commit')
      expect(said(await answer)).toContain('Den Lieferanten gibt es nicht')
    } finally {
      await other.query('rollback')
      other.release()
      await admin.query('update suppliers set deleted_at = null where id = $1', [supplier])
    }
  })
})

describe('the form of an incoming invoice', () => {
  it('knows no e-invoice by what is no identifier', async () => {
    await call('get', '/incoming-invoices/form?received=foo', 404, {}, office)
  })

  it('offers the accounts an invoice may go to, each with the taxes it takes', async () => {
    const form = await call('get', '/incoming-invoices/form', 200, {}, office)
    const accounts = new Map(
      (form['accounts'] as { number: string; taxes: string[] }[]).map((each) => [
        each.number,
        each.taxes,
      ]),
    )

    expect(form).toMatchObject({
      chart: 'skr03',
      rates: { standard: 1900, reduced: 700 },
      proposed: { standard: '3400', reduced: '3300', reverse_charge: '3120' },
      suggestion: null,
    })
    // An account that works its tax out itself takes that one and no other.
    expect(accounts.get('3400')).toEqual(['standard'])
    expect(accounts.get('3120')).toEqual(['reverse_charge'])
    // Neither an account of revenue nor one of money.
    for (const none of ['8400', '1200', '1600', '1576']) {
      expect(accounts.has(none), none).toBe(false)
    }
  })

  it('offers own expense and equipment accounts but no own bank, receivable or input tax accounts', async () => {
    const own = ['0420', '1210', '1410', '1575', '4530']
    await admin.query(
      `insert into own_accounts (tenant_id, chart, number, name)
       select $1, 'skr03', number, number from unnest($2::text[]) as own(number)`,
      [north.id, own],
    )

    try {
      const form = await call('get', '/incoming-invoices/form', 200, {}, office)
      const accounts = (form['accounts'] as { number: string }[]).map(({ number }) => number)
      expect(accounts.filter((account) => own.includes(account))).toEqual(['0420', '4530'])
      await call(
        'post',
        '/incoming-invoices',
        422,
        invoice({ positions: [part({ account: '1210' })] }),
        office,
      )
    } finally {
      await admin.query('delete from own_accounts where tenant_id = $1 and number = any($2)', [
        north.id,
        own,
      ])
    }
  })

  it('names the suppliers to whoever enters invoices, also where nobody showed them to them', async () => {
    const suppliersOf = async (who: string) =>
      ((await call('get', '/incoming-invoices/form', 200, {}, who))['suppliers'] as Body[]).map(
        (each) => each['id'],
      )

    // The bookkeeping enters invoices and may not see the suppliers with their prices.
    await call('get', '/suppliers', 403, {}, bookkeeping)
    expect(await suppliersOf(bookkeeping)).toEqual([supplier])
    expect(await suppliersOf(as(south.id, 'owner'))).toEqual([foreignSupplier])
    await admin.query('update suppliers set deleted_at = now() where id = $1', [supplier])
    expect(await suppliersOf(bookkeeping)).toEqual([])
    await admin.query('update suppliers set deleted_at = null where id = $1', [supplier])
  })

  it('lists an account once that the business had before OpenGewerk brought it', async () => {
    await admin.query(
      "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', '3120', 'Subunternehmer')",
      [north.id],
    )

    const { accounts } = (await call('get', '/incoming-invoices/form', 200, {}, office)) as {
      accounts: { number: string; name: string }[]
    }

    await admin.query("delete from own_accounts where number = '3120'")
    expect(
      accounts.filter((each) => each.number === '3120').map((each) => each.name),
    ).not.toContain('Subunternehmer')
    expect(accounts.filter((each) => each.number === '3120')).toHaveLength(1)
  })

  it('brings the values of an e-invoice, with the supplier of its last one', async () => {
    const take = async (xml: string) =>
      (await sendFile('/received-invoices', xml, 'x.xml').expect(201)).body as { id: string }
    const formOf = (id: string) =>
      call('get', `/incoming-invoices/form?received=${id}`, 200, {}, office)
    const first = await take(ublInvoice)
    const { suggestion } = (await formOf(first.id)) as { suggestion: Body }

    expect(suggestion).toMatchObject({
      receivedInvoiceId: first.id,
      number: 'RG-88123',
      creditNote: false,
      issuedOn: '2026-12-01',
      suppliedOn: '2026-11-28',
      dueOn: '2026-12-31',
      discounts: [{ until: '2026-12-11', hundredths: 200, baseCents: null }],
      positions: [
        { tax: 'standard', netCents: 10_500, taxCents: 1_995 },
        { tax: 'reduced', netCents: 2_570, taxCents: 180 },
      ],
      particulars: expect.arrayContaining(['seller', 'buyer', 'tax_number', 'rates']) as unknown,
      // 50 euros of it are paid already, and the form says so.
      notes: [expect.stringMatching(/über 152,45\u00a0€, zu zahlen .* noch 102,45\u00a0€/)],
      // Nobody of that name yet, and somebody has to choose.
      supplierId: null,
      sellerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
    })
    await admin.query(
      `insert into incoming_invoices (tenant_id, supplier_id, received_invoice_id, number, number_key,
         credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents)
       values ($1, $2, $3, 'RG-88123', 'RG-88123', false, '2026-12-01', '2026-12-02', '[]', '{}', 100, 19, 119)`,
      [north.id, supplier, first.id],
    )

    const enteredAs = async () =>
      (await call('get', `/received-invoices/${first.id}`, 200, {}, office))['incomingInvoiceId']

    // The file says what it was entered as, as long as that counts.
    const { rows } = await admin.query<{ id: string }>(
      'select id from incoming_invoices where received_invoice_id = $1',
      [first.id],
    )

    expect(await enteredAs()).toBe(rows[0]?.id)
    await call('post', `/incoming-invoices/${String(rows[0]?.id)}/rejection`, 200, {
      version: 1,
      reason: 'Falsch erfasst',
    })
    expect(await enteredAs()).toBeNull()

    const second = await take(ublInvoice.replace('RG-88123', 'RG-88124'))

    expect(((await formOf(second.id)) as { suggestion: Body }).suggestion).toMatchObject({
      number: 'RG-88124',
      supplierId: supplier,
    })
    await call('get', `/incoming-invoices/form?received=${newId()}`, 404, {}, office)
    // Read in another business it is none.
    await call(
      'get',
      `/incoming-invoices/form?received=${first.id}`,
      404,
      {},
      as(south.id, 'owner'),
    )
  })

  it('finds the supplier by its name where it is the only one', async () => {
    const { id } = (
      await sendFile('/received-invoices', ublInvoice.replace('RG-88123', 'RG-88125'), 'y.xml')
    ).body as { id: string }
    const supplierOf = async () =>
      (
        (await call('get', `/incoming-invoices/form?received=${id}`, 200, {}, office)) as {
          suggestion: Body
        }
      ).suggestion['supplierId']
    const plant = async () =>
      String(
        (
          await admin.query<{ id: string }>(
            "insert into suppliers (tenant_id, name) values ($1, 'elektro-großhandel  Müller GmbH & Co. KG') returning id",
            [north.id],
          )
        ).rows[0]?.id,
      )
    const named = await plant()

    expect(await supplierOf()).toBe(named)
    await plant()
    expect(await supplierOf()).toBeNull()
  })
})

describe('the paper of an incoming invoice', () => {
  const pdf = '%PDF-1.7\nRechnung'

  it('is kept with it as it came, while it waits', async () => {
    const { id } = await entered()
    const path = `/incoming-invoices/${id}/file`

    await call('get', path, 404)
    await sendFile(`${path}?version=1`, pdf, 'Rechnung Müller.pdf').expect(201)
    expect(await one(id)).toMatchObject({ fileName: 'Rechnung Müller.pdf', version: 2 })

    const file = await request(app.getHttpServer())
      .get(path)
      .set('x-test-identity', bookkeeping)
      .buffer(true)
      .expect(200)

    expect(file.headers['content-type']).toBe('application/pdf')
    expect((file.body as Buffer).toString()).toBe(pdf)
    // A form open since before, and one decided on since.
    await sendFile(`${path}?version=1`, pdf, 'x.pdf').expect(409)
    await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 2 })
    await sendFile(`${path}?version=3`, `${pdf} 2`, 'x.pdf').expect(422)
    await expect(
      admin.query(`update incoming_invoices set file_name = 'y' where id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('waits for its invoice before it writes anything, as every step of an invoice does', async () => {
    const { id } = await entered()
    const other = await admin.connect()

    try {
      await other.query('begin')
      await other.query('select 1 from incoming_invoices where id = $1 for update', [id])

      const sent = sendFile(
        `/incoming-invoices/${id}/file?version=1`,
        `${pdf} gewartet`,
        'x.pdf',
      ).then(({ status }) => status)

      await whileWaiting(admin, sent, other)
      // Whoever holds the invoice writes on: that would wait for the file in turn.
      await other.query('update suppliers set name = name where id = $1', [supplier])
      await other.query('commit')
      expect(await sent).toBe(201)
    } finally {
      await other.query('rollback')
      other.release()
    }
  })

  it('may be a photo of a telephone in either of its formats', async () => {
    for (const brand of ['heic', 'mif1']) {
      const { id } = await entered({ number: `Foto ${brand}` })
      const photo = Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from(`ftyp${brand}`),
        Buffer.alloc(4),
        Buffer.from(`${brand}miaf`),
      ])

      await sendFile(`/incoming-invoices/${id}/file?version=1`, photo, 'Foto.heic').expect(201)
    }
  })

  it('rolls back the file and upload rows when there is no such invoice', async () => {
    const counts = async () =>
      (
        await admin.query(
          `select (select count(*) from files where tenant_id = $1) as files,
                (select count(*) from file_uploads where tenant_id = $1) as uploads`,
          [north.id],
        )
      ).rows
    const before = await counts()

    await sendFile(
      `/incoming-invoices/${newId<'incoming_invoice'>()}/file?version=1`,
      `${pdf} ohne Beleg`,
      'x.pdf',
    ).expect(404)

    expect(await counts()).toEqual(before)
  })

  it('is a PDF or a picture the scanner let through, and leaves nothing behind where it is not', async () => {
    const { id } = await entered()
    const path = `/incoming-invoices/${id}/file?version=1`
    const stored = () =>
      readdirSync(storageRoot, { recursive: true, withFileTypes: true }).filter((each) =>
        each.isFile(),
      ).length
    const before = stored()

    expect(said((await sendFile(path, ublInvoice, 'x.xml').expect(422)).body as Body)).toContain(
      'unter „E-Rechnungen“',
    )
    await sendFile(path, '%PDF-1.7 EICAR', 'x.pdf').expect(422)
    await sendFile(path, '', 'x.pdf').expect(400)
    expect(stored()).toBe(before)
    await sendFile(path, pdf, 'x.pdf', as(north.id, 'technician')).expect(403)
    await sendFile(path, pdf, 'x.pdf', as(south.id, 'owner')).expect(404)
    expect(await one(id)).toMatchObject({ fileName: null, version: 1 })
  })
})

describe('an incoming invoice approved', () => {
  it('is booked in the same moment: expense, input tax and what the business owes', async () => {
    const { id } = await approved()

    expect(await balances()).toEqual({ '1576': 19_000, '1600': -119_000, '3400': 100_000 })
    expect(await one(id)).toMatchObject({
      state: 'approved',
      openCents: 119_000,
      decidedBy: 'test',
    })

    const { rows } = await admin.query(
      'select booked_on::text as day, text from journal_entries where tenant_id = $1',
      [north.id],
    )

    // The day it came, when the supply was made and the invoice was there.
    expect(rows).toEqual([{ day: '2026-10-05', text: 'Eingangsrechnung R-4711' }])
  })

  it('deducts no tax of an invoice that lacks what it has to show, nor takes any back with the discount', async () => {
    const { id } = await approved({ particulars: ['seller', 'issued_on', 'number'] })

    // All of it is expense: the corrected invoice is entered in its place.
    expect(await balances()).toEqual({ '1600': -119_000, '3400': 119_000 })
    expect(await one(id)).toMatchObject({ taxWithheld: true })
    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-12',
      amountCents: 116_620,
      discountCents: 2_380,
    })
    expect(await balances()).toEqual({ '1200': -116_620, '3400': 116_620 })
  })

  it('keeps the two taxes of one invoice apart, when it is booked and when it is paid with a discount', async () => {
    const { id } = await approved({
      particulars: ['seller', 'issued_on', 'number'],
      positions: [
        part({ account: '3120', tax: 'reverse_charge', netCents: 1_000_000, taxCents: 0 }),
        part(),
      ],
    })

    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-12',
      amountCents: 1_096_620,
      discountCents: 22_380,
    })
    // That of section 13b is deducted and shrinks with the discount, the other one is neither.
    expect(await balances()).toEqual({
      '1200': -1_096_620,
      '1577': 186_200,
      '1787': -186_200,
      '3120': 980_000,
      '3400': 116_620,
    })
  })

  it('takes the tax of a credit note back, whatever the credit note shows', async () => {
    await approved({ creditNote: true, discounts: [], particulars: ['seller'] })
    expect(await balances()).toEqual({ '1576': -19_000, '1600': 119_000, '3400': -100_000 })
  })

  it('books the tax of section 13b on both sides', async () => {
    await approved({
      positions: [part({ account: '3120', tax: 'reverse_charge', taxCents: 0 })],
      discounts: [],
    })

    expect(await balances()).toEqual({
      '1577': 19_000,
      '1600': -100_000,
      '1787': -19_000,
      '3120': 100_000,
    })
  })

  it('books goods and a service from the EU with the tax the business owes itself (#1325)', async () => {
    await approved({
      suppliedOn: '2026-10-05',
      positions: [
        part({ account: '3425', tax: 'eu_standard', taxCents: 0 }),
        part({ account: '3420', tax: 'eu_reduced', netCents: 10_000, taxCents: 0 }),
        part({ account: '3123', tax: 'eu_service', netCents: 5_900, taxCents: 0 }),
      ],
    })
    expect(await balances()).toEqual({
      '1572': 700,
      '1574': 19_000,
      '1577': 1_121,
      '1600': -115_900,
      '1772': -700,
      '1774': -19_000,
      '1787': -1_121,
      '3123': 5_900,
      '3420': 10_000,
      '3425': 100_000,
    })
  })

  /** What stands on each account by the day it was booked on. */
  const bookedByDay = async () =>
    (
      await admin.query<{ day: string; account: string; cents: string }>(
        `select e.booked_on::text as day, l.account,
                sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end) as cents
           from journal_entries e join journal_lines l on l.entry_id = e.id
          group by 1, 2 order by 1, 2`,
      )
    ).rows.map((row) => [row.day, row.account, Number(row.cents)])

  it('stands in the transaction of the request, which takes it back as a whole (#1448)', async () => {
    const { id } = await entered({ number: 'R-GANZ' })
    const today = '2026-11-20' as IsoDate
    const failing = (write: (tx: TenantTransaction) => Promise<unknown>) =>
      database.forTenant({ tenantId: north.id, userId: 'owner' }, async (tx) => {
        await write(tx)
        throw new Error('something after it')
      })

    await expect(
      failing((tx) => enterIncomingInvoice(tx, north.id, invoice({ number: 'R-HALB' }), today)),
    ).rejects.toThrow('something after it')
    await expect(
      failing((tx) =>
        changeIncomingInvoice(tx, north.id, id, invoice({ number: 'R-ANDERS', version: 1 }), today),
      ),
    ).rejects.toThrow('something after it')

    const { rows } = await admin.query(
      `select number, version from incoming_invoices where number in ('R-GANZ', 'R-HALB', 'R-ANDERS')`,
    )

    expect(rows).toEqual([{ number: 'R-GANZ', version: 1 }])
  })

  it('books the tax of a service from the EU and that of the rest of the invoice each on its own day (#1349)', async () => {
    const { id } = await approved({
      suppliedOn: '2026-08-20',
      issuedOn: '2026-09-10',
      receivedOn: '2026-10-02',
      dueOn: null,
      positions: [
        part({ account: '3425', tax: 'eu_standard', taxCents: 0 }),
        part({ account: '3120', tax: 'reverse_charge', netCents: 20_000, taxCents: 0 }),
        part({ account: '3123', tax: 'eu_service', netCents: 5_900, taxCents: 0 }),
      ],
      discounts: [{ until: '2026-10-20', hundredths: 200 }],
    })

    expect(await bookedByDay()).toEqual([
      ['2026-08-20', '1577', 1_121],
      ['2026-08-20', '1787', -1_121],
      ['2026-09-10', '1574', 19_000],
      ['2026-09-10', '1577', 3_800],
      ['2026-09-10', '1774', -19_000],
      ['2026-09-10', '1787', -3_800],
      ['2026-10-02', '1600', -125_900],
      ['2026-10-02', '3120', 20_000],
      ['2026-10-02', '3123', 5_900],
      ['2026-10-02', '3425', 100_000],
    ])
    await call('post', `/incoming-invoices/${id}/cancellation`, 200, {
      version: 2,
      reason: 'Doppelt',
    })
    expect((await admin.query('select 1 from journal_entries')).rowCount).toBe(6)
    expect((await bookedByDay()).every(([, , cents]) => cents === 0)).toBe(true)
  })

  it('takes the tax of a service from the EU back with the discount, where it alone was booked apart (#1349)', async () => {
    const { id } = await approved({
      suppliedOn: '2026-08-20',
      issuedOn: '2026-09-10',
      receivedOn: '2026-10-02',
      dueOn: null,
      positions: [part({ account: '3123', tax: 'eu_service', netCents: 100_000, taxCents: 0 })],
      discounts: [{ until: '2026-10-20', hundredths: 200 }],
    })

    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-12',
      amountCents: 98_000,
      discountCents: 2_000,
    })
    expect(await balances()).toEqual({
      '1200': -98_000,
      '1577': 18_620,
      '1787': -18_620,
      '3123': 98_000,
    })
  })

  it('books the tax of section 13b with the invoice, and the rest when it came', async () => {
    const { id } = await approved({
      issuedOn: '2026-09-28',
      suppliedOn: '2026-09-25',
      receivedOn: '2026-10-02',
      dueOn: null,
      positions: [
        part({ account: '3120', tax: 'reverse_charge', taxCents: 0 }),
        part({ netCents: 10_000, taxCents: 1_900 }),
      ],
      discounts: [],
    })

    expect(await bookedByDay()).toEqual([
      ['2026-09-28', '1577', 19_000],
      ['2026-09-28', '1787', -19_000],
      ['2026-10-02', '1576', 1_900],
      ['2026-10-02', '1600', -111_900],
      ['2026-10-02', '3120', 100_000],
      ['2026-10-02', '3400', 10_000],
    ])
    await call('post', `/incoming-invoices/${id}/cancellation`, 200, {
      version: 2,
      reason: 'Doppelt',
    })
    expect((await bookedByDay()).every(([, , cents]) => cents === 0)).toBe(true)
  })

  it('books both at once where a closed month moves them to the same day', async () => {
    await admin.query(
      'insert into journal_periods (tenant_id, year, month) values ($1, 2026, 9), ($1, 2026, 10)',
      [north.id],
    )
    await approved({
      issuedOn: '2026-09-28',
      suppliedOn: '2026-09-25',
      receivedOn: '2026-10-02',
      positions: [part({ account: '3120', tax: 'reverse_charge', taxCents: 0 })],
      discounts: [],
    })

    const { rows } = await admin.query(
      `select e.booked_on::text as day, l.account, l.amount_cents::int as cents
         from journal_entries e join journal_lines l on l.entry_id = e.id
        where l.account in ('1577', '1787') order by l.account`,
    )

    expect((await admin.query('select 1 from journal_entries')).rowCount).toBe(1)
    expect(rows).toEqual([
      { day: '2026-11-01', account: '1577', cents: 19_000 },
      { day: '2026-11-01', account: '1787', cents: 19_000 },
    ])
  })

  it('books into the first open month where its own is closed', async () => {
    await admin.query(
      'insert into journal_periods (tenant_id, year, month) values ($1, 2026, 10)',
      [north.id],
    )
    await approved()

    const { rows } = await admin.query(
      'select booked_on::text as day, document_date::text as document from journal_entries',
    )

    expect(rows).toEqual([{ day: '2026-11-01', document: '2026-10-02' }])
  })

  it('is approved once, also by two at once', async () => {
    const { id } = await entered()
    const answers = await Promise.all(
      [owner, bookkeeping].map((who) =>
        request(app.getHttpServer())
          .post(`/incoming-invoices/${id}/approval`)
          .set('x-test-identity', who)
          .send({ version: 1 }),
      ),
    )

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409])
    expect((await balances())['1600']).toBe(-119_000)
  })

  it('stays as it is, for whoever owns the tables as well', async () => {
    const { id } = await approved()

    for (const statement of [
      `update incoming_invoices set gross_cents = 1, net_cents = 1, tax_cents = 0 where id = '${id}'`,
      `update incoming_invoices set state = 'entered', journal_entry_id = null where id = '${id}'`,
      `delete from incoming_invoice_positions where invoice_id = '${id}'`,
      `update incoming_invoice_positions set net_cents = 1 where invoice_id = '${id}'`,
      `delete from incoming_invoices where id = '${id}'`,
    ]) {
      await expect(admin.query(statement), statement).rejects.toMatchObject({ code: '23514' })
    }
  })

  it('takes no part somebody adds while it is being decided on', async () => {
    const { id } = await entered()
    const other = await admin.connect()

    try {
      await other.query('begin')
      await other.query(
        `update incoming_invoices
            set state = 'rejected', reason = 'x', decided_by = 'x', decided_at = now(), version = version + 1
          where id = $1`,
        [id],
      )

      const added = admin.query(
        `insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents)
         values ($1, $2, 9, '3400', 'none', 1, 0)`,
        [north.id, id],
      )

      await whileWaiting(admin, added, other)
      await other.query('commit')
      await expect(added).rejects.toMatchObject({ code: '23514' })
    } finally {
      await other.query('rollback')
      other.release()
    }
  })

  it('is cancelled with a reason, which takes its booking back', async () => {
    const { id } = await approved()

    expect(
      said(await call('post', `/incoming-invoices/${id}/cancellation`, 422, { version: 2 })),
    ).toContain('Grund')
    await call('post', `/incoming-invoices/${id}/cancellation`, 200, {
      version: 2,
      reason: 'Ware zurückgeschickt',
    })
    expect(await balances()).toEqual({})
    expect(await one(id)).toMatchObject({ state: 'cancelled', reason: 'Ware zurückgeschickt' })
    // It may come again, corrected.
    await entered()
  })
})

describe('an incoming invoice paid', () => {
  it('is settled with its discount, which takes back its share of the tax', async () => {
    const { id } = await approved()
    const pay = (body: Body, status: number) =>
      call('post', `/incoming-invoices/${id}/payments`, status, body)
    const whole = { version: 2, paidOn: '2026-10-12', amountCents: 116_620, discountCents: 2_380 }

    expect(said(await pay({ ...whole, paidOn: '2026-10-13' }, 422))).toContain('Skontofrist vorbei')
    expect(said(await pay({ ...whole, discountCents: 2_381 }, 422))).toContain('mehr')
    expect(
      said(await pay({ ...whole, amountCents: 100_000, discountCents: 3_000 }, 422)),
    ).toContain('mehr Skonto')
    await pay(whole, 201)
    expect(await balances()).toEqual({ '1200': -116_620, '1576': 18_620, '3400': 98_000 })
    expect(await one(id)).toMatchObject({ openCents: 0, version: 3 })
    // The same request sent again after a lost answer pays nothing more.
    await pay(whole, 409)
    expect((await balances())['1200']).toBe(-116_620)
  })

  it('is not written on an invoice somebody is cancelling', async () => {
    const { id } = await approved()
    const other = await admin.connect()

    try {
      await other.query('begin')
      await other.query(
        `update incoming_invoices
            set state = 'cancelled', reason = 'x', version = version + 1
          where id = $1`,
        [id],
      )

      const paid = admin.query(
        `insert into incoming_payments (tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
         select tenant_id, id, '2026-10-12', 1, 0, journal_entry_id from incoming_invoices where id = $1`,
        [id],
      )

      await whileWaiting(admin, paid, other)
      await other.query('commit')
      await expect(paid).rejects.toMatchObject({ code: '23514' })
    } finally {
      await other.query('rollback')
      other.release()
    }
  })

  it('takes one discount between the payments of its parts, and not one with each', async () => {
    const { id } = await approved()
    const pay = (version: number, amountCents: number, discountCents: number, status: number) =>
      call('post', `/incoming-invoices/${id}/payments`, status, {
        version,
        paidOn: '2026-10-12',
        amountCents,
        discountCents,
      })

    expect(said(await pay(2, 50_000, 2_380, 422))).toContain('mehr Skonto')
    await pay(2, 50_000, 1_020, 201)
    expect(said(await pay(3, 65_600, 2_380, 422))).toContain('mehr Skonto')
    await pay(3, 66_620, 1_360, 201)
    expect(await one(id)).toMatchObject({ openCents: 0 })
    // 23,80 off the whole, as with one payment.
    expect(await balances()).toEqual({ '1200': -116_620, '1576': 18_620, '3400': 98_000 })
  })

  it('brings with the rest what the first payment in time left out', async () => {
    const { id } = await approved()
    const pay = (version: number, amountCents: number, discountCents: number, status: number) =>
      call('post', `/incoming-invoices/${id}/payments`, status, {
        version,
        paidOn: '2026-10-12',
        amountCents,
        discountCents,
      })

    await pay(2, 50_000, 0, 201)
    expect(said(await pay(3, 66_619, 2_381, 422))).toContain('mehr Skonto')
    await pay(3, 66_620, 2_380, 201)
    expect(await balances()).toEqual({ '1200': -116_620, '1576': 18_620, '3400': 98_000 })
  })

  it('is refused whole where a list is too long, and turned down by nobody without a reason', async () => {
    const position = { account: '3400', tax: 'standard', netCents: 100, taxCents: 19, jobId: null }

    expect(
      said(
        await call(
          'post',
          '/incoming-invoices',
          422,
          invoice({ positions: Array.from({ length: 101 }, () => position) }),
          office,
        ),
      ),
    ).toContain('höchstens 100')
    expect(
      said(
        await call(
          'post',
          '/incoming-invoices',
          422,
          invoice({
            discounts: Array.from({ length: 11 }, () => ({ until: '2026-10-12', hundredths: 100 })),
          }),
          office,
        ),
      ),
    ).toContain('höchstens zehn')

    const { id } = await entered()

    await expect(
      admin.query(
        "update incoming_invoices set state = 'rejected', decided_at = now() where id = $1",
        [id],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'incoming_invoices_reason_given' })
  })

  it('takes the discount of its own day with each payment, where there are two', async () => {
    const { id } = await approved({
      discounts: [
        { until: '2026-10-12', hundredths: 300 },
        { until: '2026-10-26', hundredths: 200 },
      ],
    })
    const pay = (
      version: number,
      paidOn: string,
      amountCents: number,
      discountCents: number,
      status: number,
    ) =>
      call('post', `/incoming-invoices/${id}/payments`, status, {
        version,
        paidOn,
        amountCents,
        discountCents,
      })

    await pay(2, '2026-10-12', 50_000, 1_546, 201)
    expect(said(await pay(3, '2026-10-20', 66_104, 1_350, 422))).toContain('mehr Skonto')
    await pay(3, '2026-10-20', 66_105, 1_349, 201)
    expect(await one(id)).toMatchObject({ openCents: 0 })
  })

  it('names each discount with its last day and its cents, on the amount it is reckoned on', async () => {
    const { id } = await approved({
      discounts: [
        { until: '2026-10-24', hundredths: 200, baseCents: 10_000 },
        { until: '2026-10-12', hundredths: 300 },
      ],
    })

    // The 24th of October 2026 is a Saturday.
    expect((await one(id))['discountSteps']).toEqual([
      {
        until: '2026-10-12',
        hundredths: 300,
        baseCents: null,
        lastDay: '2026-10-12',
        cents: 3_570,
      },
      {
        until: '2026-10-24',
        hundredths: 200,
        baseCents: 10_000,
        lastDay: '2026-10-26',
        cents: 200,
      },
    ])
    expect(
      said(
        await call('post', `/incoming-invoices/${id}/payments`, 422, {
          version: 2,
          paidOn: '2026-10-26',
          amountCents: 116_620,
          discountCents: 2_380,
        }),
      ),
    ).toContain('mehr Skonto')
  })

  it('takes the input tax back with the discount, whatever the business says of itself since', async () => {
    const { id } = await approved()

    await call('post', '/settings/parameters', 201, {
      key: 'small_business.claimed',
      from: '2026-01-01',
      value: 1,
    })
    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-12',
      amountCents: 116_620,
      discountCents: 2_380,
    })
    await admin.query("delete from tenant_parameters where key = 'small_business.claimed'")
    expect(await balances()).toEqual({ '1200': -116_620, '1576': 18_620, '3400': 98_000 })
  })

  it('takes no tax back with the discount that a small business never deducted', async () => {
    await call('post', '/settings/parameters', 201, {
      key: 'small_business.claimed',
      from: '2026-01-01',
      value: 1,
    })

    const { id } = await approved({
      positions: [part({ account: '3120', tax: 'reverse_charge', taxCents: 0 })],
    })

    // Nothing is withheld from it, whatever an invoice lacks.
    const lacking = await entered({ number: 'R-4712', particulars: ['seller'] })

    expect(await one(lacking.id)).toMatchObject({ taxCents: 19_000, taxWithheld: false })
    // It owes the tax of section 13b, and has nothing to set against it.
    expect(await balances()).toEqual({ '1600': -100_000, '1787': -19_000, '3120': 119_000 })
    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-12',
      amountCents: 98_000,
      discountCents: 2_000,
    })
    await admin.query("delete from tenant_parameters where key = 'small_business.claimed'")
    expect(await balances()).toEqual({ '1200': -98_000, '1787': -18_620, '3120': 116_620 })
  })

  it('is paid in parts, and no more than is open', async () => {
    const { id } = await approved()
    const pay = (version: number, amountCents: number, status: number) =>
      call('post', `/incoming-invoices/${id}/payments`, status, {
        version,
        paidOn: '2026-11-02',
        amountCents,
      })

    await pay(2, 100_000, 201)
    expect(said(await pay(3, 19_001, 422))).toContain('mehr, als auf der Rechnung noch offen ist')
    await pay(3, 19_000, 201)
    expect(await balances()).toEqual({ '1200': -119_000, '1576': 19_000, '3400': 100_000 })
  })

  it('gives the money back when the payment was wrong, and can then be cancelled', async () => {
    const { id } = await approved()
    const payment = await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-11-02',
      amountCents: 119_000,
    })
    const back = `/incoming-invoices/${id}/payments/${String(payment['id'])}/cancellation`

    expect(
      said(
        await call('post', `/incoming-invoices/${id}/cancellation`, 422, {
          version: 3,
          reason: 'Falsch',
        }),
      ),
    ).toContain('Erst die Zahlung stornieren')
    await call('post', back, 200)
    expect(said(await call('post', back, 422))).toContain('schon storniert')
    expect((await balances())['1200']).toBeUndefined()
    expect(await one(id)).toMatchObject({ openCents: 119_000, version: 4 })
    await call('post', `/incoming-invoices/${id}/cancellation`, 200, {
      version: 4,
      reason: 'Falsch',
    })
    expect(await balances()).toEqual({})
  })

  it('may be cancelled in any order where the holidays were set anew since', async () => {
    const holidays = async (state: string) => {
      await admin.query('delete from holiday_settings where tenant_id = $1', [north.id])
      await admin.query('insert into holiday_settings (tenant_id, state) values ($1, $2)', [
        north.id,
        state,
      ])
    }

    // The 18th of November is a day off in Saxony, and the discount goes on for a day.
    await holidays('DE-SN')

    try {
      const { id } = await approved({ discounts: [{ until: '2026-11-18', hundredths: 200 }] })
      const pay = async (version: number, amountCents: number, discountCents: number) =>
        String(
          (
            await call('post', `/incoming-invoices/${id}/payments`, 201, {
              version,
              paidOn: '2026-11-19',
              amountCents,
              discountCents,
            })
          )['id'],
        )
      const payments = [await pay(2, 58_310, 1_190), await pay(3, 58_310, 1_190)]

      await holidays('DE-BY')

      for (const payment of payments) {
        await call('post', `/incoming-invoices/${id}/payments/${payment}/cancellation`, 200)
      }

      expect(await one(id)).toMatchObject({ openCents: 119_000 })
    } finally {
      await admin.query('delete from holiday_settings where tenant_id = $1', [north.id])
    }
  })

  it('requires cancelling the payment that took the shared discount first', async () => {
    const { id } = await approved()
    const pay = (version: number, amountCents: number, discountCents: number) =>
      call('post', `/incoming-invoices/${id}/payments`, 201, {
        version,
        paidOn: '2026-10-12',
        amountCents,
        discountCents,
      })
    const first = await pay(2, 59_500, 0)
    const second = await pay(3, 57_120, 2_380)
    const cancel = (payment: Body, status: number) =>
      call(
        'post',
        `/incoming-invoices/${id}/payments/${String(payment['id'])}/cancellation`,
        status,
      )
    const before = await balances()

    expect(said(await cancel(first, 422))).toContain('zuerst die andere stornieren')
    expect(await balances()).toEqual(before)
    expect(await one(id)).toMatchObject({ openCents: 0, version: 4 })
    await cancel(second, 200)
    await cancel(first, 200)
    expect(await one(id)).toMatchObject({ openCents: 119_000, version: 6 })
  })

  it('brings the money of a credit note in', async () => {
    const { id } = await approved({ creditNote: true, discounts: [] })

    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-11-02',
      amountCents: 119_000,
    })
    expect(await balances()).toEqual({ '1200': 119_000, '1576': -19_000, '3400': -100_000 })
  })

  it('is proposed by the day to pay it, and left out once it is settled', async () => {
    vi.setSystemTime(new Date('2026-11-11T09:00:00Z'))
    const day = (ahead: number) => addDays('2026-11-11', ahead)
    const issued = { issuedOn: day(-10), suppliedOn: day(-10), receivedOn: day(-9) }

    await approved({ ...issued, number: 'spät', dueOn: day(20), discounts: [] })
    await approved({
      ...issued,
      number: 'skonto',
      dueOn: day(30),
      discounts: [{ until: day(5), hundredths: 200 }],
    })
    await approved({
      ...issued,
      number: 'vorher',
      dueOn: day(3),
      discounts: [{ until: day(20), hundredths: 200 }],
    })
    await approved({ ...issued, number: 'offen', dueOn: null, discounts: [] })
    await approved({ ...issued, number: 'fällig', dueOn: day(-1), discounts: [] })
    const { id } = await approved({ ...issued, number: 'bezahlt', dueOn: day(1), discounts: [] })

    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: day(-1),
      amountCents: 119_000,
    })
    await entered({ ...issued, number: 'wartet', dueOn: null, discounts: [] })

    // Paid in half, and once by mistake: what is open is what the payments that count leave.
    const half = await approved({
      ...issued,
      number: 'halb',
      dueOn: day(40),
      discounts: [{ until: day(6), hundredths: 200 }],
    })
    const wrong = await call('post', `/incoming-invoices/${half.id}/payments`, 201, {
      version: 2,
      paidOn: day(-1),
      amountCents: 119_000,
    })

    await call(
      'post',
      `/incoming-invoices/${half.id}/payments/${String(wrong['id'])}/cancellation`,
      200,
    )
    await call('post', `/incoming-invoices/${half.id}/payments`, 201, {
      version: 4,
      paidOn: day(-1),
      amountCents: 59_500,
    })

    const proposed = (await call('get', '/incoming-invoices/proposal', 200)) as unknown as Body[]

    expect(
      proposed.map((each) => [
        each['number'],
        each['openCents'],
        each['discountCents'],
        each['overdue'],
      ]),
    ).toEqual([
      ['fällig', 119_000, 0, true],
      // Due before its discount ends, it goes by the day it is due.
      ['vorher', 119_000, 2_380, false],
      ['skonto', 119_000, 2_380, false],
      // The first half was paid in time and left its discount out.
      ['halb', 59_500, 2_380, false],
      ['spät', 119_000, 0, false],
      ['offen', 119_000, 0, false],
    ])
  })
})

describe('the deadline of an invoice to pay', () => {
  it('is the last day with a discount, then the due day, and drops once it is paid', async () => {
    const today = '2026-10-23'
    vi.setSystemTime(new Date(`${today}T09:00:00Z`))
    await admin.query("insert into holiday_settings (tenant_id, state) values ($1, 'DE-SN')", [
      north.id,
    ])
    const day = (ahead: number) => addDays(today, ahead)
    const issued = { issuedOn: day(-10), suppliedOn: day(-10), receivedOn: day(-9) }
    const due = async () =>
      (
        (await call('get', '/deadlines?status=open', 200, {}, owner))['rows'] as {
          kind: string
          dueOn: string
          source: { incomingInvoiceId: string }
        }[]
      )
        .filter((row) => row.kind === 'incoming_invoice.payment')
        .map((row) => [row.source.incomingInvoiceId, row.dueOn])
    const run = (on: string) =>
      runDeadlinesOf({ database }, north.id, new Date(`${on}T06:00:00.000Z`))
    const { id } = await approved({
      ...issued,
      number: 'frist',
      dueOn: day(20),
      // The discount is over, and the due day is left.
      discounts: [{ until: day(-5), hundredths: 200 }],
    })
    const discounted = await approved({
      ...issued,
      number: 'frist 2',
      dueOn: day(20),
      discounts: [{ until: '2026-10-24', hundredths: 200 }],
    })

    await approved({ ...issued, number: 'frist 3', dueOn: null, discounts: [] })
    await approved({ ...issued, number: 'frist 4', dueOn: day(9), discounts: [], creditNote: true })
    await entered({ ...issued, number: 'frist 5', dueOn: day(9), discounts: [] })
    await run(today)

    const found = new Map((await due()) as [string, string][])

    expect([...found.keys()].sort()).toEqual([id, discounted.id].sort())
    expect(found.get(id)).toBe(day(20))
    // A day on a weekend moves to the next working day.
    expect(found.get(discounted.id)).toBe('2026-10-26')

    await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: today,
      amountCents: 119_000,
    })
    await run(today)
    expect((await due()).map(([invoiceId]) => invoiceId)).toEqual([discounted.id])

    // Whoever may not see what the business owes sees no deadline of it.
    const reader = JSON.stringify({
      userId: 'gerd',
      tenantId: north.id,
      roles: ['office'],
      rights: ['deadline.read', 'payment.read'],
    })
    const { rows } = (await call('get', '/deadlines?status=all', 200, {}, reader)) as {
      rows: { kind: string }[]
    }

    expect(rows.some((row) => row.kind === 'incoming_invoice.payment')).toBe(false)
    await admin.query('delete from holiday_settings where tenant_id = $1', [north.id])
  })

  it('uses the next working day for a holiday due date even without a discount', async () => {
    await admin.query("insert into holiday_settings (tenant_id, state) values ($1, 'DE-SN')", [
      north.id,
    ])

    try {
      const { id } = await approved({ dueOn: '2026-11-18', discounts: [] })
      vi.setSystemTime(new Date('2026-11-19T09:00:00Z'))
      const proposed = async () =>
        ((await call('get', '/incoming-invoices/proposal', 200)) as unknown as Body[]).find(
          (row) => row['id'] === id,
        )

      // Said alike in what to pay, in the list and on the invoice itself.
      const listed = async () =>
        ((await call('get', '/incoming-invoices', 200))['invoices'] as Body[])[0]

      expect(await proposed()).toMatchObject({ payBy: '2026-11-19', overdue: false })
      expect(await listed()).toMatchObject({ id, overdue: false })
      expect(await one(id)).toMatchObject({ overdue: false })
      vi.setSystemTime(new Date('2026-11-20T09:00:00Z'))
      expect(await proposed()).toMatchObject({ payBy: '2026-11-19', overdue: true })
      expect(await listed()).toMatchObject({ id, overdue: true })
      expect(await one(id)).toMatchObject({ overdue: true })
    } finally {
      await admin.query('delete from holiday_settings where tenant_id = $1', [north.id])
    }
  })

  it('assigns the payment task to an invoice reader and keeps it off other devices', async () => {
    vi.setSystemTime(new Date('2026-10-23T09:00:00Z'))
    await shipRoles(admin, north.id)
    await admin.query(
      `insert into auth_users (id, name, email) values
         ('pay-owner', 'Zahlungsbüro', 'pay-owner@example.de'),
         ('pay-tech', 'Techniker', 'pay-tech@example.de')`,
    )
    await admin.query(
      `insert into memberships (tenant_id, user_id, roles) values
         ($1, 'pay-owner', array['owner']), ($1, 'pay-tech', array['technician'])`,
      [north.id],
    )
    await admin.query(
      `insert into deadline_settings (tenant_id, kind, responsible_user_id)
       values ($1, 'incoming_invoice.payment', 'pay-tech')`,
      [north.id],
    )
    const { id } = await approved({ dueOn: '2026-10-26', discounts: [] })
    await runDeadlinesOf({ database }, north.id, new Date())

    const { rows: found } = await call('get', '/deadlines?status=open', 200)
    const deadline = (found as Body[]).find(
      (row) => (row['source'] as Body)['incomingInvoiceId'] === id,
    )
    expect(deadline).toMatchObject({
      responsible: { userId: 'pay-owner' },
      taskId: expect.any(String),
    })
    const taskId = deadline?.['taskId']
    const who = (read: boolean) =>
      JSON.stringify({
        userId: read ? 'pay-owner' : 'pay-tech',
        tenantId: north.id,
        roles: [read ? 'owner' : 'technician'],
        rights: [
          'sync.read',
          'job.read.all',
          'task.read',
          ...(read ? ['incoming_invoice.read'] : []),
        ],
      })
    const pulled = async (read: boolean) => {
      const { changes } = await call('get', '/sync?since=0', 200, {}, who(read))
      return (changes as { entity: string; rows: Body[] }[])
        .find(({ entity }) => entity === 'tasks')
        ?.rows.find((row) => row['id'] === taskId)
    }

    expect(await pulled(true)).toMatchObject({
      assigneeUserId: 'pay-owner',
      title: 'Lieferant bezahlen: Elektro Großhandel Müller, R-4711',
    })
    expect(await pulled(false)).toBeUndefined()

    // Nor is it handed to somebody without the right in the list.
    await request(app.getHttpServer())
      .patch(`/deadlines/${String(deadline?.['id'])}`)
      .set('x-test-identity', owner)
      .send({ responsibleUserId: 'pay-tech' })
      .expect(422)
      .expect(({ body }) => {
        expect(said(body as Body)).toContain('darf nicht sehen, worum es bei dieser Frist geht')
      })
    // Nor to the person of the settings, once nobody in particular answers for it.
    await request(app.getHttpServer())
      .patch(`/deadlines/${String(deadline?.['id'])}`)
      .set('x-test-identity', owner)
      .send({ responsibleUserId: null })
      .expect(200)
    expect(await pulled(true)).toMatchObject({ assigneeUserId: 'pay-owner' })

    // The mail of the day it is due names the same, and goes to nobody without the right either.
    const mailed = () =>
      database.forTenant({ tenantId: north.id }, (tx) =>
        taskStillDue(tx, north.id, {
          kind: 'task_due',
          taskId: String(taskId) as never,
          dueOn: '2026-10-26',
        }),
      )
    const given = (userId: string) =>
      admin.query('update tasks set assignee_user_id = $1 where id = $2', [userId, taskId])

    expect(await mailed()).toMatchObject({ assignee: 'pay-owner' })
    await given('pay-tech')
    expect(await mailed()).toBeNull()
    await given('pay-owner')

    // An older payment task may outlive its deadline after the due date moves.
    await admin.query(
      "update tasks set title = 'Lieferant bezahlen: Müller, R-4711' where id = $1",
      [taskId],
    )
    await admin.query('update deadlines set task_id = null where task_id = $1', [taskId])
    expect(await pulled(true)).toMatchObject({ title: 'Lieferant bezahlen: Müller, R-4711' })
    expect(await pulled(false)).toBeUndefined()
    await given('pay-tech')
    expect(await mailed()).toBeNull()

    // One somebody wrote is no task of a deadline, whatever its title says.
    const byHand = newId<'task'>()

    await database.forTenant({ tenantId: north.id, userId: 'pay-owner' }, (tx) =>
      tx.insert(tasks).values({
        id: byHand,
        tenantId: north.id,
        title: 'Lieferant bezahlen: bar an der Theke',
        assigneeUserId: 'pay-tech',
        dueOn: '2026-10-26',
      }),
    )

    const { changes } = await call('get', '/sync?since=0', 200, {}, who(false))

    expect(
      (changes as { entity: string; rows: Body[] }[])
        .find(({ entity }) => entity === 'tasks')
        ?.rows.map((row) => row['id']),
    ).toEqual([byHand])
  })

  it('opens again once a payment is taken back, also where it was marked done by hand', async () => {
    vi.setSystemTime(new Date('2026-10-23T09:00:00Z'))

    // All on one day, the invoice too: no day tells the engine that it is owed again.
    const { id } = await approved({
      issuedOn: '2026-10-23',
      suppliedOn: '2026-10-23',
      receivedOn: '2026-10-23',
      dueOn: '2026-10-26',
      discounts: [],
    })
    const run = () => runDeadlinesOf({ database }, north.id, new Date())
    const found = async () =>
      (
        await admin.query<{ id: string; status: string; task: string | null }>(
          `select d.id, d.status, t.status as task
             from deadlines d left join tasks t on t.id = d.task_id where d.source_id = $1`,
          [id],
        )
      ).rows[0]

    await run()
    await call('post', `/deadlines/${String((await found())?.id)}/done`, 201, {
      dueOn: '2026-10-26',
    })

    const payment = await call('post', `/incoming-invoices/${id}/payments`, 201, {
      version: 2,
      paidOn: '2026-10-23',
      amountCents: 119_000,
    })

    await run()
    expect((await found())?.status).toBe('done')
    await call(
      'post',
      `/incoming-invoices/${id}/payments/${String(payment['id'])}/cancellation`,
      200,
    )
    await run()
    expect(await found()).toMatchObject({ status: 'open', task: 'open' })
  })
})

describe('an invoice paid out of the cash', () => {
  const cash = (cents: number, on = '2026-11-01') =>
    call('post', '/cash-book', 201, {
      key: newId<'cash-entry'>(),
      kind: 'contribution',
      on,
      amountCents: cents,
      text: '',
    })
  const pay = (id: string, status: number, change: Body = {}, who?: string) =>
    call(
      'post',
      `/incoming-invoices/${id}/payments`,
      status,
      { version: 2, paidOn: '2026-11-02', amountCents: 119_000, from: 'cash', ...change },
      ...(who === undefined ? [] : [who]),
    )
  const book = async (month = '2026-11') =>
    (await call('get', `/cash-book?month=${month}`, 200)) as {
      lines: Body[]
      todayCents: number
    }

  it('stands in the cash book with the supplier and its number, and in no bank', async () => {
    await cash(150_000)

    const { id } = await approved()

    await pay(id, 201)
    expect((await book()).lines).toMatchObject([
      { number: 1, kind: 'contribution' },
      {
        number: 2,
        kind: 'supplier',
        on: '2026-11-02',
        amountCents: -119_000,
        balanceCents: 31_000,
        invoiceNumber: 'R-4711',
        supplierName: 'Elektro Großhandel Müller',
      },
    ])
    expect(await balances()).toMatchObject({ '1000': 31_000, '1576': 19_000, '3400': 100_000 })
    // Not a single line on the bank, not even two that cancel out.
    const { rows } = await admin.query<{ lines: number }>(
      "select count(*)::int as lines from journal_lines where tenant_id = $1 and account = '1200'",
      [north.id],
    )

    expect(rows[0]?.lines).toBe(0)
    expect(await one(id)).toMatchObject({ openCents: 0, payments: [{ cashNumber: 2 }] })
  })

  it('is refused with what the cash holds, and nothing is paid', async () => {
    await cash(100_000)

    const { id } = await approved()

    expect(said(await pay(id, 422))).toMatch(/am 02\.11\.2026 unter null.*1\.000,00\s€ darin/)
    expect(await one(id)).toMatchObject({ openCents: 119_000, payments: [], version: 2 })
    expect((await book()).lines).toHaveLength(1)
    expect(said(await pay(id, 422, { from: 'till' }))).toContain('über die Bank oder aus der Kasse')
  })

  it('takes the discount of its day, and goes back by its line alone', async () => {
    await cash(150_000, '2026-10-01')

    const { id } = await approved()
    const payment = await pay(id, 201, {
      paidOn: '2026-10-09',
      amountCents: 116_620,
      discountCents: 2_380,
    })
    const line = (await book('2026-10')).lines[1] as { id: string; amountCents: number }

    expect(line.amountCents).toBe(-116_620)
    expect(
      said(
        await call(
          'post',
          `/incoming-invoices/${id}/payments/${String(payment['id'])}/cancellation`,
          422,
        ),
      ),
    ).toContain('im Kassenbuch, mit der Zeile Nr. 2')

    await call('post', `/cash-book/${line.id}/reversal`, 201)
    expect((await book()).todayCents).toBe(150_000)
    expect(await balances()).toMatchObject({ '1000': 150_000, '1600': -119_000, '3400': 100_000 })

    const open = await one(id)

    expect(open).toMatchObject({ openCents: 119_000, payments: [{ cancelledBy: 'test' }] })

    // The account moves on the day of the line that takes it back.
    const { rows } = await admin.query<{ same: boolean }>(
      `select bool_and(j.booked_on = c."on") as same
         from cash_entries c, journal_entries j
        where c.kind = 'reversal' and j.kind = 'reversal'`,
    )

    expect(rows).toEqual([{ same: true }])
  })

  it('brings the money of a credit note into the cash', async () => {
    const { id } = await approved({ creditNote: true, discounts: [] })

    await pay(id, 201)
    expect((await book()).lines).toMatchObject([{ kind: 'supplier', amountCents: 119_000 }])
  })

  it('is refused above what a line of the cash book holds', async () => {
    const { id } = await approved({
      creditNote: true,
      discounts: [],
      positions: [part({ netCents: 2_000_000_000, taxCents: 380_000_000 })],
    })

    expect(said(await pay(id, 422, { amountCents: 2_147_483_648 }))).toContain('21.474.836,47')
    expect(await one(id)).toMatchObject({ payments: [], version: 2 })
    await pay(id, 201, { amountCents: 2_147_483_647 })
  })

  it('is let through and paid in one step by whoever may do both, or not at all', async () => {
    await cash(100_000)

    const { id } = await entered()
    const step = { version: 1, approve: true }

    await pay(id, 403, step, office)
    expect(said(await pay(id, 422, step))).toContain('unter null')
    // Too little in the cash: not let through either.
    expect(await one(id)).toMatchObject({ state: 'entered', version: 1 })
    await cash(50_000)
    await pay(id, 201, step)
    expect(await one(id)).toMatchObject({ state: 'approved', openCents: 0, decidedBy: 'test' })
    expect((await book()).lines).toHaveLength(3)
  })

  it('stays in the cash book while a later payment holds the discount it had left out', async () => {
    await cash(150_000)

    const { id } = await approved()
    const paidOn = '2026-10-12'

    await cash(50_000, paidOn)
    await pay(id, 201, { paidOn, amountCents: 50_000, discountCents: 0 })
    await pay(id, 201, {
      version: 3,
      paidOn,
      amountCents: 66_620,
      discountCents: 2_380,
      from: 'bank',
    })

    const line = (await book('2026-10')).lines.find((each) => each['kind'] === 'supplier')

    expect(said(await call('post', `/cash-book/${String(line?.['id'])}/reversal`, 422))).toContain(
      'zuerst die andere stornieren',
    )
    expect(await one(id)).toMatchObject({ openCents: 0 })
  })

  it('is paid once, where two pay it at the same moment', async () => {
    await cash(300_000)

    const { id } = await approved()
    const answers = await Promise.all(
      [1, 2].map(() =>
        request(app.getHttpServer())
          .post(`/incoming-invoices/${id}/payments`)
          .set('x-test-identity', owner)
          .send({ version: 2, paidOn: '2026-11-02', amountCents: 119_000, from: 'cash' }),
      ),
    )

    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409])
    expect((await book()).lines).toHaveLength(2)
  })
})

describe('who may', () => {
  it('enter one without letting it through: the office; approve it: the owner and the bookkeeping', async () => {
    const { id } = await entered()

    await call('post', `/incoming-invoices/${id}/approval`, 403, { version: 1 }, office)
    await call('post', `/incoming-invoices/${id}/rejection`, 403, { version: 1 }, office)
    await call('get', '/incoming-invoices', 403, {}, as(north.id, 'technician'))
    await call('get', '/incoming-invoices/proposal', 403, {}, as(north.id, 'technician'))
    await call('post', '/incoming-invoices', 403, invoice(), as(north.id, 'technician'))
    await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 1 }, bookkeeping)
  })

  it('sees, changes and pays only what its own business got', async () => {
    const { id } = await approved()
    const other = as(south.id, 'owner')

    await call('get', `/incoming-invoices/${id}`, 404, {}, other)
    await call(
      'post',
      `/incoming-invoices/${id}/cancellation`,
      404,
      { version: 2, reason: 'x' },
      other,
    )
    await call(
      'post',
      `/incoming-invoices/${id}/payments`,
      404,
      { version: 2, paidOn: '2026-11-02', amountCents: 1 },
      other,
    )
    expect(await call('get', '/incoming-invoices', 200, {}, other)).toEqual({
      invoices: [],
      more: false,
    })
    expect(await call('get', '/incoming-invoices?state=approved', 200)).toMatchObject({
      invoices: [{ id, openCents: 119_000 }],
    })
    await call('get', '/incoming-invoices?state=much', 400)
  })
})
