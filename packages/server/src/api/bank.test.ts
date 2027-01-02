import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addDays,
  type BankProposal,
  missingPermission,
  mostPaidAtOnce,
  type TenantId,
} from '@opengewerk/domain'
import { invoiceParticulars } from '@opengewerk/domain/incoming-invoice'
import {
  Database,
  type FileScanner,
  FileStore,
  newId,
  type Renderer,
} from '@opengewerk/platform-server'
import type { Pool, PoolClient } from 'pg'
import request, { type Response, type Test as Asked } from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { type CamtEntry, camtStatement } from '../bank/test-camt.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { zipBytes } from '../privacy/zip.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { waitingFor } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The bank account against the books (#333), through HTTP: a statement read in
 * once however often it comes, a transaction booked from its proposal or by
 * hand, never twice, open again when its payment is reversed, and nothing of
 * it for whoever has no business in the books. The tests go on from one
 * another, as a month does.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }
const owner = as(north.id, 'owner')
const bookkeeping = as(north.id, 'bookkeeping')
const office = as(north.id, 'office')
const adviser = as(north.id, 'tax_adviser')
const reader = JSON.stringify({
  userId: 'test',
  tenantId: north.id,
  roles: ['reader'],
  rights: ['journal.read'],
})
const elsewhere = as(south.id, 'owner')
const iban = 'DE02120300000000202051'
/** Of whoever paid. */
const theirIban = 'DE89370400440532013000'

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let berg = ''
let lang = ''
let supplier = ''

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
  status: number,
  body: Body = {},
  who = bookkeeping,
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

/** Sends a statement in as the screen does. */
async function send(entries: readonly CamtEntry[], who = bookkeeping, status = 201): Promise<Body> {
  const answer = await request(app.getHttpServer())
    .post('/bank/statements')
    .set('x-test-identity', who)
    .set('content-type', 'application/octet-stream')
    .set('x-file-name', 'auszug.xml')
    .send(Buffer.from(camtStatement(iban, entries)))

  expect([answer.status, answer.body]).toEqual([status, expect.anything()])

  return answer.body as Body
}

interface Row {
  id: string
  bookedOn: string
  amountCents: number
  openCents: number
  partnerName: string | null
  partnerIban: string | null
  purpose: string
  ignored: boolean
  links: { id: string; kind: string; amountCents: number; label: string; made: boolean }[]
  proposals: BankProposal[]
  cashLines: { id: string; number: number; on: string; amountCents: number }[]
}

/** What a transaction says of whoever paid, and what it says once that is hidden. */
const saidBy = (row: Row | undefined) => [row?.partnerName, row?.partnerIban, row?.purpose]
const nothingSaid = [null, null, '']

async function bank(show: 'open' | 'all' = 'all', who = bookkeeping, page = 0) {
  return (await call(
    'get',
    `/bank?show=${show}&page=${String(page)}`,
    200,
    {},
    who,
  )) as unknown as {
    accounts: { id: string; name: string; iban: string }[]
    transactions: Row[]
    total: number
    openTotal: number
    rules: { id: string; contains: string; direction: string; account: string; text: string }[]
  }
}

/** Asks while somebody else writes in this business, who then does this and is done. */
async function whileHeld(
  ask: () => Asked,
  then: (holder: PoolClient) => Promise<unknown>,
): Promise<Response> {
  const holder = await admin.connect()

  try {
    await holder.query('begin')
    await holder.query('select lock_sync_counter($1)', [north.id])

    // Sent only once somebody waits for it.
    const answer = ask().then((given) => given)

    await waitingFor(admin, holder, answer)
    await then(holder)
    await holder.query('commit')

    return await answer
  } finally {
    await holder.query('rollback')
    holder.release()
  }
}

/** The transaction whose text says this. */
async function about(text: string): Promise<Row> {
  for (let page = 0; ; page += 1) {
    const { transactions } = await bank('all', bookkeeping, page)
    const found = transactions.find((each) => each.purpose.includes(text))

    if (found !== undefined) {
      return found
    }

    if (transactions.length === 0) {
      throw new Error(`No transaction says ${text}`)
    }
  }
}

/** An invoice over an amount in cents, net, with 19 % on it. */
async function issued(
  customerId: string,
  netCents: number,
): Promise<{ id: string; number: string }> {
  const { id } = await call(
    'post',
    '/documents',
    201,
    {
      customerId,
      kind: 'final_invoice',
      documentDate: '2026-11-03',
      serviceFrom: '2026-10-01',
      serviceUntil: '2026-10-30',
    },
    office,
  )

  await call(
    'post',
    `/documents/${String(id)}/lines`,
    201,
    {
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: netCents,
    },
    office,
  )

  const { number } = await call('post', `/documents/${String(id)}/issue`, 201, {}, office)

  return { id: String(id), number: String(number) }
}

async function approved(number: string, netCents: number): Promise<string> {
  const { id } = await call(
    'post',
    '/incoming-invoices',
    201,
    {
      supplierId: supplier,
      number,
      issuedOn: '2026-11-02',
      creditNote: false,
      suppliedOn: '2026-11-02',
      receivedOn: '2026-11-03',
      dueOn: '2026-11-30',
      discounts: [],
      particulars: [...invoiceParticulars],
      positions: [
        {
          account: '3400',
          tax: 'standard',
          netCents,
          taxCents: Math.round(netCents * 0.19),
          jobId: null,
        },
      ],
    },
    owner,
  )

  await call('post', `/incoming-invoices/${String(id)}/approval`, 200, { version: 1 }, owner)

  return String(id)
}

/** Whether the instance has a virus scanner, and what it was given: it finds something in all that speaks of it. */
let scans = false
let scanned: Buffer[] = []
const scanner: FileScanner = {
  available: () => Promise.resolve(scans),
  get switchedOn() {
    return scans
  },
  scan: (bytes) => {
    const given = Buffer.from(bytes)

    scanned.push(given)

    return Promise.resolve(
      given.includes('EICAR') ? { state: 'infected', signature: 'Eicar-Test' } : { state: 'clean' },
    )
  },
}

/** Debit less credit of an account in the journal of the business. */
async function balance(account: string): Promise<number> {
  const { rows } = await admin.query<{ cents: string }>(
    `select coalesce(sum(case side when 'debit' then amount_cents else -amount_cents end), 0) as cents
       from journal_lines where tenant_id = $1 and account = $2`,
    [north.id, account],
  )

  return Number(rows[0]?.cents)
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-25T10:00:00Z') })
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'bank-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
        scanner,
      }),
    ],
  }).compile()

  app = built.createNestApplication({ rawBody: true })
  await app.listen(0, '127.0.0.1')

  for (const each of [north, south]) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [each.id, each.name])
    await readyToInvoice(admin, each.id)
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [
      each.id,
    ])
  }

  const customer = async (name: string) =>
    String(
      (await call('post', '/customers', 201, { kind: 'private', name, ...invoiceable }, office)).id,
    )

  berg = await customer('Familie Berg')
  lang = await customer('Familie Lang')
  supplier = String(
    (
      await call(
        'post',
        '/suppliers',
        201,
        { country: 'DE', name: 'Großhandel Müller GmbH' },
        office,
      )
    ).id,
  )
})

