import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { HttpException, type INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  berlinClock,
  type DocumentId,
  type IsoDate,
  type RoleKey,
  type TenantId,
} from '@opengewerk/domain'
import { invoiceParticulars } from '@opengewerk/domain/incoming-invoice'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { FirmDocuments } from '../tax-firm/documents.js'
import { periodsPage } from '../tax-firm/reading.js'
import { ApiModule } from './api.module.js'
import { DocumentFiles } from './document-files.js'
import { testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * What a connected tax firm reads (#352), through HTTP: the journal in pairs,
 * the accounts and balances, what was open on a day, the months and the
 * documents with their files, each behind its scope and in the own business.
 * The suite of the contract itself runs against the same application where
 * `CONTRACT_DIRECTORY` names a checkout of it, as in the CI.
 */

// One fixed day: reminders, the base rate and the form of the VAT return depend on it.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-17T10:00:00Z') })

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
/** Buys in the EU and pays suppliers, apart from what the others count. */
const west = newId<'tenant'>() as TenantId
const somebody = (tenantId: TenantId, userId: string, ...roles: RoleKey[]) =>
  JSON.stringify({ userId, tenantId, roles })
const owner = somebody(north, 'moritz', 'owner')
const office = somebody(north, 'britta', 'office')
const origin = 'https://nord.example.de'
const today = berlinClock(new Date()).day
const year = today.slice(0, 4)
const everything = ['read:ledger', 'read:documents', 'read:periods']

/** Every print is another one, as it is outside: the same bytes would hide whose they are. */
let prints = 0
const standIn: Renderer = () => {
  prints += 1

  return Promise.resolve(new TextEncoder().encode(`%PDF-1.7 Probedruck ${String(prints)}`))
}

type Body = Record<string, unknown>
interface Page {
  readonly items: readonly Body[]
  readonly next_cursor: string | null
}

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let token: string
let final: { id: string; number: string }
let bought: string
let cancelled: string
let customer: string

async function call(
  method: 'get' | 'post' | 'put',
  path: string,
  status: number,
  body: Body = {},
  who = office,
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

/** A final invoice of a thousand euros net of today, issued. */
async function issued(customerId: string, who = office): Promise<{ id: string; number: string }> {
  const { id } = await call(
    'post',
    '/documents',
    201,
    {
      customerId,
      kind: 'final_invoice',
      documentDate: today,
      serviceFrom: today,
      serviceUntil: today,
    },
    who,
  )

  await call(
    'post',
    `/documents/${String(id)}/lines`,
    201,
    {
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    },
    who,
  )

  const { number } = await call('post', `/documents/${String(id)}/issue`, 201, {}, who)

  return { id: String(id), number: String(number) }
}

async function invite(
  scopes: readonly string[],
  who = owner,
): Promise<{ id: string; code: string }> {
  return (await call('post', '/tax-firms', 201, { name: 'Kanzlei Sommer', scopes }, who)) as {
    id: string
    code: string
  }
}

async function connected(scopes: readonly string[], who = owner): Promise<string> {
  const { code } = await invite(scopes, who)
  const { body } = await request(app.getHttpServer())
    .post('/api/kanzlei/v1/token')
    .type('form')
    .send({ grant_type: 'authorization_code', code })
    .expect(200)

  return (body as { access_token: string }).access_token
}

const ask = (path: string, as = token) =>
  request(app.getHttpServer()).get(`/api/kanzlei/v1${path}`).set('authorization', `Bearer ${as}`)
const page = async (path: string, as = token) => (await ask(path, as).expect(200)).body as Page
const all = `from=${year}-01-01&to=${today}`

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'firm-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
        trustedOrigins: [origin],
      }),
    ],
  }).compile()

  app = built.createNestApplication({ rawBody: true, bodyParser: false })
  app.use((await import('express')).default.json())
  await app.init()
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('moritz', 'Moritz Meister', 'moritz@nord.example.de'), ('britta', 'Britta Büro', 'britta@nord.example.de')`,
  )

  for (const [id, name] of [
    [north, 'Elektro Nord GmbH'],
    [south, 'Elektro Süd GmbH'],
    [west, 'Elektro West GmbH'],
  ] as const) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
    await readyToInvoice(admin, id)
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [id])
    await admin.query(
      `insert into memberships (tenant_id, user_id, roles) values ($1, 'moritz', '{owner}')`,
      [id],
    )
  }

  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values ($1, 'britta', '{office}')`,
    [north],
  )
  customer = String(
    (
      await call('post', '/customers', 201, {
        kind: 'private',
        name: 'Familie Berg',
        ...invoiceable,
      })
    )['id'],
  )
  final = await issued(customer)
  cancelled = (await issued(customer)).id
  await call('post', `/documents/${cancelled}/cancellation`, 201)
  await call('post', `/documents/${final.id}/payments`, 201, {
    amountCents: 19_000,
    receivedOn: today,
    key: newId(),
  })

  const supplier = newId<'supplier'>()

  await admin.query('insert into suppliers (id, tenant_id, name) values ($1, $2, $3)', [
    supplier,
    north,
    'Elektro-Großhandel',
  ])
  bought = String(
    (
      await call('post', '/incoming-invoices', 201, {
        supplierId: supplier,
        number: 'GH-4711',
        creditNote: false,
        issuedOn: today,
        suppliedOn: today,
        receivedOn: today,
        dueOn: today,
        discounts: [],
        particulars: [...invoiceParticulars],
        positions: [
          { account: '3400', tax: 'standard', netCents: 50_000, taxCents: 9_500, jobId: null },
        ],
      })
    )['id'],
  )
  await call('post', `/incoming-invoices/${bought}/approval`, 200, { version: 1 }, owner)
  token = await connected(everything)
}, 120_000)