afterAll(async () => {
  vi.useRealTimers()
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

const fee: CamtEntry = { on: '2026-11-20', cents: -890, purpose: 'Kontoführung November' }

describe('a statement', () => {
  it('is checked for viruses where the instance has a scanner, and the page says which', async () => {
    expect(await bank()).toMatchObject({ scanned: false })
    scans = true

    try {
      expect(await bank()).toMatchObject({ scanned: true })

      const before = (await bank()).total
      const infected = [{ ...fee, purpose: 'EICAR' }]
      const clean = [{ ...fee, on: '2026-11-18', purpose: 'Geprüft' }]

      scanned = []
      expect(await send(infected, bookkeeping, 422)).toMatchObject({
        message: expect.stringContaining('Eicar-Test') as string,
      })
      expect((await bank()).total).toBe(before)
      expect(await send(clean)).toEqual({ added: 1, known: 0 })
      // Each whole, as it was sent.
      expect(scanned.map(String)).toEqual(
        [infected, clean].map((each) => camtStatement(iban, each)),
      )
    } finally {
      scans = false
      // Past the lock that lets a transaction go only after the deletion concept (#1331).
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from bank_transactions where tenant_id = '${north.id}' and purpose = 'Geprüft';
         commit;`,
      )
    }
  })

  it('is of the day the bank made it, and never of one before what it tells or to come', async () => {
    const today = todayInGermany()
    const old: CamtEntry = { on: '2017-12-29', cents: -100, purpose: 'Tag des Auszugs' }
    const read = async (entries: readonly CamtEntry[], madeAt?: string) => {
      const file = Buffer.from(camtStatement(iban, entries, { madeAt }))

      await request(app.getHttpServer())
        .post('/bank/statements')
        .set('x-test-identity', bookkeeping)
        .set('content-type', 'application/octet-stream')
        .set('x-file-name', 'tag.xml')
        .send(file)
        .expect(201)

      const { rows } = await admin.query<{ made_on: string }>(
        'select made_on::text from bank_statements where file_sha256 = $1',
        [createHash('sha256').update(file).digest('hex')],
      )

      return rows[0]?.made_on
    }

    try {
      expect(await read([old], '2018-01-02T06:00:00')).toBe('2018-01-02')
      // The later one was told already: the file says it all the same.
      expect(await read([{ ...old, on: '2017-12-28' }, old], '2017-12-28T06:00:00')).toBe(
        '2017-12-29',
      )
      expect(await read([{ ...old, on: '2017-12-27' }])).toBe(today)
      expect(await read([{ ...old, on: '2017-12-26' }], '2999-01-01T06:00:00')).toBe(today)
      // Booked a month ahead at most: further off is a mistake of the file, and in the last years
      // of the calendar no deadline could be worked out from it.
      expect(await read([old, { ...old, on: addDays(today, 31) }], '2017-12-30T06:00:00')).toBe(
        addDays(today, 31),
      )

      for (const on of [addDays(today, 32), '9999-12-31']) {
        expect(await read([old, { ...old, on }], '2017-12-30T06:00:00'), on).toBe(today)
      }
    } finally {
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from bank_transactions where tenant_id = '${north.id}' and purpose = 'Tag des Auszugs';
         commit;`,
      )
    }
  })

  it('brings its account and each transaction once, also when a later one overlaps', async () => {
    expect(await send([fee])).toEqual({ added: 1, known: 0 })
    // The same file again, and one that begins with what is there, twice on that day now.
    expect(await send([fee])).toEqual({ added: 0, known: 1 })
    expect(await send([fee, fee, { ...fee, on: '2026-11-21' }])).toEqual({ added: 2, known: 1 })

    const { accounts, total, openTotal } = await bank()

    expect(accounts).toMatchObject([{ iban, name: 'Volksbank Musterstadt …2051' }])
    expect([total, openTotal]).toEqual([3, 3])
    // Up to a hundred characters, one beyond the first plane of Unicode being one.
    await call('patch', `/bank/accounts/${accounts[0]?.id ?? ''}`, 204, { name: '🏦'.repeat(100) })
    await call('patch', `/bank/accounts/${accounts[0]?.id ?? ''}`, 422, { name: '🏦'.repeat(101) })
    await call('patch', `/bank/accounts/${accounts[0]?.id ?? ''}`, 204, { name: 'Girokonto' })
    await send([{ ...fee, purpose: 'Porto' }])
    expect((await bank()).accounts).toMatchObject([{ name: 'Girokonto' }])
  })

  it('tells two alike of one day apart by the number of the bank, and the same one is one', async () => {
    const coffee = { on: '2026-11-19', cents: -350, purpose: 'Parkhaus' }
    const before = (await bank()).total

    expect(await send([{ ...coffee, reference: 'B-1' }])).toEqual({ added: 1, known: 0 })
    expect(await send([{ ...coffee, reference: 'B-2' }])).toEqual({ added: 1, known: 0 })
    // The day's statement says who it was, which the one of the hour before did not.
    expect(await send([{ ...coffee, reference: 'B-2', name: 'Parkhaus Mitte GmbH' }])).toEqual({
      added: 0,
      known: 1,
    })
    // Two statements in one archive that overlap.
    const packed = await zipBytes(
      ['a.xml', 'b.xml'].map((name, index) => ({
        name,
        bytes: () =>
          Promise.resolve(
            Buffer.from(
              camtStatement(iban, [
                { ...coffee, reference: 'B-3' },
                ...(index === 0 ? [] : [{ ...coffee, on: '2026-11-18' }]),
              ]),
            ),
          ),
      })),
      { time: 0, date: 33 },
    )
    const answer = await request(app.getHttpServer())
      .post('/bank/statements')
      .set('x-test-identity', bookkeeping)
      .set('content-type', 'application/octet-stream')
      .set('x-file-name', 'umsaetze.zip')
      .send(Buffer.from(packed))

    expect(answer.body).toEqual({ added: 2, known: 1 })
    expect((await bank()).total).toBe(before + 4)
  })

  it('tells two of one day apart by the end of a long purpose, which it does not keep', async () => {
    const long = 'Rechnung RE-2026-0042 und weitere, '.repeat(40)
    const paid = (last: string) => [{ on: '2026-11-19', cents: -45_000, purpose: `${long}${last}` }]

    expect(await send(paid('A'))).toEqual({ added: 1, known: 0 })
    expect(await send(paid('B'))).toEqual({ added: 1, known: 0 })
    expect(await send(paid('A'))).toEqual({ added: 0, known: 1 })
    expect(
      (
        await admin.query<{ purpose: string }>(
          'select purpose from bank_transactions where starts_with(purpose, $1)',
          [long.slice(0, 200)],
        )
      ).rows,
    ).toEqual([{ purpose: long.slice(0, 1_000) }, { purpose: long.slice(0, 1_000) }])
  })

  it('brings a batch once, whether a statement tells it as one or in its parts', async () => {
    const batch = (reference: string, on: string): CamtEntry => ({
      on,
      cents: 30_000,
      reference,
      purpose: `Sammler ${reference}`,
    })
    const told = (entry: CamtEntry): CamtEntry => ({
      ...entry,
      parts: [
        { cents: 10_000, name: 'Eins', purpose: `Sammler ${String(entry.reference)}` },
        { cents: 20_000, name: 'Zwei', purpose: `Sammler ${String(entry.reference)}` },
      ],
    })
    const sum = async (reference: string) => {
      const rows = (await bank()).transactions.filter((each) => each.purpose.includes(reference))

      return [rows.length, rows.reduce((cents, row) => cents + row.amountCents, 0)]
    }
    const [first, second, third] = [
      batch('S-1', '2026-11-17'),
      batch('S-2', '2026-11-17'),
      batch('S-3', '2026-11-17'),
    ]

    // What moved so far says less than the statement of the day does later.
    expect(await send([first])).toEqual({ added: 1, known: 0 })
    expect(await send([told(first)])).toEqual({ added: 0, known: 2 })
    expect(await sum('S-1')).toEqual([1, 30_000])
    expect(await send([told(second)])).toEqual({ added: 2, known: 0 })
    expect(await send([second])).toEqual({ added: 0, known: 1 })
    expect(await sum('S-2')).toEqual([2, 30_000])
    // One that gets a number of its own at its details later is the same as well.
    expect(await send([{ ...first, ownReference: 'E-1' }])).toEqual({ added: 0, known: 1 })

    // Both in one archive, and both at the same moment.
    const packed = await zipBytes(
      [third, told(third)].map((entry, index) => ({
        name: `${String(index)}.xml`,
        bytes: () => Promise.resolve(Buffer.from(camtStatement(iban, [entry]))),
      })),
      { time: 0, date: 33 },
    )
    const answer = await request(app.getHttpServer())
      .post('/bank/statements')
      .set('x-test-identity', bookkeeping)
      .set('content-type', 'application/octet-stream')
      .set('x-file-name', 'umsaetze.zip')
      .send(Buffer.from(packed))

    expect(answer.body).toEqual({ added: 1, known: 2 })

    const fourth = batch('S-4', '2026-11-17')
    const both = await Promise.all([send([fourth]), send([told(fourth)])])

    expect(both.filter((each) => Number(each['added']) > 0)).toHaveLength(1)
    expect((await sum('S-4'))[1]).toBe(30_000)
    // The same number on another day, or for another amount, is another booking.
    expect(await send([batch('S-1', '2026-11-18')])).toEqual({ added: 1, known: 0 })
    expect(await sum('S-1')).toEqual([2, 60_000])
    expect(await send([{ ...first, cents: 40_000 }])).toEqual({ added: 1, known: 0 })
    expect(await sum('S-1')).toEqual([3, 100_000])
  })

  it('brings nothing where nothing moved, and is refused where it is something else', async () => {
    const { total } = await bank()

    expect(await send([])).toEqual({ added: 0, known: 0 })

    const answer = await request(app.getHttpServer())
      .post('/bank/statements')
      .set('x-test-identity', bookkeeping)
      .set('content-type', 'application/octet-stream')
      .set('x-file-name', 'umsaetze.csv')
      .send(Buffer.from('Datum;Betrag'))

    expect(answer.status).toBe(422)
    expect((answer.body as Body).message).toContain('CAMT')
    expect((await bank()).total).toBe(total)
  })
})

describe('money that came in', () => {
  it('is booked on the invoice it names with a click, and never twice', async () => {
    const invoice = await issued(berg, 100_000)

    await send([
      {
        on: '2026-11-18',
        cents: 119_000,
        name: 'Thomas Berg',
        iban: 'DE89370400440532013000',
        purpose: `Rg ${invoice.number}`,
      },
    ])

    const row = await about(invoice.number)
    const [proposal] = row.proposals

    expect(proposal).toMatchObject({
      kind: 'receivables',
      customerId: berg,
      shares: [{ documentId: invoice.id, amountCents: 119_000, discountCents: 0 }],
      exact: true,
    })
    await call('post', `/bank/transactions/${row.id}/receivables`, 204, proposal as never)
    expect(await about(invoice.number)).toMatchObject({
      openCents: 0,
      proposals: [],
      links: [{ kind: 'payment', amountCents: 119_000, label: 'Familie Berg', made: true }],
    })
    expect(await balance('1200')).toBe(119_000)

    const again = await call(
      'post',
      `/bank/transactions/${row.id}/receivables`,
      422,
      proposal as never,
    )

    expect(again['message']).toBe('Dieser Umsatz ist schon erledigt.')
    expect(await balance('1200')).toBe(119_000)

    // What the transaction booked itself is reversed where it stands, not let go.
    const [link] = (await about(invoice.number)).links

    await call('delete', `/bank/transactions/${row.id}/links/${link?.id ?? ''}`, 422)
    expect((await about(invoice.number)).openCents).toBe(0)
  })

  it('pays two invoices at once, and what is over is credit of the customer', async () => {
    const [one, two] = [await issued(lang, 10_000), await issued(lang, 20_000)]

    await send([
      { on: '2026-11-19', cents: 36_000, name: 'Lang', purpose: `${one.number} ${two.number}` },
    ])

    const row = await about(one.number)

    expect(row.proposals).toMatchObject([{ restCents: 300, exact: false }])
    await call('post', `/bank/transactions/${row.id}/receivables`, 204, row.proposals[0] as never)

    const { rows } = await admin.query<{ n: string; cents: string }>(
      `select count(*) as n, sum(amount_cents) as cents from payment_allocations
        where document_id = any($1::uuid[])`,
      [[one.id, two.id]],
    )

    expect(rows[0]).toEqual({ n: '2', cents: '35700' })

    const { rows: kept } = await admin.query<{ cents: number }>(
      `select p.amount_cents::int as cents from payments p join bank_links l on l.payment_id = p.id
        where l.transaction_id = $1`,
      [row.id],
    )

    // All of it came in, and the three euros over stay with the customer.
    expect(kept).toEqual([{ cents: 36_000 }])
  })

  it('is open again once its payment is reversed, and gets its proposal back', async () => {
    const invoice = await issued(berg, 5_000)

    await send([{ on: '2026-11-19', cents: 5_950, purpose: invoice.number }])

    const row = await about(invoice.number)

    await call('post', `/bank/transactions/${row.id}/receivables`, 204, row.proposals[0] as never)

    const { rows } = await admin.query<{ id: string }>(
      'select payment_id as id from bank_links where transaction_id = $1',
      [row.id],
    )

    await call(
      'post',
      `/payments/${rows[0]?.id ?? ''}/reversal`,
      200,
      { reversedOn: '2026-11-24' },
      owner,
    )
    expect(await about(invoice.number)).toMatchObject({
      openCents: 5_950,
      links: [],
      proposals: [{ kind: 'receivables' }],
    })
  })

  it('somebody entered by hand already is only put to it, and can be let go again', async () => {
    const invoice = await issued(lang, 7_000)

    await call(
      'post',
      '/payments',
      201,
      {
        customerId: lang,
        amountCents: 8_330,
        receivedOn: '2026-11-20',
        shares: [{ documentId: invoice.id, amountCents: 8_330 }],
      },
      owner,
    )

    const before = await balance('1200')

    await send([{ on: '2026-11-21', cents: 8_330, name: 'Lang', purpose: 'Schon erfasst' }])

    const row = await about('Schon erfasst')

    expect(row.proposals).toMatchObject([{ kind: 'recorded', recorded: { label: 'Familie Lang' } }])
    // Whoever may not read payments is not told whose it is.
    expect(
      (await bank('all', reader)).transactions.find((each) => each.id === row.id)?.proposals,
    ).toMatchObject([{ kind: 'recorded', recorded: { label: 'Zahlung von einem Kunden' } }])

    const proposal = row.proposals[0] as Extract<BankProposal, { kind: 'recorded' }>

    // A transaction of another amount is not this payment.
    await send([{ on: '2026-11-21', cents: 8_331, purpose: 'Ein Cent mehr' }])
    await call(
      'post',
      `/bank/transactions/${(await about('Ein Cent mehr')).id}/links`,
      422,
      proposal.recorded,
    )
    // However the ids are written: the database takes capitals for the same.
    await call('post', `/bank/transactions/${row.id.toUpperCase()}/links`, 204, {
      ...proposal.recorded,
      ids: proposal.recorded.ids.map((id) => id.toUpperCase()),
    })
    expect(await balance('1200')).toBe(before)

    const [link] = (await about('Schon erfasst')).links

    expect(link).toMatchObject({ kind: 'payment', made: false })
    // Put to one transaction, it is proposed to no other.
    await send([{ on: '2026-11-22', cents: 8_330, purpose: 'Noch einmal' }])
    expect((await about('Noch einmal')).proposals).toEqual([])
    // Not while the customer is restricted: open again it would tell whose it is.
    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${north.id}', '${lang}', '2026-11-24', 'email', 'restricted', now(), '2026-12-24');
       commit;`,
    )
    try {
      expect(
        await call('delete', `/bank/transactions/${row.id}/links/${link?.id ?? ''}`, 422),
      ).toMatchObject({
        message:
          'Diese Zuordnung gehört zu einem gesperrten oder gelöschten Kunden und bleibt bestehen.',
      })

      // Nor with the ids written another way, which the database takes for the same.
      for (const [of, id] of [
        [row.id.toUpperCase(), link?.id ?? ''],
        [row.id, (link?.id ?? '').toUpperCase()],
        [row.id.toUpperCase(), (link?.id ?? '').toUpperCase()],
      ] as const) {
        expect(await call('delete', `/bank/transactions/${of}/links/${id}`, 422)).toMatchObject({
          message: expect.stringContaining('gesperrten oder gelöschten Kunden') as unknown,
        })
      }
    } finally {
      // Whatever failed: the tests behind this one need the customer.
      await admin.query('delete from erasure_requests where customer_id = $1', [lang])
    }

    await call(
      'delete',
      `/bank/transactions/${row.id.toUpperCase()}/links/${(link?.id ?? '').toUpperCase()}`,
      204,
    )
    expect((await about('Schon erfasst')).openCents).toBe(8_330)
  })

  it('goes on the invoice it names, not to what somebody else paid in the same week', async () => {
    const [paid, open] = [await issued(berg, 11_100), await issued(lang, 11_100)]

    await call(
      'post',
      '/payments',
      201,
      {
        customerId: berg,
        amountCents: 13_209,
        receivedOn: '2026-11-18',
        shares: [{ documentId: paid.id, amountCents: 13_209 }],
      },
      owner,
    )
    await send([
      { on: '2026-11-20', cents: 13_209, name: 'Sabine Lang', purpose: `Rechnung ${open.number}` },
      { on: '2026-11-19', cents: 13_209, name: 'Unbekannt', purpose: `Zu ${paid.number}` },
    ])

    const proposed = async (text: string) =>
      (await about(text)).proposals.map((each) => [
        each.kind,
        each.exact,
        each.kind === 'recorded' ? each.recorded.label : '',
      ])

    expect(await proposed(`Rechnung ${open.number}`)).toEqual([
      ['receivables', true, ''],
      ['recorded', false, 'Familie Berg'],
    ])
    // Known by the invoice that was paid, whoever the bank says it came from.
    expect((await proposed(`Zu ${paid.number}`))[0]).toEqual(['recorded', true, 'Familie Berg'])
  })
})

describe('money booked by hand before', () => {
  it('stands first also where the bank names an invoice settled long ago', async () => {
    const invoice = await issued(lang, 70_000)

    await send([
      { on: '2026-11-05', cents: 90_000, name: 'Petra Hoffmann', purpose: `Zu ${invoice.number}` },
    ])

    const paid = await about(`Zu ${invoice.number}`)

    await call('post', `/bank/transactions/${paid.id}/receivables`, 204, paid.proposals[0] as never)

    const { rows } = await admin.query<{ id: string }>(
      `select payment_id as id from payment_allocations where tenant_id = $1 and document_id = $2`,
      [north.id, invoice.id],
    )

    await call(
      'post',
      `/payments/${rows[0]?.id ?? ''}/refunds`,
      201,
      { amountCents: 6_700, on: '2026-11-18', key: newId<'payment'>() },
      owner,
    )
    await admin.query(
      `insert into bank_rules (tenant_id, contains, direction, account, text)
         values ($1, 'Petra Hoffmann', 'out', '1800', 'Privatentnahme')`,
      [north.id],
    )
    await send([
      {
        on: '2026-11-20',
        cents: -6_700,
        name: 'Petra Hoffmann',
        purpose: `Zu viel gezahlt ${invoice.number}`,
      },
    ])

    expect((await about('Zu viel gezahlt')).proposals).toMatchObject([
      {
        kind: 'recorded',
        recorded: { kind: 'refund', label: 'Familie Lang' },
        reason: 'Schon gebucht, aber ohne Rechnung, bitte prüfen',
      },
      { kind: 'account', account: '1800' },
    ])
    await admin.query("delete from bank_rules where contains = 'Petra Hoffmann'")
  })

  it.each([
    ['groß-5521', 'GROSS-5521', 'RG-55300'],
    ['Auſﬁ-5522', 'AUSFI-5522', 'RG-55301'],
  ])(
    'stands first also where the bank writes %s of a settled one as %s',
    async (number, capitals, other) => {
      await approved(number, 9_000)
      await send([{ on: '2026-11-05', cents: -10_710, name: 'Müller', purpose: number }])

      const paid = await about(number)

      await call('post', `/bank/transactions/${paid.id}/payables`, 204, paid.proposals[0] as never)
      // Another one of theirs, paid by hand, and a transfer that says only whose it is.
      await call(
        'post',
        `/incoming-invoices/${await approved(other, 4_000)}/payments`,
        201,
        { version: 2, paidOn: '2026-11-19', amountCents: 4_760, discountCents: 0 },
        owner,
      )
      await admin.query(
        `insert into bank_rules (tenant_id, contains, direction, account, text)
         values ($1, 'Noch zu', 'out', '1800', 'Privatentnahme')`,
        [north.id],
      )

      // One after the other: a number is looked for in all that is written on the page.
      for (const purpose of [`Noch zu ${number}`, `Noch zu ${capitals}`]) {
        await send([{ on: '2026-11-20', cents: -4_760, purpose }])
        expect((await about(purpose)).proposals.map((each) => each.kind)).toEqual([
          'recorded',
          'account',
        ])
      }

      // Out of the way of what comes after.
      const row = await about(`Noch zu ${capitals}`)
      const [first] = row.proposals

      await call(
        'post',
        `/bank/transactions/${row.id}/links`,
        204,
        first?.kind === 'recorded'
          ? { kind: first.recorded.kind, ids: [...first.recorded.ids] }
          : {},
      )
      await admin.query("delete from bank_rules where contains = 'Noch zu'")
    },
  )

  it('one by one is put to the transfer that paid it all, and to no part of it', async () => {
    const both = [await approved('RG-51001', 5_000), await approved('RG-51002', 2_000)]

    for (const [index, amountCents] of [5_950, 2_380].entries()) {
      await call(
        'post',
        `/incoming-invoices/${both[index] ?? ''}/payments`,
        201,
        { version: 2, paidOn: '2026-11-19', amountCents, discountCents: 0 },
        owner,
      )
    }

    const before = await balance('1200')

    await send([
      { on: '2026-11-20', cents: -8_330, name: 'Müller', purpose: 'RG-51001 und RG-51002' },
    ])

    const row = await about('RG-51001 und')
    const [proposal] = row.proposals

    if (proposal?.kind !== 'recorded') {
      throw new Error('What was booked is not proposed.')
    }

    const { kind, ids } = proposal.recorded

    expect([proposal.exact, ids.length]).toEqual([true, 2])

    // One of them is not all of it, one that is not there is nothing, and none is none.
    for (const others of [ids.slice(1), [...ids, newId<'payment'>()], [], undefined, ids[0]]) {
      await call('post', `/bank/transactions/${row.id}/links`, 422, { kind, ids: others })
    }

    await call('post', `/bank/transactions/${row.id}/links`, 204, { kind, ids: [...ids] })

    const { openCents, links } = await about('RG-51001 und')

    expect(openCents).toBe(0)
    expect(links.map((each) => each.amountCents).toSorted((a, b) => a - b)).toEqual([
      -5_950, -2_380,
    ])
    expect(await balance('1200')).toBe(before)

    // Paid and put to its transfer, a number still says whose it is.
    const third = await approved('RG-51003', 4_000)

    await call(
      'post',
      `/incoming-invoices/${third}/payments`,
      201,
      { version: 2, paidOn: '2026-11-19', amountCents: 4_760, discountCents: 0 },
      owner,
    )
    await send([
      { on: '2026-11-20', cents: -4_760, name: 'Factoring AG', purpose: 'Rest aus RG-51001' },
    ])
    expect((await about('Rest aus')).proposals).toMatchObject([
      { kind: 'recorded', reason: 'Schon gebucht für eine andere Rechnung, bitte prüfen' },
    ])

    // Let go of one by one.
    for (const [index, link] of links.entries()) {
      await call('delete', `/bank/transactions/${row.id}/links/${link.id}`, 204)
      expect((await about('RG-51001 und')).links).toHaveLength(1 - index)
    }

    expect((await about('RG-51001 und')).proposals).toMatchObject([{ recorded: { ids } }])
  })
})

describe('what is not to be shown or not booked any more', () => {
  it('names no customer who is restricted, and none of what the bank said about them', async () => {
    const { id } = await about('Schon erfasst')

    // What the transaction before was put to is booked as a payment of Lang.
    const row = (await bank()).transactions.find((each) =>
      each.links.some((link) => link.label === 'Familie Berg'),
    )

    expect(row).toMatchObject({
      partnerName: 'Thomas Berg',
      partnerIban: 'DE89370400440532013000',
      purpose: expect.stringContaining('Rg ') as string,
    })

    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${north.id}', '${berg}', '2026-11-24', 'email', 'restricted', now(), '2026-12-24');
       commit;`,
    )

    const shown = (await bank()).transactions

    expect(shown.find((each) => each.id === row?.id)).toMatchObject({
      partnerName: null,
      partnerIban: null,
      purpose: '',
    })
    expect(JSON.stringify(shown)).not.toContain('Familie Berg')
    expect(shown.find((each) => each.id === id)).toBeDefined()
    await admin.query('delete from erasure_requests where customer_id = $1', [berg])
  })

  it('names them no more either where a booking by hand does', async () => {
    const byHand = (text: string) =>
      call(
        'post',
        '/journal/manual',
        201,
        {
          bookedOn: '2026-11-20',
          text,
          chart: 'skr03',
          lines: [
            { account: '1200', side: 'debit', amountCents: 4_321 },
            { account: '1890', side: 'credit', amountCents: 4_321 },
          ],
          customerId: berg,
        },
        owner,
      )

    await byHand('Erstattung an Berg')
    await send([{ on: '2026-11-20', cents: 4_321, name: 'Thomas Berg', purpose: 'Eins von Hand' }])

    const row = await about('Eins von Hand')
    const shown = async () => (await bank()).transactions.find((each) => each.id === row.id)

    expect(row.proposals).toMatchObject([{ recorded: { label: 'Erstattung an Berg' } }])
    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${north.id}', '${berg}', '2026-11-24', 'email', 'restricted', now(), '2026-12-24');
       commit;`,
    )

    const proposal = (await shown())?.proposals[0]

    if (proposal?.kind !== 'recorded') {
      throw new Error('What was booked is not proposed.')
    }

    // Open, somebody has to book it: the bank still says of whom it is, and nothing else does.
    expect([proposal.recorded.label, (await shown())?.partnerName]).toEqual([
      'gesperrter oder gelöschter Kunde',
      'Thomas Berg',
    ])
    await call('post', `/bank/transactions/${row.id}/links`, 204, {
      kind: 'entry',
      ids: [...proposal.recorded.ids],
    })
    expect(await shown()).toMatchObject({
      partnerName: null,
      partnerIban: null,
      purpose: '',
      links: [{ kind: 'entry', label: 'gesperrter oder gelöschter Kunde', hidden: true }],
    })
    await admin.query('delete from erasure_requests where customer_id = $1', [berg])
    expect(await shown()).toMatchObject({
      partnerName: 'Thomas Berg',
      links: [{ label: 'Erstattung an Berg', hidden: false }],
    })
  })

  it('tells of one who was deleted once their payment is reversed only until it is booked anew', async () => {
    const { id } = await call(
      'post',
      '/customers',
      201,
      { kind: 'private', name: 'Familie Wegzug', ...invoiceable },
      office,
    )
    const received = async (customer: unknown, on: string) => {
      const payment = newId<'payment'>()

      await admin.query(
        `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
           values ($1, $2, $3, 6600, $4, 'outside')`,
        [payment, north.id, customer, on],
      )

      return payment
    }
    const reversed = async (payment: string) =>
      admin.query(
        "update payments set reversed_on = '2026-11-22', reversed_at = now() where id = $1",
        [payment],
      )

    await send([
      {
        on: '2026-11-20',
        cents: 6_600,
        name: 'Udo Wegzug',
        iban: theirIban,
        purpose: 'Vor dem Umzug',
      },
    ])

    const row = (await about('Vor dem Umzug')).id
    const shown = async (who = bookkeeping) =>
      saidBy((await bank('all', who)).transactions.find((each) => each.id === row))
    const open = ['Udo Wegzug', theirIban, 'Vor dem Umzug']
    const hidden = nothingSaid
    const theirs = await received(id, '2026-11-20')

    await call('post', `/bank/transactions/${row}/links`, 204, { kind: 'payment', ids: [theirs] })
    await admin.query('update customers set deleted_at = now() where id = $1', [id])
    expect(await shown()).toEqual(hidden)
    await reversed(theirs)
    // Somebody has to book it anew, and the tax adviser does not (#326).
    expect(await shown()).toEqual(open)
    expect(await shown(adviser)).toEqual(hidden)
    await call('put', `/bank/transactions/${row}/ignored`, 204)
    expect(await shown()).toEqual(hidden)
    await call('delete', `/bank/transactions/${row}/ignored`, 204)
    expect(await shown()).toEqual(open)

    // Of somebody else after all, it says so.
    const other = await received(lang, '2026-11-20')

    await call('post', `/bank/transactions/${row}/links`, 204, { kind: 'payment', ids: [other] })
    expect(await shown()).toEqual(open)
    expect(await shown(adviser)).toEqual(open)
    await reversed(other)
    // On an account it is nobody's, and may be theirs all the same.
    await call('post', `/bank/transactions/${row}/booking`, 204, {
      account: '1890',
      text: 'Ohne Rechnung',
    })
    expect(await shown()).toEqual(hidden)
  })

  it('tells whoever does not book of nobody restricted, whose document a transaction names (#326)', async () => {
    const { id } = await call(
      'post',
      '/customers',
      201,
      { kind: 'private', name: 'Familie Nummer', ...invoiceable },
      office,
    )
    const numbers = []

    for (const cents of [31_100, 32_200, 33_300, 34_400]) {
      numbers.push((await issued(String(id), cents)).number)
    }

    const [open, ignored, booked, others] = numbers

    // Amounts that fit no invoice: only the number says whose they are.
    const paid: readonly (readonly [number, string, string])[] = [
      [1_011, 'Ina Nummer', `Offen ${String(open)}`],
      [1_012, 'Ina Nummer', `Weg ${String(ignored)}`],
      [1_013, 'Ina Nummer', `Konto ${String(booked)}`],
      [1_014, 'Lang', `Statt ${String(others)}`],
      [1_015, 'Ida Nummer', 'Ohne Beleg'],
    ]

    await send(
      paid.map(([cents, name, purpose]) => ({
        on: '2026-11-20',
        cents,
        name,
        iban: theirIban,
        purpose,
      })),
    )

    const rowOf = async (cents: number, who = bookkeeping) =>
      (await bank('all', who)).transactions.find((each) => each.amountCents === cents)
    const idOf = async (cents: number) => String((await rowOf(cents))?.id)

    await call('put', `/bank/transactions/${await idOf(1_012)}/ignored`, 204)
    await call('post', `/bank/transactions/${await idOf(1_013)}/booking`, 204, {
      account: '1890',
      text: 'Ohne Rechnung',
    })

    // Booked as a payment of somebody else, it is theirs, whatever it names.
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 1014, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await call('post', `/bank/transactions/${await idOf(1_014)}/links`, 204, {
      kind: 'payment',
      ids: [payment],
    })

    const shown = async (who: string) => {
      const { transactions } = await bank('all', who)

      return paid.map(([cents]) => saidBy(transactions.find((each) => each.amountCents === cents)))
    }
    const said = paid.map(([, name, purpose]) => [name, theirIban, purpose])

    expect(await shown(adviser)).toEqual(said)
    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${north.id}', '${String(id)}', '2026-11-24', 'email', 'restricted', now(), '2026-12-24');
       commit;`,
    )

    expect(await shown(adviser)).toEqual([nothingSaid, nothingSaid, nothingSaid, said[3], said[4]])
    expect(await shown(bookkeeping)).toEqual(said)
    await admin.query('delete from erasure_requests where customer_id = $1', [id])
  })

  it('tells them of nobody restricted on a page with nothing left to book either (#326)', async () => {
    // A business of its own, whose bank holds nothing else.
    const west = newId<'tenant'>()
    const [there, books] = [as(west, 'office'), as(west, 'owner')]

    await admin.query("insert into tenants (id, name) values ($1, 'Elektro West GmbH')", [west])
    await readyToInvoice(admin, west)

    const { id: customer } = await call(
      'post',
      '/customers',
      201,
      { kind: 'private', name: 'Familie Still', ...invoiceable },
      there,
    )
    const { id: invoice } = await call(
      'post',
      '/documents',
      201,
      {
        customerId: customer,
        kind: 'final_invoice',
        documentDate: '2026-11-03',
        serviceFrom: '2026-10-01',
        serviceUntil: '2026-10-30',
      },
      there,
    )

    await call(
      'post',
      `/documents/${String(invoice)}/lines`,
      201,
      { designation: 'Prüfung', quantityMilli: 1000, unit: 'flat_rate', unitPriceCents: 5_000 },
      there,
    )

    const { number } = await call('post', `/documents/${String(invoice)}/issue`, 201, {}, there)

    await send(
      [
        {
          on: '2026-11-20',
          cents: 1_016,
          name: 'Ina Still',
          iban: theirIban,
          purpose: `Zu ${String(number)}`,
        },
      ],
      books,
    )

    const [only] = (await bank('all', books)).transactions

    await call('put', `/bank/transactions/${String(only?.id)}/ignored`, 204, {}, books)
    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${west}', '${String(customer)}', '2026-11-24', 'email', 'restricted', now(), '2026-12-24');
       commit;`,
    )

    expect(only?.openCents).not.toBe(0)

    const shown = async (who: string) =>
      (await bank('all', who)).transactions.map((each) => [...saidBy(each), each.openCents])

    expect(await shown(as(west, 'tax_adviser'))).toEqual([[...nothingSaid, 0]])
    expect(await shown(books)).toEqual([['Ina Still', theirIban, `Zu ${String(number)}`, 0]])
    await admin.query('delete from erasure_requests where customer_id = $1', [customer])
  })

  it('names nobody who was deleted in what is proposed as booked already', async () => {
    const { id } = await call(
      'post',
      '/customers',
      201,
      { kind: 'private', name: 'Familie Verborgen', ...invoiceable },
      office,
    )

    await admin.query(
      `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, 7700, '2026-11-20', 'outside')`,
      [north.id, id],
    )
    await send([
      {
        on: '2026-11-20',
        cents: 7_700,
        name: 'Ute Verborgen',
        iban: theirIban,
        purpose: 'Vor dem Auszug',
      },
    ])
    expect((await about('Vor dem Auszug')).proposals).toMatchObject([
      { kind: 'recorded', recorded: { label: 'Familie Verborgen' }, exact: true },
    ])
    await admin.query('update customers set deleted_at = now() where id = $1', [id])
    // Nor is their name compared with that of the bank any more.
    expect((await about('Vor dem Auszug')).proposals).toMatchObject([
      { kind: 'recorded', recorded: { label: 'gesperrter oder gelöschter Kunde' }, exact: false },
    ])

    // Beside it the bank says who it is, but only to whoever books it (#326).
    const said = async (who: string) =>
      saidBy((await bank('all', who)).transactions.find((each) => each.amountCents === 7_700))
    const all = ['Ute Verborgen', theirIban, 'Vor dem Auszug']

    expect(await said(bookkeeping)).toEqual(all)
    expect(await said(adviser)).toEqual(nothingSaid)
    await admin.query('update customers set deleted_at = null where id = $1', [id])
    expect(await said(adviser)).toEqual(all)
  })

  it.each([
    ['skr03', '4970'],
    ['skr04', '6855'],
    [null, null],
  ])('names the account its chart has for the charges of the bank: %s', async (chart, account) => {
    const tenant = newId<'tenant'>()

    await admin.query('insert into tenants (id, name) values ($1, $2)', [
      tenant,
      `Elektro ${chart ?? 'ohne Rahmen'} GmbH`,
    ])

    if (chart !== null) {
      await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
        tenant,
        chart,
      ])
    }

    expect(await bank('all', as(tenant as TenantId, 'owner'))).toMatchObject({
      chart,
      chargesAccount: account,
    })
  })

  it('is refused with a sentence where a request brings nothing along', async () => {
    const { id } = await about('Ein Cent mehr')
    const [account] = (await bank()).accounts

    for (const [method, path] of [
      ['post', `/bank/transactions/${id}/receivables`],
      ['post', `/bank/transactions/${id}/payables`],
      ['post', `/bank/transactions/${id}/booking`],
      ['post', `/bank/transactions/${id}/links`],
      ['patch', `/bank/accounts/${account?.id ?? ''}`],
    ] as const) {
      const answer = await request(app.getHttpServer())
        [method](path)
        .set('x-test-identity', bookkeeping)

      expect([path, answer.status]).toEqual([path, 422])
    }

    const { message } = await call('post', `/bank/transactions/${id}/payables`, 422, {
      payments: Array.from({ length: mostPaidAtOnce + 1 }, () => ({})),
    })

    expect(message).toContain(`höchstens ${String(mostPaidAtOnce)} Eingangsrechnungen`)
  })

  it('proposes no refund that was reversed with its payment', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 3300, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ($1, $2, 'refund', 3300, '2026-11-21')`,
      [north.id, payment],
    )
    await send([{ on: '2026-11-21', cents: -3_300, purpose: 'Rückzahlung Lang' }])
    expect((await about('Rückzahlung Lang')).proposals).toMatchObject([{ kind: 'recorded' }])
    await admin.query(
      "update payments set reversed_on = '2026-11-22', reversed_at = now() where id = $1",
      [payment],
    )
    expect((await about('Rückzahlung Lang')).proposals).toEqual([])
  })

  it('looks for a refund before its day only where a cancellation recorded it anew', async () => {
    const received = async () => {
      const id = newId<'payment'>()

      await admin.query(
        `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
           values ($1, $2, $3, 5500, '2026-11-20', 'outside')`,
        [id, north.id, lang],
      )

      return id
    }
    const payment = await received()
    const reasons = async () =>
      (await about('Rückzahlung vorab')).proposals.map((each) => each.reason)

    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ($1, $2, 'refund', 5500, '2026-12-05')`,
      [north.id, payment],
    )
    await send([{ on: '2026-11-24', cents: -5_500, purpose: 'Rückzahlung vorab' }])
    // Entered by hand on a day of its own, which is no neighbour of the bank's.
    expect(await reasons()).toEqual([])

    for (const [on, found] of [
      ['2026-12-04', []],
      [
        '2026-12-05',
        ['Schon gebucht, durch ein Storno neu erfasst, nur der Betrag passt, bitte prüfen'],
      ],
    ] as const) {
      await admin.query('update payments set reversed_on = $2, reversed_at = now() where id = $1', [
        await received(),
        on,
      ])
      expect(await reasons()).toEqual(found)
    }
  })

  it('looks for a refund on its own day where its payment was cancelled itself and the refund stayed', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 5600, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ($1, $2, 'refund', 5600, '2026-12-05')`,
      [north.id, payment],
    )
    await admin.query(
      `update payments set reversed_on = '2026-12-05', reversed_at = now(), refunds_kept = true
        where id = $1`,
      [payment],
    )
    await send([
      { on: '2026-11-24', cents: -5_600, purpose: 'Rückzahlung bleibt, vorab' },
      { on: '2026-12-05', cents: -5_600, purpose: 'Rückzahlung bleibt, am Tag' },
    ])
    // No other payment stands in its place, so nothing was recorded anew.
    expect((await about('Rückzahlung bleibt, vorab')).proposals).toEqual([])
    expect((await about('Rückzahlung bleibt, am Tag')).proposals).toHaveLength(1)
  })

  it('is not put to a payment that is reversed at the same moment', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 4600, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await send([{ on: '2026-11-20', cents: 4_600, purpose: 'Zugleich storniert' }])

    const { id } = await about('Zugleich storniert')
    const answer = await whileHeld(
      () =>
        request(app.getHttpServer())
          .post(`/bank/transactions/${id}/links`)
          .set('x-test-identity', bookkeeping)
          .send({ kind: 'payment', ids: [payment] }),
      (holder) =>
        holder.query(
          "update payments set reversed_on = '2026-11-22', reversed_at = now() where id = $1",
          [payment],
        ),
    )

    expect(answer.status).toBe(422)
    expect((answer.body as Body).message).toContain('passt nicht mehr')

    const { rows } = await admin.query('select id from bank_links where transaction_id = $1', [id])

    expect(rows).toEqual([])
  })

  it('is let go of without a circle with somebody who takes its link along', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 4700, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await send([{ on: '2026-11-20', cents: 4_700, purpose: 'Zugleich umgebucht' }])

    const { id } = await about('Zugleich umgebucht')

    await call('post', `/bank/transactions/${id}/links`, 204, { kind: 'payment', ids: [payment] })

    const [link] = (await about('Zugleich umgebucht')).links
    const answer = await whileHeld(
      () =>
        request(app.getHttpServer())
          .delete(`/bank/transactions/${id}/links/${link?.id ?? ''}`)
          .set('x-test-identity', bookkeeping),
      (holder) => holder.query('delete from bank_links where transaction_id = $1', [id]),
    )

    expect(answer.status).toBe(422)
    expect((answer.body as Body).message).toContain('Lösen lässt sich nur')
  })

  it('is booked once where two book it at the same moment', async () => {
    await send([{ on: '2026-11-20', cents: 5_300, purpose: 'Zugleich gebucht' }])

    const { id } = await about('Zugleich gebucht')
    const ask = () =>
      request(app.getHttpServer())
        .post(`/bank/transactions/${id}/booking`)
        .set('x-test-identity', bookkeeping)
        .send({ openCents: 5_300, account: '1890', text: 'Einmal' })
    let second: Promise<Response> | undefined
    const first = await whileHeld(ask, async () => {
      second = ask().then((given) => given)
      await expect
        .poll(
          async () => {
            const { rows } = await admin.query<{ n: number }>(
              `select count(*)::int as n from pg_stat_activity
                where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
            )

            return rows[0]?.n
          },
          { timeout: 5_000 },
        )
        .toBe(2)
    })

    expect([first.status, (await second)?.status].toSorted()).toEqual([204, 422])
    expect((await about('Zugleich gebucht')).links).toHaveLength(1)
  })

  it('is booked without a circle with somebody who puts its link anew', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 1900, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await send([{ on: '2026-11-20', cents: 4_900, purpose: 'Zum Teil zugeordnet' }])

    const { id } = await about('Zum Teil zugeordnet')
    const put = (client: Pool | PoolClient) =>
      client.query(
        `insert into bank_links (tenant_id, transaction_id, payment_id, amount_cents, made)
           values ($1, $2, $3, 1900, false)`,
        [north.id, id, payment],
      )

    await put(admin)

    const answer = await whileHeld(
      () =>
        request(app.getHttpServer())
          .post(`/bank/transactions/${id}/booking`)
          .set('x-test-identity', bookkeeping)
          .send({ openCents: 3_000, account: '1890', text: 'Rest' }),
      async (holder) => {
        await holder.query('delete from bank_links where transaction_id = $1', [id])
        await put(holder)
      },
    )

    expect([answer.status, answer.body]).toEqual([204, {}])
    expect((await about('Zum Teil zugeordnet')).openCents).toBe(0)
  })

  it('says who was faster where two put the same payment to a transaction at once', async () => {
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 4400, '2026-11-20', 'outside')`,
      [payment, north.id, lang],
    )
    await send([
      { on: '2026-11-20', cents: 4_400, purpose: 'Doppelt eins' },
      { on: '2026-11-20', cents: 4_400, purpose: 'Doppelt zwei' },
    ])

    const rows = [await about('Doppelt eins'), await about('Doppelt zwei')]
    const answers = await Promise.all(
      rows.map((row) =>
        request(app.getHttpServer())
          .post(`/bank/transactions/${row.id}/links`)
          .set('x-test-identity', bookkeeping)
          .send({ kind: 'payment', ids: [payment] }),
      ),
    )
    const [won, lost] = answers.toSorted((left, right) => left.status - right.status)

    expect([won?.status, lost?.status]).toEqual([204, 422])
    expect((lost?.body as Body).message).toMatch(/anderen Umsatz zugeordnet|passt nicht mehr/)
  })
})

describe('money that went out', () => {
  it('pays the invoice of a supplier, and more than the transaction has it pays not', async () => {
    const id = await approved('RG-88123', 10_000)

    await send([{ on: '2026-11-20', cents: -11_900, name: 'Müller', purpose: 'RG-88123' }])

    const row = await about('RG-88123')

    expect(row.proposals).toMatchObject([{ kind: 'payables', payments: [{ invoiceId: id }] }])

    const before = await balance('1200')
    const other = await approved('RG-88124', 10_000)

    await call('post', `/bank/transactions/${row.id}/payables`, 422, {
      payments: [
        { invoiceId: id, amountCents: 11_900 },
        { invoiceId: other, amountCents: 100 },
      ],
    })
    expect(await balance('1200')).toBe(before)

    const received = await call('post', `/bank/transactions/${row.id}/receivables`, 422, {
      customerId: berg,
      shares: [],
    })

    expect(received['message']).toBe('Geld, das hinausging, ist keine Zahlung eines Kunden.')
    await call('post', `/bank/transactions/${row.id}/payables`, 204, row.proposals[0] as never)
    expect(await balance('1200')).toBe(before - 11_900)
    expect(await call('get', `/incoming-invoices/${id}`, 200, {}, owner)).toMatchObject({
      openCents: 0,
    })

    // Booked in part, what is left over is still to be booked, and not set aside.
    await send([{ on: '2026-11-21', cents: -12_000, name: 'Müller', purpose: 'Zu viel' }])

    const much = await about('Zu viel')

    await call('post', `/bank/transactions/${much.id}/payables`, 204, {
      payments: [{ invoiceId: other, amountCents: 11_900 }],
    })
    expect((await about('Zu viel')).openCents).toBe(-100)
    await call('put', `/bank/transactions/${much.id}/ignored`, 422)
  })

  it('proposes two invoices of one supplier together', async () => {
    const both = [await approved('RG-90311', 10_000), await approved('RG-90312', 20_000)]

    await send([
      { on: '2026-11-22', cents: -35_700, name: 'Müller', purpose: 'RG-90311 und RG-90312' },
    ])
    expect((await about('RG-90311 und RG-90312')).proposals).toMatchObject([
      { kind: 'payables', payments: both.map((invoiceId) => ({ invoiceId })) },
    ])
  })

  it('pays several invoices without a circle with somebody who pays one of them', async () => {
    const first = await approved('RG-90001', 10_000)
    const second = await approved('RG-90002', 10_000)

    await send([{ on: '2026-11-21', cents: -23_800, name: 'Müller', purpose: 'Sammelzahlung' }])

    const row = await about('Sammelzahlung')
    const before = await balance('1200')
    const paying = await admin.connect()

    try {
      // As a payment goes: it holds its invoice, and then writes, which takes the chain of the log.
      await paying.query('begin')
      await paying.query("select set_config('app.tenant_id', $1, true)", [north.id])
      await paying.query('select id from incoming_invoices where id = $1 for update', [second])

      const beside = call('post', `/bank/transactions/${row.id}/payables`, 204, {
        payments: [
          { invoiceId: first, amountCents: 11_900 },
          { invoiceId: second, amountCents: 11_900 },
        ],
      })

      await waitingFor(admin, paying, beside)
      await paying.query('select file_naming_lock($1)', [north.id])
      await paying.query('commit')
      await beside
    } finally {
      await paying.query('rollback')
      paying.release()
    }

    expect((await about('Sammelzahlung')).openCents).toBe(0)
    expect(await balance('1200')).toBe(before - 23_800)

    for (const id of [first, second]) {
      expect(await call('get', `/incoming-invoices/${id}`, 200, {}, owner)).toMatchObject({
        openCents: 0,
      })
    }
  })

  it('goes on an account, and a rule of the business proposes the same the next time', async () => {
    const row = await about('Kontoführung November')
    const before = await balance('1200')

    await call('post', `/bank/transactions/${row.id}/booking`, 422, {
      account: '1200',
      text: 'Bank',
    })
    await call('post', `/bank/transactions/${row.id}/booking`, 422, {
      account: '1400',
      text: 'Nein',
    })

    // Longer than a booking or a rule takes: said, and nothing booked.
    for (const length of [61, 201]) {
      await call('post', `/bank/transactions/${row.id}/booking`, 422, {
        account: '4970',
        text: 'K'.repeat(length),
        remember: 'Kontoführung',
      })
    }

    for (const remember of ['ab', '']) {
      await call('post', `/bank/transactions/${row.id}/booking`, 422, {
        account: '4970',
        text: 'Kontoführung',
        remember,
      })
    }

    // Refused with its rule, it booked nothing either.
    expect(await balance('4970')).toBe(0)
    await call('post', `/bank/transactions/${row.id}/booking`, 204, {
      account: '4970',
      text: 'Kontoführung',
      remember: 'Kontoführung',
    })
    expect([await balance('4970'), await balance('1200')]).toEqual([890, before - 890])
    await send([{ ...fee, on: '2026-11-23', purpose: 'KONTOFÜHRUNG DEZEMBER' }])
    expect((await about('DEZEMBER')).proposals).toEqual([
      {
        kind: 'account',
        account: '4970',
        text: 'Kontoführung',
        reason: 'Regel „Kontoführung“',
        exact: true,
      },
    ])

    // The same rule in capitals is that one, and what was said last holds; the
    // one for money coming in stays as it is.
    await send([
      { on: '2026-11-23', cents: 310, purpose: 'Erstattung Kontoführung' },
      { ...fee, on: '2026-11-24', purpose: 'Kontoführung Januar' },
    ])

    for (const [text, remember] of [
      ['Erstattung', 'Kontoführung'],
      ['Januar', 'KONTOFÜHRUNG'],
    ] as const) {
      await call('post', `/bank/transactions/${(await about(text)).id}/booking`, 204, {
        account: '1890',
        text,
        remember,
      })
    }

    const { rules } = await bank()

    expect(
      rules
        .map((each) => [each.direction, each.contains, each.account, each.text])
        .toSorted((one, other) => String(one[0]).localeCompare(String(other[0]))),
    ).toEqual([
      ['in', 'Kontoführung', '1890', 'Erstattung'],
      ['out', 'KONTOFÜHRUNG', '1890', 'Januar'],
    ])
    expect((await about('DEZEMBER')).proposals).toMatchObject([{ account: '1890' }])

    for (const { id } of rules) {
      // Also where somebody says it anew at the same moment.
      const gone = await whileHeld(
        () =>
          request(app.getHttpServer())
            .delete(`/bank/rules/${id}`)
            .set('x-test-identity', bookkeeping),
        (holder) => holder.query("update bank_rules set text = 'Neu' where id = $1", [id]),
      )

      expect([gone.status, gone.body]).toEqual([204, {}])
    }

    expect((await about('DEZEMBER')).proposals).toEqual([])
    // Two characters are two, also where a computer counts one of them double.
    expect(
      await call('post', `/bank/transactions/${(await about('DEZEMBER')).id}/booking`, 422, {
        account: '4970',
        text: 'Kontoführung',
        remember: '😀a',
      }),
    ).toMatchObject({ message: expect.stringContaining('3 bis 100 Zeichen') as string })
  })

  it('goes on an account, or to a booking by hand, from before the chart of accounts begins', async () => {
    const before = await balance('4970')

    await send([
      { on: '2023-12-29', cents: -1_230, purpose: 'Gebühr aus dem alten Jahr' },
      { on: '2023-12-28', cents: 45_600, purpose: 'Umbuchung aus dem alten Jahr' },
      { on: '2023-12-30', cents: -780, purpose: 'Von Hand aus dem alten Jahr' },
    ])

    for (const [text, account] of [
      ['Gebühr aus', '4970'],
      ['Umbuchung aus', '1360'],
    ] as const) {
      const { id } = await about(text)

      // None of the lines of the cash book is asked for, which is no line that is gone.
      await call('post', `/bank/transactions/${id}/booking`, 204, {
        account,
        text,
        cashEntryId: null,
      })
      expect((await about(text)).openCents).toBe(0)
    }

    expect(await balance('4970')).toBe(before + 1_230)

    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2024-01-02',
        text: 'Gebühr von Hand',
        chart: 'skr03',
        lines: [
          { account: '4970', side: 'debit', amountCents: 780 },
          { account: '1200', side: 'credit', amountCents: 780 },
        ],
      },
      owner,
    )

    const row = await about('Von Hand aus')
    const [proposal] = row.proposals

    expect(proposal).toMatchObject({ kind: 'recorded', recorded: { label: 'Gebühr von Hand' } })
    await call(
      'post',
      `/bank/transactions/${row.id}/links`,
      204,
      (proposal as Extract<BankProposal, { kind: 'recorded' }>).recorded,
    )
    expect((await about('Von Hand aus')).openCents).toBe(0)
  })

  it('counts in the year the money moved, also once its month is closed (#341)', async () => {
    // No form of 2025 is on board, so the year after it is asked.
    const expenses = async () => {
      const { statement } = (await call('get', '/income-statements/2026', 200, {}, owner)) as {
        statement: { expenseCents: number }
      }

      return statement.expenseCents
    }
    const before = await expenses()

    await send([{ on: '2025-12-30', cents: -4_200, name: 'Bank', purpose: 'Jahresgebühr 2025' }])
    await admin.query(
      'insert into journal_periods (tenant_id, year, month) values ($1, 2025, 12)',
      [north.id],
    )

    const row = await about('Jahresgebühr 2025')

    await call('post', `/bank/transactions/${row.id}/booking`, 204, {
      account: '4970',
      text: 'Jahresgebühr',
    })

    const { rows } = await admin.query<{ booked: string; day: string }>(
      "select booked_on::text as booked, document_date::text as day from journal_entries where tenant_id = $1 and text = 'Jahresgebühr'",
      [north.id],
    )

    expect(rows).toEqual([{ booked: '2026-01-01', day: '2025-12-30' }])
    expect(await expenses()).toBe(before)

    // And of this year it counts once, whichever month took it.
    await send([{ on: '2026-01-20', cents: -1_300, name: 'Bank', purpose: 'Gebühr Januar' }])
    await admin.query('insert into journal_periods (tenant_id, year, month) values ($1, 2026, 1)', [
      north.id,
    ])

    const january = await about('Gebühr Januar')

    await call('post', `/bank/transactions/${january.id}/booking`, 204, {
      account: '4970',
      text: 'Gebühr',
    })
    expect(await expenses()).toBe(before + 1_300)
  })

  it('settles a line of the cash book once, and leaves it to nobody else', async () => {
    const line = async (kind: string, on: string, amountCents: number, text: string) =>
      call('post', '/cash-book', 201, { kind, on, amountCents, text }, owner)

    await line('contribution', '2026-11-10', 200_000, 'Wechselgeld')
    await line('to_bank', '2026-11-17', 59_500, 'Einzahlung')
    await send([
      { on: '2026-11-18', cents: 59_500, purpose: 'SB-Einzahlung A' },
      { on: '2026-11-20', cents: 59_500, purpose: 'SB-Einzahlung B' },
      { on: '2026-11-20', cents: 59_500, purpose: 'SB-Einzahlung C' },
    ])

    const before = await balance('1360')
    const proposed = async (text: string) =>
      (await about(text)).proposals.filter((each) => each.kind === 'account')
    const [proposal] = await proposed('Einzahlung A')

    expect(proposal).toMatchObject({
      account: '1360',
      reason: expect.stringMatching(/Kassenbuch Nr\. \d+/) as string,
    })
    expect(await proposed('Einzahlung B')).toEqual([proposal])
    await call(
      'post',
      `/bank/transactions/${(await about('Einzahlung A')).id}/booking`,
      204,
      proposal as never,
    )
    expect(await balance('1360')).toBe(before - 59_500)
    // Settled, it is proposed to no other, and somebody whose list is older is told so.
    expect(await proposed('Einzahlung B')).toEqual([])
    await call(
      'post',
      `/bank/transactions/${(await about('Einzahlung B')).id}/booking`,
      422,
      proposal as never,
    )
    expect(await balance('1360')).toBe(before - 59_500)

    // By two at once it is settled only one time.
    await line('to_bank', '2026-11-19', 59_500, 'Einzahlung')

    const [next] = await proposed('Einzahlung B')

    expect(next).toMatchObject({ cashEntryId: expect.any(String) as unknown })

    const two = [await about('Einzahlung B'), await about('Einzahlung C')]
    const answers = await Promise.all(
      two.map((row) =>
        request(app.getHttpServer())
          .post(`/bank/transactions/${row.id}/booking`)
          .set('x-test-identity', bookkeeping)
          .send({ ...next, cashEntryId: next?.cashEntryId?.toUpperCase() }),
      ),
    )

    expect(answers.map((each) => each.status).toSorted()).toEqual([204, 422])
    // The second line brought as much as its transaction took.
    expect(await balance('1360')).toBe(before - 59_500)
    await line('to_bank', '2026-11-24', 12_300, 'Einzahlung')
    await send([
      { on: '2026-11-24', cents: 12_300, purpose: 'Von Hand eins' },
      { on: '2026-11-25', cents: 12_300, purpose: 'Von Hand zwei' },
    ])

    const [last] = await proposed('Hand zwei')

    expect(last).toMatchObject({ cashEntryId: expect.any(String) as unknown })
    // By hand it is settled as well, where somebody says so.
    await call('post', `/bank/transactions/${(await about('Hand eins')).id}/booking`, 204, {
      account: '1360',
      text: 'Bargeld',
      cashEntryId: last?.cashEntryId,
    })
    expect(await proposed('Hand zwei')).toEqual([])

    // Its booking taken back, the line is on its way again.
    const { rows } = await admin.query<{ id: string }>(
      `select l.journal_entry_id as id from bank_links l
         join bank_transactions t on t.id = l.transaction_id where t.purpose = 'Von Hand eins'`,
    )

    await call(
      'post',
      `/journal/${rows[0]?.id ?? ''}/reversal`,
      201,
      { bookedOn: '2026-11-25' },
      owner,
    )
    expect(await proposed('Hand zwei')).toHaveLength(1)

    // Of the 123 € only 100 € were on their way: that is another line, not this one.
    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2026-11-24',
        text: 'Einzahlung mit Erlös',
        chart: 'skr03',
        lines: [
          { account: '1200', side: 'debit', amountCents: 12_300 },
          { account: '1360', side: 'credit', amountCents: 10_000 },
          { account: '1890', side: 'credit', amountCents: 2_300 },
        ],
      },
      owner,
    )

    const { rows: mixed } = await admin.query<{ id: string }>(
      "select id from journal_entries where tenant_id = $1 and text = 'Einzahlung mit Erlös'",
      [north.id],
    )
    const { id: putTo, proposals: beside } = await about('Hand eins')

    expect(beside.flatMap((each) => (each.kind === 'recorded' ? [each.recorded] : []))).toEqual([
      { kind: 'entry', ids: [mixed[0]?.id], label: 'Einzahlung mit Erlös' },
    ])
    await call('post', `/bank/transactions/${putTo}/links`, 422, {
      kind: 'entry',
      ids: [mixed[0]?.id],
      cashEntryId: last?.cashEntryId,
    })
    await call('post', `/bank/transactions/${putTo}/links`, 204, {
      kind: 'entry',
      ids: [mixed[0]?.id],
    })
    expect(await proposed('Hand zwei')).toHaveLength(1)

    const { rows: links } = await admin.query<{ id: string }>(
      'select id from bank_links where transaction_id = $1 and journal_entry_id = $2',
      [putTo, mixed[0]?.id],
    )

    await call('delete', `/bank/transactions/${putTo}/links/${links[0]?.id ?? ''}`, 204)

    // Booked in the journal before, and only put to its transaction: settled too.
    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2026-11-24',
        text: 'Einzahlung von Hand',
        chart: 'skr03',
        lines: [
          { account: '1200', side: 'debit', amountCents: 12_300 },
          { account: '1360', side: 'credit', amountCents: 12_300 },
        ],
      },
      owner,
    )

    const recorded = (await about('Hand eins')).proposals.find(
      (each) => each.kind === 'recorded' && each.recorded.label === 'Einzahlung von Hand',
    )

    if (recorded?.kind !== 'recorded') {
      throw new Error('The booking by hand is not proposed.')
    }

    expect(recorded.recorded.cashEntryId).toBe(last?.cashEntryId)
    await call('post', `/bank/transactions/${(await about('Hand eins')).id}/links`, 204, {
      ...recorded.recorded,
    })
    expect(await proposed('Hand zwei')).toEqual([])
  })

  it('leaves a line of the cash book alone that nobody named, whoever books in transit', async () => {
    await call(
      'post',
      '/cash-book',
      201,
      { kind: 'to_bank', on: '2026-11-24', amountCents: 6_600, text: 'Einzahlung' },
      owner,
    )
    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2026-11-24',
        text: 'Kartenzahlungen gesammelt',
        chart: 'skr03',
        lines: [
          { account: '1200', side: 'debit', amountCents: 6_600 },
          { account: '1360', side: 'credit', amountCents: 6_600 },
        ],
      },
      owner,
    )
    await send([
      { on: '2026-11-24', cents: 6_600, purpose: 'Kartenumsatz eins' },
      { on: '2026-11-24', cents: 6_600, purpose: 'Kartenumsatz zwei' },
      { on: '2026-11-24', cents: 6_600, purpose: 'Kartenumsatz drei' },
      { on: '2026-11-24', cents: 6_600, purpose: 'Bargeld vom Vortag' },
    ])

    const booking = async (text: string, more: Body) =>
      call('post', `/bank/transactions/${(await about(text)).id}/booking`, 204, {
        account: '1360',
        text: 'Kartenzahlungen',
        ...more,
      })
    const { rows } = await admin.query<{ id: string }>(
      "select id from journal_entries where tenant_id = $1 and text = 'Kartenzahlungen gesammelt'",
      [north.id],
    )

    await booking('Kartenumsatz eins', {})
    await booking('Kartenumsatz zwei', { cashEntryId: null })
    await call('post', `/bank/transactions/${(await about('Kartenumsatz drei')).id}/links`, 204, {
      kind: 'entry',
      ids: [rows[0]?.id],
    })
    const left = await about('Bargeld vom Vortag')

    expect(left.cashLines).toMatchObject([{ on: '2026-11-24', amountCents: 6_600 }])
    expect(left.proposals).toMatchObject([{ kind: 'account', cashEntryId: left.cashLines[0]?.id }])
  })

  it('offers a line of the cash book for what is left of a transaction as well', async () => {
    const bill = await approved('RG-40509', 5_000)
    const { id: line } = await call(
      'post',
      '/cash-book',
      201,
      { kind: 'from_bank', on: '2026-11-24', amountCents: 4_050, text: 'Wechselgeld' },
      owner,
    )

    await send([
      { on: '2026-11-24', cents: -10_000, purpose: 'Rechnung und Bargeld' },
      { on: '2026-11-24', cents: -4_050, purpose: 'Bargeld allein' },
    ])

    const lines = async (text: string) => (await about(text)).cashLines.map((each) => each.id)
    const { id } = await about('Rechnung und Bargeld')

    expect([await lines('Rechnung und Bargeld'), await lines('Bargeld allein')]).toEqual([
      [],
      [line],
    ])
    await call('post', `/bank/transactions/${id}/payables`, 204, {
      payments: [{ invoiceId: bill, amountCents: 5_950 }],
    })
    expect(await about('Rechnung und Bargeld')).toMatchObject({ proposals: [], openCents: -4_050 })
    expect(await lines('Rechnung und Bargeld')).toEqual([line])
    await call('post', `/bank/transactions/${id}/booking`, 204, {
      account: '1360',
      text: 'Wechselgeld',
      cashEntryId: line,
      openCents: -4_050,
    })
    expect([await lines('Rechnung und Bargeld'), await lines('Bargeld allein')]).toEqual([[], []])
  })

  it('says where the line of the cash book it settles was reversed since', async () => {
    const { id: line } = await call(
      'post',
      '/cash-book',
      201,
      { kind: 'to_bank', on: '2026-11-24', amountCents: 8_800, text: 'Einzahlung' },
      owner,
    )

    await send([{ on: '2026-11-24', cents: 8_800, purpose: 'SB-Einzahlung später storniert' }])

    const { id, proposals } = await about('später storniert')
    const label = async () => (await about('später storniert')).links.map((each) => each.label)

    await call('post', `/bank/transactions/${id}/booking`, 204, proposals[0] as never)
    expect(await label()).toEqual(['Einzahlung aus der Kasse'])
    await call('post', `/cash-book/${String(line)}/reversal`, 201, {}, owner)
    // The money is on the bank all the same, and what is missing stands in transit.
    expect(await label()).toEqual([
      expect.stringMatching(/^Einzahlung aus der Kasse, Kassenbuch Nr\. \d+ ist storniert$/),
    ])
  })

  it('settles the line of money taken from the bank, too, where it is booked by hand', async () => {
    await call(
      'post',
      '/cash-book',
      201,
      { kind: 'from_bank', on: '2026-11-24', amountCents: 8_800, text: 'Wechselgeld' },
      owner,
    )
    await send([
      { on: '2026-11-24', cents: -8_800, purpose: 'Geldautomat eins' },
      { on: '2026-11-25', cents: -8_800, purpose: 'Geldautomat zwei' },
    ])

    const proposed = async (text: string) =>
      (await about(text)).proposals.filter((each) => each.kind === 'account')

    const [line] = await proposed('Geldautomat zwei')

    expect(line).toMatchObject({ cashEntryId: expect.any(String) as unknown })
    await call('post', `/bank/transactions/${(await about('Geldautomat eins')).id}/booking`, 204, {
      account: '1360',
      text: 'Bargeld',
      cashEntryId: line?.cashEntryId,
    })
    expect(await proposed('Geldautomat zwei')).toEqual([])
  })

  it('gives one line to one of two bookings by hand put to their transactions at once', async () => {
    await call(
      'post',
      '/cash-book',
      201,
      { kind: 'to_bank', on: '2026-11-24', amountCents: 7_700, text: 'Einzahlung' },
      owner,
    )

    for (const text of ['Einzahlung links', 'Einzahlung rechts']) {
      await call(
        'post',
        '/journal/manual',
        201,
        {
          bookedOn: '2026-11-24',
          text,
          chart: 'skr03',
          lines: [
            { account: '1200', side: 'debit', amountCents: 7_700 },
            { account: '1360', side: 'credit', amountCents: 7_700 },
          ],
        },
        owner,
      )
    }

    await send([
      { on: '2026-11-24', cents: 7_700, purpose: 'Bargeld links' },
      { on: '2026-11-24', cents: 7_700, purpose: 'Bargeld rechts' },
    ])

    const { rows: entries } = await admin.query<{ id: string }>(
      "select id from journal_entries where tenant_id = $1 and text in ('Einzahlung links', 'Einzahlung rechts')",
      [north.id],
    )
    const rows = [await about('Bargeld links'), await about('Bargeld rechts')]
    const [line] = rows[0]?.proposals.filter((each) => each.kind === 'account') ?? []
    const put = (index: number, cashEntryId: string | null = line?.cashEntryId ?? null) =>
      request(app.getHttpServer())
        .post(`/bank/transactions/${rows[index]?.id ?? ''}/links`)
        .set('x-test-identity', bookkeeping)
        .send({ kind: 'entry', ids: [entries[index]?.id], cashEntryId })
    const waiting = async () => {
      const { rows: found } = await admin.query<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
      )

      return found[0]?.n ?? 0
    }
    // Both have looked for the line and wait to write, as they do behind anybody who writes.
    const holder = await admin.connect()
    let both: ReturnType<typeof Promise.all<ReturnType<typeof put>[]>>

    try {
      await holder.query('begin')
      await holder.query('select * from lock_audit_chain($1)', [north.id])
      both = Promise.all([put(0), put(1)])
      await expect.poll(waiting, { timeout: 5_000 }).toBeGreaterThanOrEqual(2)
    } finally {
      await holder.query('rollback')
      holder.release()
    }

    const answers = await both
    const lost = answers.findIndex((each) => each.status === 422)

    expect(answers.map((each) => each.status).toSorted()).toEqual([204, 422])
    expect((answers[lost]?.body as Body).message).toContain('anderen Umsatz zugeordnet')
    // Without the line it is put to its booking, and the line stays with the first.
    expect((await put(lost)).status).toBe(422)
    expect((await put(lost, null)).status).toBe(204)

    const { rows: settled } = await admin.query(
      `select l.id from bank_links l join cash_entries c on c.id = l.cash_entry_id
        where c.tenant_id = $1 and abs(c.amount_cents) = 7700`,
      [north.id],
    )

    expect(settled).toHaveLength(1)
  })

  it('is not booked by a list from before a part of its invoice was paid elsewhere', async () => {
    const invoice = await issued(lang, 50_000)
    const bill = await approved('RG-6611', 10_000)

    await send([
      { on: '2026-11-20', cents: 20_000, name: 'Lang', purpose: `Rate ${invoice.number}` },
      { on: '2026-11-20', cents: -5_000, name: 'Müller', purpose: 'Rate RG-6611' },
    ])

    const [came, went] = [await about(`Rate ${invoice.number}`), await about('Rate RG-6611')]

    expect([came.proposals, went.proposals]).toMatchObject([
      [{ shares: [{ openCents: 59_500, amountCents: 20_000 }] }],
      [{ payments: [{ openCents: 11_900, amountCents: 5_000 }] }],
    ])
    // The same two payments, by the way of the invoices: both would still fit once more.
    await call(
      'post',
      '/payments',
      201,
      {
        customerId: lang,
        amountCents: 20_000,
        receivedOn: '2026-11-20',
        shares: [{ documentId: invoice.id, amountCents: 20_000 }],
      },
      owner,
    )
    await call(
      'post',
      `/incoming-invoices/${bill}/payments`,
      201,
      { version: 2, paidOn: '2026-11-20', amountCents: 5_000, discountCents: 0 },
      owner,
    )

    const before = await balance('1200')

    for (const [path, row, number] of [
      ['receivables', came, invoice.number],
      ['payables', went, 'RG-6611'],
    ] as const) {
      const { message } = await call(
        'post',
        `/bank/transactions/${row.id}/${path}`,
        422,
        row.proposals[0] as never,
      )

      expect(message).toContain(
        `Auf der Rechnung ${number} ist inzwischen ein anderer Betrag offen`,
      )
    }

    expect(await balance('1200')).toBe(before)
    // Read anew, the list puts them to what was recorded, and books nothing twice.
    expect([
      (await about(`Rate ${invoice.number}`)).proposals[0],
      (await about('Rate RG-6611')).proposals[0],
    ]).toMatchObject([{ kind: 'recorded' }, { kind: 'recorded' }])
  })

  it('is not booked by a list that shows another amount as open', async () => {
    const id = await approved('RG-5511', 5_000)

    await send([{ on: '2026-11-20', cents: -10_000, name: 'Müller', purpose: 'Rate und Gebühr' }])

    // Of the whole amount, and so nothing for what is left of it later.
    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2026-11-20',
        text: 'Ganz woanders gebucht',
        chart: 'skr03',
        lines: [
          { account: '4970', side: 'debit', amountCents: 10_000 },
          { account: '1200', side: 'credit', amountCents: 10_000 },
        ],
      },
      owner,
    )

    const { id: transaction, openCents, proposals } = await about('Rate und Gebühr')

    expect(proposals).toMatchObject([{ recorded: { label: 'Ganz woanders gebucht' } }])

    const book = (path: string, status: number, body: object) =>
      call('post', `/bank/transactions/${transaction}/${path}`, status, body as never)

    await book('payables', 204, {
      openCents,
      payments: [{ invoiceId: id, amountCents: 5_950, discountCents: 0 }],
    })
    expect(await about('Rate und Gebühr')).toMatchObject({ openCents: -4_050, proposals: [] })

    for (const path of ['receivables', 'payables', 'booking']) {
      const { message } = await book(path, 422, { openCents, account: '4970', text: 'Gebühr' })

      expect(message).toContain('passt nicht mehr zu diesem Umsatz')
    }

    // Booked already as much as is still open: only the amount shown is in the way.
    await call(
      'post',
      '/journal/manual',
      201,
      {
        bookedOn: '2026-11-20',
        text: 'Gebühr, vorher gebucht',
        chart: 'skr03',
        lines: [
          { account: '4970', side: 'debit', amountCents: 4_050 },
          { account: '1200', side: 'credit', amountCents: 4_050 },
        ],
      },
      owner,
    )

    const { rows } = await admin.query<{ id: string }>(
      "select id from journal_entries where tenant_id = $1 and text = 'Gebühr, vorher gebucht'",
      [north.id],
    )
    // Two bookings by hand are not put to it together: each settles its own line of the cash book.
    const parts: unknown[] = []

    for (const [text, amountCents] of [
      ['Gebühr, erster Teil', 3_000],
      ['Gebühr, zweiter Teil', 1_050],
    ] as const) {
      await call(
        'post',
        '/journal/manual',
        201,
        {
          bookedOn: '2026-11-21',
          text,
          chart: 'skr03',
          lines: [
            { account: '4970', side: 'debit', amountCents },
            { account: '1200', side: 'credit', amountCents },
          ],
        },
        owner,
      )

      const { rows: written } = await admin.query<{ id: string }>(
        'select id from journal_entries where tenant_id = $1 and text = $2',
        [north.id, text],
      )

      parts.push(written[0]?.id)
    }

    await book('links', 422, { openCents: -4_050, kind: 'entry', ids: parts })

    const recorded = { kind: 'entry', ids: [rows[0]?.id] }
    const { message } = await book('links', 422, { openCents, ...recorded })

    expect(message).toContain('passt nicht mehr zu diesem Umsatz')
    await book('links', 204, { openCents: -4_050, ...recorded })
    expect((await about('Rate und Gebühr')).openCents).toBe(0)
  })

  it('may book nothing at all, such as a transfer to another account of the business', async () => {
    const row = await about('Porto')

    await call('put', `/bank/transactions/${row.id}/ignored`, 204)
    expect(await about('Porto')).toMatchObject({ ignored: true, openCents: 0 })
    expect((await bank('open')).transactions.map((each) => each.purpose)).not.toContain('Porto')
    await call('post', `/bank/transactions/${row.id}/booking`, 422, {
      account: '4970',
      text: 'Porto',
    })
    await call('delete', `/bank/transactions/${row.id}/ignored`, 204)
    expect(await about('Porto')).toMatchObject({ ignored: false, openCents: -890 })
  })
})