afterAll(async () => {
  vi.useRealTimers()
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the journal for a tax firm', () => {
  it('has a pair of accounts in every item, with the document it books', async () => {
    const { items } = await page(`/journal?${all}`)
    const ofInvoice = items.filter((item) => item['document_id'] === final.id)

    expect(ofInvoice).toContainEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}:001$/),
      booking_date: today,
      document_date: today,
      period: today.slice(0, 7),
      debit_account: expect.any(String),
      credit_account: expect.any(String),
      amount_cents: expect.any(Number),
      currency: 'EUR',
      text: expect.any(String),
      document_id: final.id,
      document_number: final.number,
      is_locked: false,
      created_at: expect.stringMatching(/Z$/),
      source: 'Buchung',
      ...(ofInvoice.find((item) => String(item['id']).endsWith(':001'))?.['tax_key'] === undefined
        ? {}
        : { tax_key: expect.any(String) }),
    })
    expect(
      items
        .filter((item) => [final.id, bought].includes(String(item['document_id'])))
        .map((item) => [
          item['document_number'],
          item['debit_account'],
          item['credit_account'],
          item['amount_cents'],
        ]),
    ).toEqual([
      [final.number, '1400', '8400', 100_000],
      [final.number, '1400', '1776', 19_000],
      ['GH-4711', '3400', '1600', 50_000],
      ['GH-4711', '1576', '1600', 9_500],
    ])
    // Debit is credit, and it is what the lines of the journal add up to.
    expect(items.reduce((sum, item) => sum + Number(item['amount_cents']), 0)).toBe(
      Number(
        (
          await admin.query<{ sum: string }>(
            "select sum(amount_cents) as sum from journal_lines where side = 'debit' and tenant_id = $1",
            [north],
          )
        ).rows[0]?.sum,
      ),
    )
    expect(items.filter((item) => item['document_id'] === bought)).not.toEqual([])
  })

  it('comes page by page, within a booking as well, without a pair twice or left out', async () => {
    const whole = (await page(`/journal?${all}`)).items.map((item) => item['id'])
    const seen: unknown[] = []
    let cursor = ''

    do {
      const part = await page(`/journal?${all}&limit=1${cursor}`)

      seen.push(...part.items.map((item) => item['id']))
      cursor = part.next_cursor === null ? '' : `&cursor=${part.next_cursor}`
    } while (cursor !== '')

    expect(whole.length).toBeGreaterThan(3)
    expect(seen).toEqual(whole)
    // One that is just full is the last one.
    expect((await page(`/journal?${all}&limit=${String(whole.length)}`)).next_cursor).toBeNull()
  })

  it('names the pair a reversal cancels, and the other way round', async () => {
    const { items } = await page(`/journal?${all}`)
    const reversed = items.filter((item) => item['reversed_by_entry_id'] !== undefined)

    // Every pair of the invoice that was cancelled, the one of the tax as well, and no other.
    expect(reversed).toHaveLength(2)
    expect(reversed).toEqual(items.filter((item) => item['document_id'] === cancelled))

    for (const item of reversed) {
      const by = items.find((each) => each['id'] === item['reversed_by_entry_id'])

      expect(by).toMatchObject({
        reverses_entry_id: item['id'],
        debit_account: item['credit_account'],
        credit_account: item['debit_account'],
        amount_cents: item['amount_cents'],
        source: 'Storno',
      })
    }
  })

  it('says what is missing or wrong in what was asked', async () => {
    for (const [query, parameter] of [
      ['', 'from'],
      ['?from=2026-01-01', 'to'],
      ['?from=2026-02-30&to=2026-12-31', 'from'],
      [`?${all}&cursor=x`, 'cursor'],
      [`?${all}&cursor=${Buffer.from(`2026-02-30 ${north}:001`).toString('base64url')}`, 'cursor'],
      ...[`${'-'.repeat(36)}:001`, `${north}:001:rest`, `${north}:1`].map(
        (place) =>
          [
            `?${all}&cursor=${Buffer.from(`${today} ${place}`).toString('base64url')}`,
            'cursor',
          ] as const,
      ),
      [`?${all}&limit=501`, 'limit'],
    ]) {
      expect((await ask(`/journal${query ?? ''}`).expect(400)).body).toMatchObject({ parameter })
    }

    // The other lists as well: only what a page handed out says where it goes on.
    for (const list of ['/accounts?', `/balances?as_of=${today}&`, '/open-items?', '/periods?']) {
      for (const cursor of ['x', 'Zm9v!']) {
        const { body } = await ask(`${list}cursor=${encodeURIComponent(cursor)}`).expect(400)

        expect(body).toMatchObject({ code: 'parameter_invalid', parameter: 'cursor' })
      }
    }
  })
})

describe('accounts and balances for a tax firm', () => {
  it('balance to nothing over all accounts, with what each one moved', async () => {
    const { items } = await page(`/balances?as_of=${today}`)

    expect(items.reduce((sum, item) => sum + Number(item['balance_cents']), 0)).toBe(0)
    expect(
      items.map((item) => [
        item['account_number'],
        item['debit_total_cents'],
        item['credit_total_cents'],
      ]),
    ).toEqual([
      // Two invoices of 1,190 euros, one of them cancelled, 190 paid, and one purchase.
      ['1200', 19_000, 0],
      ['1400', 238_000, 138_000],
      ['1576', 9_500, 0],
      ['1600', 0, 59_500],
      ['1776', 19_000, 38_000],
      ['3400', 50_000, 0],
      ['8400', 100_000, 200_000],
    ])
    expect(items.map((item) => item['account_number'])).toEqual(
      items.map((item) => item['account_number']).toSorted(),
    )

    const { items: accounts } = await page('/accounts?limit=500')

    for (const { account_number: number, account_name: name } of items) {
      expect(name).not.toBe(number)
      expect(accounts).toContainEqual(expect.objectContaining({ number, name }))
    }
  })

  it('open a year with what an account carried over, and what makes the profit with nothing', async () => {
    await admin.query(
      `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
       with entry as (
         insert into journal_entries (tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${north}', 2024, 1, 'manual', '2024-01-01', '2024-01-01', 'Bar verkauft', 'skr03', 'moritz') returning id)
       insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         select '${north}', id, position, account, side, cents
           from entry, (values (1, '1000', 'debit', 90000), (2, '1800', 'debit', 20000), (3, '3400', 'debit', 10000),
                               (4, '8400', 'credit', 120000)) as lines (position, account, side, cents);
       commit;`,
    )

    const on = async (day: string, account: string) =>
      (await page(`/balances?as_of=${day}`)).items.find(
        (item) => item['account_number'] === account,
      )

    expect(await on('2024-12-31', '1000')).toMatchObject({
      opening_balance_cents: 0,
      debit_total_cents: 90_000,
      balance_cents: 90_000,
    })
    expect(await on('2025-01-31', '1000')).toMatchObject({
      opening_balance_cents: 90_000,
      debit_total_cents: 0,
      balance_cents: 90_000,
    })

    // A withdrawal, goods and a revenue.
    for (const account of ['1800', '3400', '8400']) {
      expect(await on('2025-01-31', account)).toMatchObject({
        opening_balance_cents: 0,
        debit_total_cents: 0,
        credit_total_cents: 0,
        balance_cents: 0,
      })
    }

    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from journal_lines where entry_id in (select id from journal_entries where year = 2024);
       delete from journal_entries where year = 2024; commit;`,
    )
  })

  it.each([
    ['/accounts', '?', 15],
    ['/balances', `?as_of=${today}&`, 2],
    ['/open-items', `?as_of=${today}&`, 1],
  ])('come page by page, without one twice or left out (%s)', async (list, query, limit) => {
    const whole = (await page(`${list}${query}limit=500`)).items
    const seen: Body[] = []
    let cursor = ''

    for (let left = 20; left > 0; left -= 1) {
      const part = await page(`${list}${query}limit=${String(limit)}${cursor}`)

      seen.push(...part.items)

      if (part.next_cursor === null) {
        break
      }

      cursor = `&cursor=${encodeURIComponent(part.next_cursor)}`
    }

    expect(whole.length).toBeGreaterThan(limit)
    expect(seen).toEqual(whole)
  })

  it('name every account once, with what it is', async () => {
    const { items } = await page('/accounts?limit=500')
    const numbers = items.map((item) => item['number'])

    expect(new Set(numbers).size).toBe(numbers.length)
    expect((await page(`/accounts?limit=${String(numbers.length)}`)).next_cursor).toBeNull()
    // Good until the end of 2024, and named by nobody since.
    expect(numbers).not.toContain('8195')
    expect(items.find((item) => item['number'] === '8400')).toMatchObject({
      chart_of_accounts: 'SKR03',
      account_type: 'revenue',
      is_automatic_account: true,
    })
    expect(items.find((item) => item['number'] === '1400')).toMatchObject({
      account_type: 'receivable',
    })
    expect(items.find((item) => item['number'] === '1600')).toMatchObject({
      account_type: 'payable',
    })
    expect(items.find((item) => item['number'] === '1776')).toMatchObject({ account_type: 'tax' })

    // Of its own the business may have one of every kind.
    const own = {
      '0401': 'asset',
      '0631': 'liability',
      '0801': 'equity',
      '1801': 'equity',
      '3401': 'expense',
      '8401': 'revenue',
      '9001': 'other',
    }

    for (const number of Object.keys(own)) {
      await admin.query(
        "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', $2, 'Eigenes')",
        [north, number],
      )
    }

    const types = (await page('/accounts?limit=500')).items
      .filter((item) => item['name'] === 'Eigenes')
      .map((item) => [item['number'], item['account_type']])

    await admin.query('delete from own_accounts where tenant_id = $1', [north])
    expect(types).toEqual(Object.entries(own).toSorted())
  })
})

describe('what is open for a tax firm', () => {
  it('is what the office sees today, on both sides', async () => {
    const { items } = await page(`/open-items?as_of=${today}`)
    const { invoices } = (await call('get', '/payments/open-items', 200, {}, owner)) as unknown as {
      invoices: { documentId: string; openCents: number }[]
    }

    expect(
      items
        .filter((item) => item['type'] === 'receivable')
        .map((item) => [item['id'], item['open_amount_cents']]),
    ).toEqual(invoices.map((each) => [each.documentId, each.openCents]))
    expect(items.find((item) => item['id'] === final.id)).toMatchObject({
      partner_name: 'Familie Berg',
      document_number: final.number,
      amount_cents: 119_000,
      open_amount_cents: 100_000,
    })
    expect(items.find((item) => item['id'] === bought)).toMatchObject({
      type: 'payable',
      open_amount_cents: 59_500,
      due_date: today,
    })
  })

  it('is on an earlier day what was open then, whatever happened since', async () => {
    // As if all of it had been in May, and the payment, the cancellation and the rest after it.
    const row = newId<'document'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       create temp table moved on commit drop as select * from documents where id = '${final.id}';
       update moved set id = '${row}', number = 'RE-ALT', document_date = '2025-05-02';
       insert into documents select * from moved;
       insert into document_snapshots (tenant_id, document_id, content)
         select tenant_id, '${row}', content from document_snapshots where document_id = '${final.id}';
       insert into payments (id, tenant_id, customer_id, received_on, amount_cents, account, reversed_on, reversed_at)
         values ('${row}', '${north}', '${customer}', '2025-06-10', 19000, 'bank', '2025-08-01', now());
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, discount_cents,
                                        allocated_on, discount_split, correction_id, split)
         values ('${north}', '${row}', 'invoice', '${row}', 18000, 1000, '2025-06-10', '{}', null, null),
                ('${north}', '${row}', 'release', '${row}', 4000, 0, '2025-07-01', null, '${row}', '{}');
       commit;`,
    )

    const open = async (day: string) =>
      (await page(`/open-items?as_of=${day}`)).items.find((item) => item['id'] === row)?.[
        'open_amount_cents'
      ]

    expect([
      await open('2025-05-01'),
      await open('2025-05-02'),
      // Nineteen thousand with the discount, of which four were given back later.
      await open('2025-06-10'),
      await open('2025-07-01'),
      await open('2025-08-01'),
    ]).toEqual([undefined, 119_000, 100_000, 104_000, 119_000])
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from payment_allocations where payment_id = '${row}'; delete from payments where id = '${row}';
       delete from document_snapshots where document_id = '${row}'; delete from documents where id = '${row}'; commit;`,
    )
  })

  it('is what it was then, also after the final invoice was cancelled', async () => {
    const at = async (day: string) =>
      (await page(`/open-items?as_of=${day}`)).items
        .filter((item) => String(item['document_number']).startsWith('ALT-'))
        .map((item) => [item['document_number'], item['open_amount_cents']])
    const [partial, following, whole, correction, cancellation] = [
      newId<'document'>(),
      newId<'document'>(),
      newId<'document'>(),
      newId<'document'>(),
      newId<'document'>(),
    ]
    const planted = (
      id: string,
      number: string,
      kind: string,
      on: string,
      content: string,
      before: string | null = null,
    ) =>
      `create temp table moved on commit drop as select * from documents where id = '${final.id}';
       update moved set id = '${id}', number = '${number}', kind = '${kind}', document_date = '${on}',
                        predecessor_document_id = ${before === null ? 'null' : `'${before}'`};
       insert into documents select * from moved; drop table moved;
       insert into document_snapshots (tenant_id, document_id, content)
         select tenant_id, '${id}', ${content} from document_snapshots where document_id = '${final.id}';`
    const plant = (...statements: string[]) =>
      admin.query(
        `begin; set local session_replication_role = replica; ${statements.join(' ')} commit;`,
      )

    await plant(
      planted(partial, 'ALT-1', 'progress_invoice', '2025-05-02', 'content'),
      // What follows an invoice does not correct it.
      planted(following, 'FOLGT', 'progress_invoice', '2025-05-02', 'content', partial),
      planted(
        whole,
        'ALT-2',
        'final_invoice',
        '2025-05-10',
        `jsonb_set(content, '{deductions}', '[{"number": "ALT-1"}]')`,
      ),
      planted(
        correction,
        'GS-1',
        'credit_note',
        '2025-05-15',
        "jsonb_set(content, '{billed,grossCents}', '-19000')",
        whole,
      ),
    )

    try {
      expect(await at('2025-05-05')).toEqual([['ALT-1', 119_000]])
      expect(await at('2025-05-14')).toEqual([['ALT-2', 119_000]])
      expect(await at('2025-05-20')).toEqual([['ALT-2', 100_000]])

      await plant(
        planted(
          cancellation,
          'ALT-3',
          'cancellation_invoice',
          '2025-06-10',
          // It gives back what the final invoice took off, and names it as that does.
          `jsonb_set(content, '{deductions}', '[{"number": "ALT-1"}]')`,
          whole,
        ),
        `update documents set status = 'cancelled' where id = '${whole}';`,
      )
      // The twentieth of May stays what it was, and from the tenth of June on the first is open again.
      expect(await at('2025-05-20')).toEqual([['ALT-2', 100_000]])
      expect(await at('2025-06-20')).toEqual([['ALT-1', 119_000]])
    } finally {
      await plant(
        `delete from document_snapshots where document_id in ('${partial}', '${following}', '${whole}', '${correction}', '${cancellation}');
         delete from documents where id in ('${partial}', '${following}', '${whole}', '${correction}', '${cancellation}');`,
      )
    }
  })

  it('has a reminder as the office has it, until it is cancelled, and its paper', async () => {
    const late = await issued(customer)

    // Due since the spring, so that a reminder of it can be written.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set document_date = '${year}-03-01' where id = '${late.id}';
       update document_snapshots
          set content = jsonb_set(content, '{paymentTerm,dueOn}', '"${year}-03-15"') where document_id = '${late.id}';
       commit;`,
    )

    const both = async () => {
      const { invoices } = (await call(
        'get',
        '/payments/open-items',
        200,
        {},
        owner,
      )) as unknown as { invoices: { documentId: string; openCents: number }[] }
      const { items } = await page(`/open-items?as_of=${today}`)

      return {
        office: invoices.map((each) => [each.documentId, each.openCents]).toSorted(),
        firm: items
          .filter((item) => item['type'] === 'receivable')
          .map((item) => [item['id'], item['open_amount_cents']])
          .toSorted(),
      }
    }
    // The first reminder asks for nothing of its own, the second for the fee of its level.
    const levels = ['Zahlungserinnerung', '1. Mahnung', '2. Mahnung'].map((name) => ({
      name,
      afterDays: 5,
      termDays: 7,
      feeConsumerCents: 250,
    }))
    const remind = async () => {
      const { id } = await call('post', '/dunning/notices', 201, { invoiceIds: [late.id] })
      const { number } = await call('post', `/documents/${String(id)}/issue`, 201)

      return { id: String(id), number: String(number) }
    }

    await call('put', '/dunning/levels', 200, { levels }, owner)

    const first = await remind()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set document_date = '${year}-04-01' where id = '${first.id}';
       update document_snapshots
          set content = jsonb_set(content, '{dunning,payUntil}', '"${year}-04-08"') where document_id = '${first.id}';
       commit;`,
    )

    const { id: reminder, number } = await remind()
    const before = await both()

    expect(before.firm).toEqual(before.office)
    expect(before.firm.map(([each]) => each)).toContain(reminder)

    const claimed = before.firm.find(([each]) => each === reminder)?.[1]

    expect(claimed).toBeGreaterThan(0)
    // What the list and the journal name can be fetched.
    expect((await ask(`/documents/${reminder}`).expect(200)).body).toMatchObject({
      document_number: number,
      document_type: 'other',
      partner_name: 'Familie Berg',
      total_net_cents: claimed,
      total_gross_cents: claimed,
      files: [{ role: 'pdf' }],
    })

    const cancellation = await call('post', `/documents/${reminder}/cancellation`, 201)

    const after = await both()

    expect(after.firm).toEqual(after.office)
    expect(after.firm.map(([each]) => each)).not.toContain(reminder)
    await ask(`/documents/${reminder}`).expect(200)
    expect((await ask(`/documents/${String(cancellation['id'])}`).expect(200)).body).toMatchObject({
      document_type: 'other',
      files: [{ role: 'pdf' }],
    })
    await call('post', `/documents/${late.id}/cancellation`, 201)
  })

  it('never asks for less than nothing where a customer paid too much', async () => {
    const row = newId<'payment'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, received_on, amount_cents, account)
         values ('${row}', '${north}', '${customer}', '${today}', 200000, 'bank');
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ('${north}', '${row}', 'invoice', '${final.id}', 200000, '${today}');
       commit;`,
    )

    try {
      const { items } = await page(`/open-items?as_of=${today}`)

      expect(items.filter((item) => item['id'] === final.id)).toEqual([])
    } finally {
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from payment_allocations where payment_id = '${row}'; delete from payments where id = '${row}'; commit;`,
      )
    }
  })
})

describe('the months for a tax firm', () => {
  it('say whether they are closed, and what the VAT return holds', async () => {
    await admin.query(
      `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
         select $1, 'vat_return.months', 1, 'months', $2
          where not exists (select 1 from tenant_parameters where tenant_id = $1 and key = 'vat_return.months')`,
      [north, `${year}-01-01`],
    )

    const { items } = await page(`/periods?year=${year}`)
    const month = items.find((item) => item['identifier'] === today.slice(0, 7))

    expect(month).toMatchObject({
      kind: 'month',
      from_date: `${today.slice(0, 7)}-01`,
      is_locked: false,
      vat_return: {
        status: 'draft',
        is_preview: true,
        net_sales_cents: 100_000,
        output_tax_cents: 19_000,
        input_tax_cents: 9_500,
        payable_cents: 9_500,
        currency: 'EUR',
        permanent_extension: false,
      },
    })
    // From the month of the first booking on, and none before it.
    expect(items.map((item) => item['identifier'])).toEqual([today.slice(0, 7)])
    expect((await page('/periods')).items).toEqual(items)
    expect((await page('/periods?year=2020')).items).toEqual([])

    // By the quarter, on a day in its first one: the three to come are not there yet.
    const next = String(Number(today.slice(0, 4)) + 1)

    await admin.query(
      `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
         values ($1, 'vat_return.months', 3, 'months', $2)`,
      [north, `${next}-01-01`],
    )

    const quarterly = await database.readingTenant({ tenantId: north, reason: 'tax-firm' }, (tx) =>
      periodsPage(tx, `${next}-02-10` as IsoDate, Number(next), { limit: 100, cursor: null }),
    )

    expect(quarterly.items.map((item) => item.identifier)).toEqual([
      `${next}-01`,
      `${next}-Q1`,
      `${next}-02`,
    ])
    expect((await page('/periods?year=2100')).items).toEqual([])

    for (const wrong of ['20', '1999', '20260', '2026a']) {
      expect((await ask(`/periods?year=${wrong}`).expect(400)).body).toMatchObject({
        parameter: 'year',
      })
    }
  })
})

describe('what a business buys, for a tax firm', () => {
  const boss = somebody(west, 'moritz', 'owner')
  let supplier: string
  let firm: string

  const bill = async (number: string, body: Body, approved = true): Promise<string> => {
    const { id } = await call(
      'post',
      '/incoming-invoices',
      201,
      {
        supplierId: supplier,
        number,
        creditNote: false,
        issuedOn: '2026-05-04',
        suppliedOn: '2026-05-04',
        receivedOn: '2026-05-04',
        dueOn: null,
        discounts: [],
        particulars: [...invoiceParticulars],
        positions: [
          { account: '3400', tax: 'standard', netCents: 10_000, taxCents: 1_900, jobId: null },
        ],
        ...body,
      },
      boss,
    )

    if (approved) {
      await call('post', `/incoming-invoices/${String(id)}/approval`, 200, { version: 1 }, boss)
    }

    return String(id)
  }
  const openOn = async (day: string, id: string) =>
    (await page(`/open-items?as_of=${day}`, firm)).items.find((item) => item['id'] === id)?.[
      'open_amount_cents'
    ]
  const planted = (...statements: string[]) =>
    admin.query(
      `begin; set local session_replication_role = replica; ${statements.join('; ')}; commit;`,
    )

  beforeAll(async () => {
    supplier = String(
      (
        await admin.query<{ id: string }>(
          "insert into suppliers (tenant_id, name) values ($1, 'Grossiste') returning id",
          [west],
        )
      ).rows[0]?.id,
    )
    firm = await connected(everything, boss)
  })

  it('is open once it was approved, and was so until the day it was cancelled', async () => {
    const id = await bill('W-1', {}, false)

    expect(await openOn('2026-06-19', id)).toBeUndefined()
    await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 1 }, boss)
    await call(
      'post',
      `/incoming-invoices/${id}/cancellation`,
      200,
      { version: 2, reason: 'Doppelt' },
      boss,
    )

    // Another one, cancelled long after it.
    const other = await bill('W-1B', {})

    await call(
      'post',
      `/incoming-invoices/${other}/cancellation`,
      200,
      { version: 2, reason: 'Doppelt' },
      boss,
    )
    // By then it is the twentieth in Germany.
    await planted(
      `update journal_entries set created_at = '2026-06-19T22:30:00Z'
        where reverses_id = (select journal_entry_id from incoming_invoices where id = '${id}')`,
    )
    expect([
      await openOn('2026-05-03', id),
      await openOn('2026-05-04', id),
      await openOn('2026-06-19', id),
      await openOn('2026-06-20', id),
    ]).toEqual([undefined, 11_900, 11_900, undefined])
    // It was in the books, and so was its cancellation, which the journal has under it as well.
    const { body } = (await ask(`/documents/${id}`, firm).expect(200)) as { body: Body }

    expect(body).toMatchObject({ document_number: 'W-1', journal_entry_ids: { length: 4 } })
    expect(
      (await page(`/journal?${all}`, firm)).items
        .filter((item) => item['document_id'] === id)
        .map((item) => item['id'])
        .toSorted(),
    ).toEqual((body['journal_entry_ids'] as string[]).toSorted())
  })

  it('was paid until the day the payment was cancelled', async () => {
    const id = await bill('W-2', {
      dueOn: '2026-07-03',
      discounts: [{ until: '2026-06-30', hundredths: 200 }],
    })
    const { id: payment } = await call(
      'post',
      `/incoming-invoices/${id}/payments`,
      201,
      { version: 2, paidOn: '2026-06-10', amountCents: 11_662, discountCents: 238 },
      boss,
    )

    await call(
      'post',
      `/incoming-invoices/${id}/payments/${String(payment)}/cancellation`,
      200,
      {},
      boss,
    )
    await planted(
      `update incoming_payments set cancelled_at = '2026-06-19T22:30:00Z' where id = '${String(payment)}'`,
    )
    expect([
      await openOn('2026-06-09', id),
      await openOn('2026-06-10', id),
      await openOn('2026-06-19', id),
      await openOn('2026-06-20', id),
    ]).toEqual([11_900, undefined, undefined, 11_900])
    expect(
      (await page('/open-items?as_of=2026-06-20', firm)).items.find((item) => item['id'] === id),
    ).toMatchObject({ document_date: '2026-05-04', due_date: '2026-07-03' })
  })

  it('names the invoice at every booking of it, those of the taxes it owes itself as well', async () => {
    const position = (account: string, tax: string) => ({
      account,
      tax,
      netCents: 10_000,
      taxCents: 0,
      jobId: null,
    })
    const id = await bill('W-3', {
      suppliedOn: '2026-03-20',
      issuedOn: '2026-04-10',
      positions: [position('3123', 'eu_service'), position('3425', 'eu_standard')],
    })
    const { items } = await page(`/journal?${all}`, firm)
    const its = items.filter((item) => String(item['text']).includes('W-3'))
    const { body } = (await ask(`/documents/${id}`, firm).expect(200)) as { body: Body }

    // The service in its month, the goods in the one of the invoice, and the invoice when it came.
    expect(new Set(its.map((item) => item['booking_date'])).size).toBe(3)

    const days = items.map((item) => String(item['booking_date']))

    expect(days).toEqual(days.toSorted())
    expect(new Set(its.map((item) => item['document_id']))).toEqual(new Set([id]))
    expect(new Set(its.map((item) => item['document_number']))).toEqual(new Set(['W-3']))
    expect(new Set(body['journal_entry_ids'] as string[])).toEqual(
      new Set(its.map((item) => item['id'])),
    )

    // Asked for April, the journal has the goods, and neither March nor May.
    const april = await page('/journal?from=2026-04-01&to=2026-04-30', firm)

    expect(new Set(april.items.map((item) => item['booking_date']))).toEqual(
      new Set(['2026-04-10']),
    )
  })

  it('is open the other way round where the supplier owes it, until it was paid back', async () => {
    const id = await bill('W-7', { creditNote: true })

    await call(
      'post',
      `/incoming-invoices/${id}/payments`,
      201,
      { version: 2, paidOn: '2026-06-10', amountCents: 11_900, discountCents: 0 },
      boss,
    )
    expect([await openOn('2026-06-09', id), await openOn('2026-06-10', id)]).toEqual([
      -11_900,
      undefined,
    ])
    expect((await ask(`/documents/${id}`, firm).expect(200)).body).toMatchObject({
      document_type: 'credit_note',
    })
  })

  it('may be booked on an account of its own, with the name it gave it', async () => {
    await call(
      'post',
      '/settings/chart/accounts',
      201,
      { chart: 'skr03', number: '3401', name: 'Kabel' },
      boss,
    )
    await bill('W-8', {
      positions: [
        { account: '3401', tax: 'standard', netCents: 20_000, taxCents: 3_800, jobId: null },
      ],
    })

    const accounts = (await page('/accounts?limit=500', firm)).items
    const balances = (await page(`/balances?as_of=${today}`, firm)).items

    expect(accounts.find((item) => item['number'] === '3401')).toMatchObject({
      name: 'Kabel',
      account_type: 'expense',
      is_active: true,
    })
    expect(balances.find((item) => item['account_number'] === '3401')).toMatchObject({
      account_name: 'Kabel',
      balance_cents: 20_000,
    })
  })

  it('is there once it is in the books, and neither before nor when it was refused', async () => {
    const id = await bill('W-4', {}, false)

    await ask(`/documents/${id}`, firm).expect(404)
    await call(
      'post',
      `/incoming-invoices/${id}/rejection`,
      200,
      { version: 1, reason: 'Nicht bestellt' },
      boss,
    )
    await ask(`/documents/${id}`, firm).expect(404)
  })

  it('gives out the file of its own invoice, and no other one of the store', async () => {
    const paper = Buffer.from('%PDF-1.7 Rechnung vom Grossisten')
    const id = await bill('W-5', {}, false)

    await request(app.getHttpServer())
      .post(`/incoming-invoices/${id}/file?version=1`)
      .set('x-test-identity', boss)
      .set('content-type', 'application/octet-stream')
      .set('x-file-name', 'W-5.pdf')
      .send(paper)
      .expect(201)
    await call('post', `/incoming-invoices/${id}/approval`, 200, { version: 2 }, boss)

    const { body } = (await ask(`/documents/${id}`, firm).expect(200)) as { body: Body }
    const sha256 = createHash('sha256').update(paper).digest('hex')

    expect(body['files']).toEqual([
      {
        role: 'pdf',
        content_type: 'application/pdf',
        sha256,
        size_bytes: paper.byteLength,
        download_url: `${origin}/api/kanzlei/v1/documents/${id}/files/${sha256}`,
      },
    ])

    // Its kind tells what it is; the format of an e-invoice of somebody else is not known here.
    for (const [mediaType, role] of [
      ['image/jpeg', 'image'],
      ['application/xml', 'einvoice_xml'],
      ['text/plain', 'attachment'],
      ['application/pdf', 'pdf'],
    ] as const) {
      await planted(`update files set media_type = '${mediaType}' where sha256 = '${sha256}'`)

      const { files } = (await ask(`/documents/${id}`, firm).expect(200)).body as {
        files: Body[]
      }

      expect(files.map((file) => [file['role'], file['einvoice_format']])).toEqual([
        [role, undefined],
      ])
    }

    const answer = await ask(`/documents/${id}/files/${sha256}`, firm).expect(200)

    expect(Buffer.compare(answer.body as Buffer, paper)).toBe(0)
    expect(answer.headers['content-disposition']).toBe('attachment')

    // Another business has this one in the same store, and another invoice of this one the first.
    const theirs = (await ask(`/documents/${final.id}`).expect(200)).body as {
      files: { sha256: string }[]
    }
    const other = await bill('W-6', {})

    expect(theirs.files).not.toEqual([])
    await ask(`/documents/${id}/files/${theirs.files[0]?.sha256 ?? ''}`, firm).expect(404)
    await ask(`/documents/${other}/files/${sha256}`, firm).expect(404)
  })

  it('stands in a month that says it is closed and handed in, and since when', async () => {
    const set = (key: string, value: number, from: string) =>
      admin.query(
        `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
           values ($1, $2, $3, $4, $5)`,
        [west, key, value, key === 'vat_return.months' ? 'months' : 'flag', from],
      )

    await set('vat_return.months', 1, '2026-01-01')
    await set('vat_return.extension', 1, '2026-04-01')

    const { figures } = await call('get', '/vat-returns/2026-03', 200, {}, boss)

    await call('post', '/vat-returns/2026-03/filing', 201, { filedOn: '2026-04-12', figures }, boss)

    const { rows } = await admin.query<{ since: Date }>(
      'select locked_at as since from journal_periods where tenant_id = $1',
      [west],
    )
    // Turnover is what is sold at seven per cent, at none or for the customer to pay the tax,
    // and neither what is free of tax nor what is bought in the EU.
    const sold = newId<'journal-entry'>()

    await planted(
      `insert into journal_entries (id, tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
         values ('${sold}', '${west}', 2026, 900, 'manual', '2026-05-20', '2026-05-18', 'Holz', 'skr03', 'moritz')`,
      `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
         values ('${west}', '${sold}', 1, '1000', 'debit', 31805), ('${west}', '${sold}', 2, '8300', 'credit', 10098),
                ('${west}', '${sold}', 3, '1771', 'credit', 707),
                ('${west}', '${sold}', 4, '8290', 'credit', 5000), ('${west}', '${sold}', 5, '8337', 'credit', 3000),
                ('${west}', '${sold}', 6, '8100', 'credit', 7000),
                ('${west}', '${sold}', 7, '8192', 'credit', 6000)`,
    )

    const { items } = await page('/periods?year=2026', firm)
    const wood = (await page('/journal?from=2026-05-20&to=2026-05-20', firm)).items

    expect(wood.map((item) => [item['text'], item['booking_date'], item['document_date']])).toEqual(
      Array.from({ length: 6 }, () => ['Holz', '2026-05-20', '2026-05-18']),
    )

    await planted(
      `delete from journal_lines where entry_id = '${sold}'`,
      `delete from journal_entries where id = '${sold}'`,
    )

    const month = (name: string) => items.find((item) => item['identifier'] === name)

    expect(month('2026-03')).toMatchObject({
      is_locked: true,
      locked_at: `${rows[0]?.since.toISOString().slice(0, 19) ?? ''}Z`,
      vat_return: {
        status: 'submitted',
        is_preview: false,
        submitted_at: '2026-04-12T00:00:00Z',
        permanent_extension: false,
        net_sales_cents: 0,
      },
    })
    // In whole euros, as the form has it, and the tax out of these.
    expect(month('2026-05')).toMatchObject({
      vat_return: { net_sales_cents: 18_000, output_tax_cents: 700 },
    })
    expect(month('2026-04')).toMatchObject({
      is_locked: false,
      vat_return: { status: 'draft', permanent_extension: true },
    })
    expect(month('2026-04')).not.toHaveProperty('locked_at')
  })

  it('stands in a quarter that is closed with the last of its months', async () => {
    const quarter = async () =>
      (
        await database.readingTenant({ tenantId: west, reason: 'tax-firm' }, (tx) =>
          periodsPage(tx, '2027-04-10' as IsoDate, 2027, { limit: 100, cursor: null }),
        )
      ).items.find((item) => item.identifier === '2027-Q1')
    const closed = (month: number, on: string) =>
      planted(
        `insert into journal_periods (tenant_id, year, month, locked_at)
           values ('${west}', 2027, ${String(month)}, '${on}T08:30:00Z')`,
      )

    await admin.query(
      `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
         values ($1, 'vat_return.months', 3, 'months', '2027-01-01')`,
      [west],
    )
    await closed(1, '2027-02-03')
    await closed(3, '2027-04-02')
    expect(await quarter()).toMatchObject({ is_locked: false, locked_at: null })
    // Closed last, though it is not the last month.
    await closed(2, '2027-04-05')
    expect(await quarter()).toMatchObject({ is_locked: true, locked_at: '2027-04-05T08:30:00Z' })
  })

  it('has the return at the quarter it is made for, and none from before the books', async () => {
    const east = newId<'tenant'>() as TenantId

    await admin.query("insert into tenants (id, name) values ($1, 'Elektro Ost GmbH')", [east])
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [east])
    await admin.query(
      `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
         values ($1, 'vat_return.months', 3, 'months', '2026-01-01')`,
      [east],
    )

    for (const [index, day] of ['2026-05-20', '2026-06-10'].entries()) {
      const entry = newId<'journal-entry'>()

      await planted(
        `insert into journal_entries (id, tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by)
           values ('${entry}', '${east}', 2026, ${String(index + 1)}, 'manual', '${day}', '${day}', 'Bar', 'skr03', 'moritz')`,
        `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
           values ('${east}', '${entry}', 1, '1000', 'debit', 11900), ('${east}', '${entry}', 2, '8400', 'credit', 10000),
                  ('${east}', '${entry}', 3, '1776', 'credit', 1900)`,
      )
    }

    const { items } = await database.readingTenant({ tenantId: east, reason: 'tax-firm' }, (tx) =>
      periodsPage(tx, '2026-07-05' as IsoDate, 2026, { limit: 100, cursor: null }),
    )

    expect(items.map((item) => [item.identifier, item.vat_return?.net_sales_cents])).toEqual([
      ['2026-Q2', 20_000],
      ['2026-05', undefined],
      ['2026-06', undefined],
      ['2026-07', undefined],
      ['2026-Q3', 0],
    ])
    expect(items.map((item) => item.vat_return === null)).toEqual([false, true, true, true, false])
  })

  it('has what is still to be paid once the prepayment is taken off', async () => {
    const december = async () =>
      (
        await database.readingTenant({ tenantId: west, reason: 'tax-firm' }, (tx) =>
          periodsPage(tx, '2027-01-05' as IsoDate, 2026, { limit: 100, cursor: null }),
        )
      ).items.find((item) => item.identifier === '2026-12')?.vat_return?.payable_cents ?? 0
    const before = await december()

    await admin.query(
      `insert into tenant_parameters (tenant_id, key, value, unit, valid_from)
         values ($1, 'vat_return.special_prepayment_cents', 50000, 'cents', '2026-01-01')`,
      [west],
    )
    expect(await december()).toBe(before - 50_000)
  })

  it('has the original of the e-invoice it was made from', async () => {
    const originals = ['a', 'b'].map((letter) => letter.repeat(64))
    const ids = [await bill('W-E1', {}), await bill('W-E2', {})]

    for (const [index, sha256] of originals.entries()) {
      const received = newId<'received-invoice'>()

      await planted(
        `insert into files (tenant_id, sha256, size_bytes, media_type)
           values ('${west}', '${sha256}', 10, 'application/xml')`,
        `insert into received_invoices (id, tenant_id, file_sha256, file_name, container, syntax, findings)
           values ('${received}', '${west}', '${sha256}', 'rechnung.xml', 'xml', 'cii', '[]')`,
        `update incoming_invoices set received_invoice_id = '${received}' where id = '${String(ids[index])}'`,
      )
    }

    for (const [index, id] of ids.entries()) {
      expect((await ask(`/documents/${id}`, firm).expect(200)).body).toMatchObject({
        files: [{ role: 'einvoice_xml', sha256: originals[index] }],
      })
    }
  })

  it('stays open in the journal while only other months are closed', async () => {
    await bill('W-L', {})

    const journal = async () => (await page('/journal?from=2026-05-01&to=2026-05-31', firm)).items
    const before = await journal()

    await planted(
      `insert into journal_periods (tenant_id, year, month, locked_at)
         values ('${west}', 2025, 5, now()), ('${west}', 2026, 1, now())`,
    )
    expect(before).not.toEqual([])
    expect(before.every((item) => item['is_locked'] === false)).toBe(true)
    expect(await journal()).toEqual(before)

    await planted(
      `insert into journal_periods (tenant_id, year, month, locked_at)
         values ('${west}', 2026, 5, '2026-06-10T08:30:00Z')`,
    )

    const closed = await journal()

    expect(closed.map((item) => item['id'])).toEqual(before.map((item) => item['id']))

    // Closed, a booking has its number.
    for (const item of closed) {
      expect(item).toMatchObject({
        is_locked: true,
        locked_at: '2026-06-10T08:30:00Z',
        entry_number: expect.stringMatching(/^2026-\d+$/),
      })
    }
  })
})

describe('a document for a tax firm', () => {
  it.each([429, 503, 507])(
    'is asked for again later where nothing can be drawn now (%i)',
    async (status) => {
      const drawing = vi
        .spyOn(app.get(FirmDocuments), 'document')
        .mockRejectedValueOnce(new HttpException('Gerade nicht.', status))

      expect((await ask(`/documents/${final.id}`).expect(503)).body).toMatchObject({
        code: 'temporarily_unavailable',
      })
      drawing.mockRestore()
    },
  )

  it('comes with its values, its bookings and files that take the same token', async () => {
    const { body } = (await ask(`/documents/${final.id}`).expect(200)) as { body: Body }
    const files = body['files'] as { role: string; sha256: string; download_url: string }[]
    const { items } = await page(`/journal?${all}`)

    expect(body).toMatchObject({
      id: final.id,
      document_number: final.number,
      document_type: 'outgoing_invoice',
      partner_name: 'Familie Berg',
      total_net_cents: 100_000,
      total_gross_cents: 119_000,
      is_locked: true,
    })
    expect(
      items.filter((item) => item['document_id'] === final.id).map((item) => item['id']),
    ).toEqual(body['journal_entry_ids'])

    const pdf = files.find((file) => file.role === 'pdf')
    const path = pdf?.download_url.slice(`${origin}/api/kanzlei/v1`.length) ?? ''
    const answer = await ask(path).expect(200)

    expect(pdf?.download_url.startsWith(`${origin}/api/kanzlei/v1/documents/`)).toBe(true)
    expect(
      createHash('sha256')
        .update(answer.body as Buffer)
        .digest('hex'),
    ).toBe(pdf?.sha256)
    expect(answer.headers['content-disposition']).toBe('attachment')
    await ask(path.replace(/[0-9a-f]{8}$/, '00000000')).expect(404)
    await ask(path, await connected(['read:ledger'])).expect(403)
  })

  it('names its own files and gives out no other one, of the same customer neither', async () => {
    const [one, other] = [await issued(customer), await issued(customer)]
    const of = async (id: string) =>
      (
        (await ask(`/documents/${id}`).expect(200)).body as { files: { sha256: string }[] }
      ).files.map((file) => file.sha256)
    const [its, theirs] = [await of(one.id), await of(other.id)]

    expect(its).toHaveLength(1)
    expect(theirs).toHaveLength(1)
    expect(its).not.toEqual(theirs)
    expect(await of(one.id)).toEqual(its)
    await ask(`/documents/${one.id}/files/${its[0] ?? ''}`).expect(200)
    await ask(`/documents/${one.id}/files/${theirs[0] ?? ''}`).expect(404)
  })

  it('gives out each of its files, also where the one beside it is damaged', async () => {
    const boss = somebody(west, 'moritz', 'owner')

    await admin.query(
      `begin; set local session_replication_role = replica;
       update letterheads set iban = 'DE02120300000000202051', vat_id = 'DE123456789' where tenant_id = '${west}';
       commit;`,
    )

    const { id: company } = await call(
      'post',
      '/customers',
      201,
      {
        kind: 'business',
        name: 'Hausverwaltung Kramer GmbH',
        ...invoiceable,
        isBusiness: true,
        email: 'buchhaltung@kramer-hv.example',
        vatId: 'DE987654321',
        buyerReference: 'KST-4711',
      },
      boss,
    )
    const { id } = await issued(String(company), boss)
    const firm = await connected(everything, boss)
    const { body } = (await ask(`/documents/${id}`, firm).expect(200)) as { body: Body }
    const files = body['files'] as {
      role: string
      sha256: string
      download_url: string
      einvoice_format?: string
    }[]

    expect(files.map((file) => [file.role, file.einvoice_format])).toEqual([
      ['pdf', undefined],
      ['einvoice_xml', 'xrechnung'],
    ])

    for (const damaged of files) {
      const { sha256 } = damaged
      const place = join(storageRoot, sha256.slice(0, 2), sha256.slice(2, 4), sha256)
      const whole = readFileSync(place)

      writeFileSync(place, 'damaged')
      // What the document has is known without reading any of it.
      expect((await ask(`/documents/${id}`, firm).expect(200)).body).toEqual(body)

      for (const file of files) {
        const answer = await ask(file.download_url.slice(`${origin}/api/kanzlei/v1`.length), firm)

        expect([file.role, answer.status]).toEqual([file.role, file === damaged ? 500 : 200])
      }

      writeFileSync(place, whole)
    }

    // Sent as ZUGFeRD, it is that PDF the firm gets, and an address from before still counts.
    const sent = new TextEncoder().encode('%PDF-1.7 mit Rechnung')

    await app
      .get(DocumentFiles)
      .keep(
        { tenantId: west, reason: 'tax-firm' },
        id as DocumentId,
        'zugferd',
        sent,
        'application/pdf',
      )

    const again = (await ask(`/documents/${id}`, firm).expect(200)).body as {
      files: typeof files
    }

    expect(again.files.map((file) => [file.role, file.sha256])).toEqual([
      ['pdf', createHash('sha256').update(sent).digest('hex')],
      ['einvoice_xml', files[1]?.sha256],
    ])

    for (const file of [...files, ...again.files]) {
      await ask(file.download_url.slice(`${origin}/api/kanzlei/v1`.length), firm).expect(200)
    }
  })

  it('says what corrects or cancels an invoice', async () => {
    const invoice = await issued(customer)

    await ask(`/documents/${invoice.id}`).expect(200)
    // Of a final invoice it is all that was done, and not the rest that is asked for.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update document_snapshots
          set content = jsonb_set(jsonb_set(content, '{billed,netCents}', '60000'), '{billed,grossCents}', '71400')
        where document_id = '${invoice.id}';
       commit;`,
    )
    expect((await ask(`/documents/${invoice.id}`).expect(200)).body).toMatchObject({
      total_net_cents: 100_000,
      total_gross_cents: 119_000,
    })

    const { id: correction } = await call('post', `/documents/${invoice.id}/corrections`, 201)

    await call('post', `/documents/${String(correction)}/lines`, 201, {
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -20_000,
    })
    await call('post', `/documents/${String(correction)}/issue`, 201)

    const { id: cancellation } = await call(
      'post',
      `/documents/${(await issued(customer)).id}/cancellation`,
      201,
    )

    for (const [id, cents] of [
      [correction, -23_800],
      [cancellation, -119_000],
    ]) {
      expect((await ask(`/documents/${String(id)}`).expect(200)).body).toMatchObject({
        document_type: 'credit_note',
        total_gross_cents: cents,
      })
    }
  })

  it.each([
    // Only an e-invoice may be missing, and only where the invoice cannot be one.
    ['xrechnung', 503, 503],
    ['xrechnung', 409, 200],
    ['xrechnung', 422, 200],
    ['pdf', 409, 500],
    ['pdf', 422, 500],
  ])('hides no %s that could not be made (%i)', async (missing, status, answered) => {
    const { id } = await issued(customer)
    const files = app.get(DocumentFiles)
    const issuing = files.issued.bind(files)
    const spy = vi
      .spyOn(files, 'issued')
      .mockImplementation((actor, document, purpose, ...rest) =>
        purpose === missing
          ? Promise.reject(new HttpException('Gerade nicht.', status))
          : issuing(actor, document, purpose, ...rest),
      )

    try {
      const { body } = (await ask(`/documents/${id}`).expect(answered)) as {
        body: { files?: { role: string }[] }
      }

      expect(body.files?.map((file) => file.role)).toEqual(answered === 200 ? ['pdf'] : undefined)
    } finally {
      spy.mockRestore()
    }
  })

  it('of a supplier comes without a file where somebody only typed it in', async () => {
    expect((await ask(`/documents/${bought}`).expect(200)).body).toMatchObject({
      document_type: 'incoming_invoice',
      document_number: 'GH-4711',
      partner_name: 'Elektro-Großhandel',
      total_gross_cents: 59_500,
      files: [],
    })
  })

  it('is not there as a draft, in another business or for a restricted customer', async () => {
    const { id: draft } = await call('post', '/documents', 201, {
      customerId: customer,
      kind: 'final_invoice',
      documentDate: today,
    })

    await ask(`/documents/${String(draft)}`).expect(404)
    await ask('/documents/keiner').expect(404)

    // What went to a customer and belongs to no books.
    const quote = newId<'document'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       create temp table moved on commit drop as select * from documents where id = '${final.id}';
       update moved set id = '${quote}', number = 'AN-1', kind = 'quote';
       insert into documents select * from moved;
       insert into document_snapshots (tenant_id, document_id, content)
         select tenant_id, '${quote}', content from document_snapshots where document_id = '${final.id}';
       commit;`,
    )
    await ask(`/documents/${quote}`).expect(404)
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from document_snapshots where document_id = '${quote}'; delete from documents where id = '${quote}'; commit;`,
    )

    const elsewhere = await connected(everything, somebody(south, 'moritz', 'owner'))

    await ask(`/documents/${final.id}`, elsewhere).expect(404)
    expect((await page(`/journal?${all}`, elsewhere)).items).toEqual([])
    expect((await page(`/open-items?as_of=${today}`, elsewhere)).items).toEqual([])
    await admin.query(
      `begin; set local app.user_id = 'moritz';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, answer_due_on, restricted_at)
         values ('${north}', '${customer}', '${today}', 'email', 'restricted', date '${today}' + 30, now());
       commit;`,
    )

    try {
      await ask(`/documents/${final.id}`).expect(404)
      expect(
        (await page(`/open-items?as_of=${today}`)).items.filter(
          (item) => item['type'] === 'receivable',
        ),
      ).toEqual([])
    } finally {
      await admin.query(
        'begin; set local session_replication_role = replica; delete from erasure_requests; commit;',
      )
    }
  })
})