describe('who may', () => {
  it('see and book the bank: the owner and the bookkeeping, not the office', async () => {
    const { id } = await about('Porto')

    await call('get', '/bank', 200, {}, owner)
    await call('get', '/bank', 403, {}, office)
    await send([fee], office, 403)
    // Whoever only reads the books sees the bank, and books nothing.
    await call('get', '/bank', 200, {}, reader)
    await send([fee], reader, 403)

    for (const [method, path] of [
      ['post', `transactions/${id}/receivables`],
      ['post', `transactions/${id}/payables`],
      ['post', `transactions/${id}/booking`],
      ['post', `transactions/${id}/links`],
      ['put', `transactions/${id}/ignored`],
      ['delete', `transactions/${id}/ignored`],
      ['delete', `transactions/${id}/links/${id}`],
      ['delete', `rules/${id}`],
      ['patch', `accounts/${id}`],
    ] as const) {
      await call(method, `/bank/${path}`, 403, {}, office)
      await call(method, `/bank/${path}`, 403, {}, reader)
    }
  })

  it('pay an invoice here takes the right to record payments, and to see it the one to read it', async () => {
    const having = (...rights: readonly string[]) =>
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['reader'],
        rights: ['journal.read', 'journal.write', ...rights],
      })
    const [all, onlyBooks, noCustomers, noSuppliers, noPaying] = [
      having('payment.write', 'payment.read', 'incoming_invoice.read'),
      having(),
      having('payment.write', 'incoming_invoice.read'),
      having('payment.write', 'payment.read'),
      having('payment.read', 'incoming_invoice.read'),
    ]
    const invoice = await issued(berg, 7_300)
    const id = await approved('RG-7731', 5_100)

    await send([
      { on: '2026-11-20', cents: 8_687, name: 'Thomas Berg', purpose: `Recht ${invoice.number}` },
      { on: '2026-11-20', cents: -6_069, name: 'Müller', purpose: 'Recht RG-7731' },
    ])

    const seen = async (text: string, who: string) => {
      const row = (await bank('all', who)).transactions.find((each) => each.purpose.includes(text))

      expect(row).toBeDefined()

      return row as Row
    }
    const kinds = async (who: string) => [
      (await seen(invoice.number, who)).proposals.map((each) => each.kind),
      (await seen('RG-7731', who)).proposals.map((each) => each.kind),
    ]

    expect(await kinds(all)).toEqual([['receivables'], ['payables']])
    expect(await kinds(noCustomers)).toEqual([[], ['payables']])
    expect(await kinds(noSuppliers)).toEqual([['receivables'], []])
    expect(await kinds(noPaying)).toEqual([[], []])
    expect(await kinds(onlyBooks)).toEqual([[], []])

    // A rule beside an invoice they do not see is no certain place for its money.
    const other = await about('Recht RG-7731')

    await admin.query(
      `insert into bank_rules (tenant_id, contains, direction, account, text)
         values ('${north.id}', 'Recht RG', 'out', '4970', 'Gebühr')`,
    )
    expect((await seen('RG-7731', all)).proposals).toMatchObject([
      { kind: 'payables', exact: true },
      { kind: 'account', reason: 'Regel „Recht RG“', exact: true },
    ])
    expect((await seen('RG-7731', onlyBooks)).proposals).toMatchObject([
      { kind: 'account', reason: 'Regel „Recht RG“, bitte prüfen', exact: false },
    ])

    const [receivable] = (await about(invoice.number)).proposals
    const { id: transaction } = await about(invoice.number)
    const payable = { payments: [{ invoiceId: id, amountCents: 6_069 }] }

    for (const who of [onlyBooks, noPaying]) {
      expect(
        await call(
          'post',
          `/bank/transactions/${transaction}/receivables`,
          403,
          receivable as never,
          who,
        ),
      ).toMatchObject({ message: missingPermission('payment.write') })
      await call('post', `/bank/transactions/${other.id}/payables`, 403, payable, who)
    }

    await call(
      'post',
      `/bank/transactions/${transaction}/receivables`,
      204,
      receivable as never,
      all,
    )
    await call('post', `/bank/transactions/${other.id}/payables`, 204, payable, all)

    // Nor does what is booked name whom an invoice is of that they may not read.
    const labels = async (who: string) => [
      (await seen(invoice.number, who)).links.map((each) => each.label),
      (await seen('RG-7731', who)).links.map((each) => each.label),
    ]

    expect(await labels(all)).toEqual([['Familie Berg'], ['RG-7731, Großhandel Müller GmbH']])
    expect(await labels(noCustomers)).toEqual([
      ['einem Kunden'],
      ['RG-7731, Großhandel Müller GmbH'],
    ])
    expect(await labels(noSuppliers)).toEqual([['Familie Berg'], ['eines Lieferanten']])
  })

  it('sees nothing of another business, and books nothing there', async () => {
    const { id } = await about('Porto')

    expect(await bank('all', elsewhere)).toMatchObject({ accounts: [], transactions: [], total: 0 })
    await call(
      'post',
      `/bank/transactions/${id}/booking`,
      422,
      { account: '4970', text: 'Fremd' },
      elsewhere,
    )
    await call('put', `/bank/transactions/${id}/ignored`, 422, {}, elsewhere)
    // The same file is read in there as well, as a statement of its own.
    expect(await send([fee], elsewhere)).toEqual({ added: 1, known: 0 })
  })
})