describe('a scope', () => {
  it('opens its own endpoints and no other, from the moment it is given', async () => {
    const paths = {
      'read:ledger': [
        '/accounts',
        `/journal?${all}`,
        `/balances?as_of=${today}`,
        `/open-items?as_of=${today}`,
      ],
      'read:documents': [`/documents/${final.id}`],
      'read:periods': ['/periods'],
    }
    const { id, code } = await invite(['read:periods'])
    const { body } = await request(app.getHttpServer())
      .post('/api/kanzlei/v1/token')
      .type('form')
      .send({ grant_type: 'authorization_code', code })
    const own = (body as { access_token: string }).access_token

    for (const given of Object.keys(paths)) {
      await request(app.getHttpServer())
        .put(`/tax-firms/${id}/scopes`)
        .set('x-test-identity', owner)
        .send({ scopes: [given] })
        .expect(204)

      for (const [scope, each] of Object.entries(paths)) {
        for (const path of each) {
          const answer = await ask(path, own)

          expect([given, path, answer.status]).toEqual([given, path, scope === given ? 200 : 403])

          if (scope !== given) {
            expect(answer.body).toMatchObject({ code: 'scope_missing', scope })
          }
        }
      }
    }
  })

  it('that is missing stands in the log, with the document that was asked for', async () => {
    const own = await connected(['read:periods'])

    await ask(`/documents/${final.id}`, own).expect(403)
    await request(app.getHttpServer())
      .head('/api/kanzlei/v1/periods')
      .set('authorization', `Bearer ${own}`)
      .expect(200)

    const { items } = await page('/access-log', own)

    // The contract knows GET alone, and a HEAD reads the same.
    expect(items).toMatchObject([
      { method: 'GET', status_code: 200, scope: 'read:periods' },
      {
        method: 'GET',
        status_code: 403,
        scope: 'read:documents',
        missing_scope: 'read:documents',
        resource_id: final.id,
      },
    ])
    expect(items[0]).not.toHaveProperty('missing_scope')
  })

  it('nobody can give yet is named, where the contract writes', async () => {
    for (const [method, path, scope] of [
      ['get', '/inquiries', 'write:comments'],
      ['post', '/inquiries', 'write:comments'],
      ['get', '/proposals', 'write:proposals'],
      ['post', '/proposals', 'write:proposals'],
      ['put', '/coa-profile', 'write:coa'],
      ['post', '/audit-export', 'export:audit'],
    ] as const) {
      const answer = await request(app.getHttpServer())
        [method](`/api/kanzlei/v1${path}`)
        .set('authorization', `Bearer ${token}`)

      expect([path, answer.status, answer.body]).toEqual([
        path,
        403,
        expect.objectContaining({ code: 'scope_missing', scope }),
      ])
    }
  })
})

describe('the contract', () => {
  // Empty where the CI runs other packages.
  const directory = process.env['CONTRACT_DIRECTORY'] || undefined

  it.runIf(directory !== undefined)(
    'holds against this application, by its own suite',
    async () => {
      await app.listen(0, '127.0.0.1')

      const { port } = app.getHttpServer().address() as AddressInfo
      const { stdout, failed } = await promisify(execFile)(
        process.execPath,
        ['--test', '--test-reporter=tap', 'conformance/live.test.mjs'],
        {
          cwd: directory,
          env: {
            ...process.env,
            NODE_OPTIONS: '',
            OPENGEWERK_BASE_URL: `http://127.0.0.1:${String(port)}/api/kanzlei/v1`,
            OPENGEWERK_TOKEN: token,
            OPENGEWERK_TOKEN_WITHOUT_SCOPES: await connected(['read:periods']),
            OPENGEWERK_INVITATION_CODES: [
              (await invite(everything)).code,
              (await invite(everything)).code,
              (await invite(everything)).code,
            ].join(','),
          },
        },
      ).then(
        (run) => ({ stdout: run.stdout, failed: null }),
        (error: { readonly stdout: string; readonly message: string }) => ({
          stdout: error.stdout,
          failed: error.message,
        }),
      )

      expect(stdout.match(/^not ok[^]*?^ {2}\.\.\.$/gm) ?? []).toEqual([])
      expect(failed).toBeNull()
      expect(stdout).toMatch(/^# pass 1\d$/m)
      // What writes is the one thing it cannot try here.
      expect(stdout).toMatch(/^# skipped 1$/m)
    },
    60_000,
  )
})