/** The number of a reminder in the text of the bank (#1466), in a business of its own. */
describe('money that came in for a reminder', () => {
  it('goes to its invoices and to what it asks for on top, and is known where it is booked', async () => {
    const day = (on: string) => vi.setSystemTime(new Date(`${on}T10:00:00Z`))
    const owed = async (customerId: string, netCents: number) => {
      const { id } = await call(
        'post',
        '/documents',
        201,
        {
          customerId,
          kind: 'final_invoice',
          documentDate: '2026-11-25',
          serviceFrom: '2026-11-01',
          serviceUntil: '2026-11-20',
          paymentTermDays: 14,
        },
        elsewhere,
      )

      await call(
        'post',
        `/documents/${String(id)}/lines`,
        201,
        {
          designation: 'Zählerschrank setzen',
          quantityMilli: 1000,
          unit: 'flat_rate',
          unitPriceCents: netCents,
        },
        elsewhere,
      )
      await call('post', `/documents/${String(id)}/issue`, 201, {}, elsewhere)

      return String(id)
    }
    const reminded = async (invoiceIds: readonly string[]) => {
      const { id } = await call('post', '/dunning/notices', 201, { invoiceIds }, elsewhere)
      const { number } = await call('post', `/documents/${String(id)}/issue`, 201, {}, elsewhere)

      return { id: String(id), number: String(number) }
    }
    /** The payment of an invoice, as somebody enters it by hand. */
    const entered = async (invoiceId: string, amountCents: number) => {
      await call(
        'post',
        `/documents/${invoiceId}/payments`,
        201,
        { amountCents, receivedOn: '2027-02-20' },
        elsewhere,
      )

      const { rows } = await admin.query<{ id: string }>(
        'select payment_id as id from payment_allocations where document_id = $1',
        [invoiceId],
      )

      return rows.map(({ id }) => id)
    }
    const theirs = async (text: string) =>
      (await bank('all', elsewhere)).transactions.find((each) => each.purpose.includes(text))

    try {
      const { id: bakery } = await call(
        'post',
        '/customers',
        201,
        { kind: 'business', name: 'Bäckerei Hoffmann e.K.', isBusiness: true, ...invoiceable },
        elsewhere,
      )
      const invoiceIds = [await owed(String(bakery), 100_000), await owed(String(bakery), 20_000)]
      const later = await owed(String(bakery), 30_000)
      const alike = [await owed(String(bakery), 40_000), await owed(String(bakery), 40_000)]
      const three = [
        await owed(String(bakery), 50_000),
        await owed(String(bakery), 60_000),
        await owed(String(bakery), 60_000),
      ]

      // The first one begins the default and asks for nothing on top; the second one does.
      day('2027-01-05')
      await reminded(invoiceIds)
      day('2027-01-20')

      const { id: notice, number } = await reminded(invoiceIds)
      const { rows } = await admin.query<{ cents: number; claim: number }>(
        `select (content #>> '{transfer,amountCents}')::int as cents,
                (content #>> '{billed,grossCents}')::int as claim
           from document_snapshots where document_id = $1`,
        [notice],
      )
      const { cents, claim } = rows[0] ?? { cents: 0, claim: 0 }

      expect(claim).toBeGreaterThan(0)
      expect(cents).toBe(142_800 + claim)

      day('2027-01-25')
      await send([{ on: '2027-01-22', cents, purpose: `Mahnung ${number}` }], elsewhere)

      const row = await theirs(number)
      const [proposal] = row?.proposals ?? []

      expect(proposal).toMatchObject({
        kind: 'receivables',
        customerId: bakery,
        exact: true,
        reason: `Mahnung ${number} im Verwendungszweck, der Betrag stimmt`,
      })
      expect(
        proposal?.kind === 'receivables' &&
          new Set(proposal.shares.map((share) => share.documentId)),
      ).toEqual(new Set([...invoiceIds, notice]))
      await call(
        'post',
        `/bank/transactions/${row?.id ?? ''}/receivables`,
        204,
        proposal as never,
        elsewhere,
      )
      expect(await theirs(number)).toMatchObject({ openCents: 0, proposals: [] })

      // Nothing of it is open any more, only the invoices nobody reminded them of.
      const items = await call('get', '/payments/open-items', 200, {}, elsewhere)
      const open = items['invoices'] as { documentId: string; openCents: number }[]

      expect(new Map(open.map((item) => [item.documentId, item.openCents]))).toEqual(
        new Map([
          [later, 35_700],
          ...alike.map((id) => [id, 47_600] as const),
          ...three.map((id, at) => [id, at === 0 ? 59_500 : 71_400] as const),
        ]),
      )

      // Another one, whose payment somebody entered by hand before the bank told of it: by
      // the number of the reminder it is that payment, although that one is for the invoice.
      day('2027-02-20')

      const { number: second } = await reminded([later])
      const ofLater = await entered(later, 35_700)

      await send([{ on: '2027-02-20', cents: 35_700, purpose: second }], elsewhere)
      expect((await theirs(second))?.proposals[0]).toMatchObject({
        kind: 'recorded',
        exact: true,
        recorded: { ids: ofLater },
      })

      // Of two alike on one reminder the one is paid, and the money may be for the other.
      const { number: third } = await reminded(alike)
      const ofFirst = await entered(alike[0] ?? '', 47_600)

      expect([ofLater.length, ofFirst.length]).toEqual([1, 1])
      await send([{ on: '2027-02-20', cents: 47_600, purpose: third }], elsewhere)
      expect((await theirs(third))?.proposals).toMatchObject([
        { kind: 'recorded', exact: false, recorded: { ids: ofFirst } },
        { kind: 'receivables', exact: true, shares: [{ documentId: alike[1] }] },
      ])

      // With its transaction that payment is settled, and the bank may still name its invoice.
      const settled = await theirs(third)
      const { rows: paid } = await admin.query<{ number: string }>(
        'select number from documents where id = $1',
        [alike[0]],
      )
      const ofPaid = `${paid[0]?.number ?? ''} ${third}`

      await call(
        'post',
        `/bank/transactions/${settled?.id ?? ''}/links`,
        204,
        { kind: 'payment', ids: ofFirst },
        elsewhere,
      )
      await send([{ on: '2027-02-21', cents: 47_600, purpose: ofPaid }], elsewhere)
      expect((await theirs(ofPaid))?.proposals).toMatchObject([
        { kind: 'receivables', exact: false, shares: [{ documentId: alike[1] }] },
      ])

      // One payment for two invoices, and a third one is open that is as much as the second.
      day('2027-03-20')

      const { number: fourth } = await reminded(three)

      await call(
        'post',
        '/payments',
        201,
        {
          customerId: bakery,
          amountCents: 130_900,
          receivedOn: '2027-03-20',
          shares: [
            { documentId: three[0], amountCents: 59_500 },
            { documentId: three[1], amountCents: 71_400 },
          ],
        },
        elsewhere,
      )
      const { rows: ofBoth } = await admin.query<{ id: string }>(
        'select distinct payment_id as id from payment_allocations where document_id = any($1)',
        [three],
      )

      expect(ofBoth).toHaveLength(1)
      await send([{ on: '2027-03-20', cents: 130_900, purpose: fourth }], elsewhere)
      expect((await theirs(fourth))?.proposals[0]).toMatchObject({
        kind: 'recorded',
        exact: false,
        recorded: { ids: ofBoth.map(({ id }) => id) },
      })
    } finally {
      day('2026-11-25')
    }
  })
})
