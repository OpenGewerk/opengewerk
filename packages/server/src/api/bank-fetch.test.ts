import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  type BankProposal,
  berlinClock,
  berlinDay,
  largestFileBytes,
  type TenantId,
} from '@opengewerk/domain'
import {
  Database,
  type FileScanner,
  FileStore,
  newId,
  SecretKey,
} from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type FetchFailure, keepBankPin } from '../bank/fetching/access.js'
import { BankFetches, type BankFetching, type FetchingView } from '../bank/fetching/fetch.js'
import { type CamtEntry, camtStatement } from '../bank/test-camt.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { readSecret } from '../secrets/store.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'
import {
  plainPlay,
  type Play,
  type PracticeBank,
  practiceIban,
  practiceLogin,
  startPracticeBank,
} from '../preview/practice-bank/practice-bank.js'
import { practiceBankCode } from '../preview/practice-bank/messages.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * Transactions fetched from a bank (#1461), through HTTP and against the
 * practice bank: a click starts it, what comes in is what a statement read in
 * by hand would have brought, and a PIN the bank refused is not tried twice.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }
const owner = as(north.id, 'owner')
const office = as(north.id, 'office')
const key = SecretKey.from('a key for the tests of the fetch')
const pin = 'geheim-0815'
const atNoon = new Date('2026-12-29T13:32:00Z')

let admin: Pool
let database: Database
let app: INestApplication
let bank: PracticeBank
let fetches: BankFetches
let storageRoot: string
let invoice = { number: '', cents: 0 }

const usual = { messageMs: 5_000, bankMs: 20_000, scanMs: 60_000 }
/** The one the module holds, so that a test can shorten what it is about. */
const limits = { ...usual }
const fetching: BankFetching = {
  productId: 'UEBUNG',
  addressProblem: (address) => (address === bank.address ? null : 'Diese Adresse nicht.'),
  limits,
}

/** What the virus scanner does before it answers; it finds something in all that speaks of it. */
let whileScanning: () => Promise<void> = () => Promise.resolve()
const scanner: FileScanner = {
  switchedOn: true,
  available: () => Promise.resolve(true),
  scan: async (bytes) => {
    await whileScanning()

    return Buffer.from(bytes).includes('EICAR')
      ? { state: 'infected', signature: 'Eicar-Test' }
      : { state: 'clean' }
  },
}

type Body = Record<string, unknown>

async function call(method: 'get' | 'post' | 'put', path: string, status: number, body: Body = {}) {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', office)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

const click = async (who = owner) =>
  (await request(app.getHttpServer()).post('/bank/fetch').set('x-test-identity', who)).status

/** Clicks and waits until it is through. */
async function fetched(change: Partial<Play> = {}, status = 202): Promise<FetchingView> {
  bank.play(change)
  expect(await click()).toBe(status)
  await fetches.settled()

  return state()
}

interface Page {
  readonly transactions: readonly {
    bookedOn: string
    amountCents: number
    purpose: string
    proposals: readonly BankProposal[]
  }[]
  readonly total: number
  readonly openTotal: number
  readonly fetching?: FetchingView
}

async function page(who = owner): Promise<Page> {
  const answer = await request(app.getHttpServer())
    .get('/bank?show=all&page=0')
    .set('x-test-identity', who)
    .expect(200)

  return answer.body as Page
}

async function state(): Promise<FetchingView> {
  const { fetching: view } = await page()

  if (view === undefined) {
    throw new Error('The page says nothing of fetching.')
  }

  return view
}

const transactions = async () => {
  const { rows } = await admin.query<{ on: string; cents: number; purpose: string }>(
    `select booked_on::text as on, amount_cents as cents, purpose from bank_transactions
      where tenant_id = $1 order by booked_on, amount_cents`,
    [north.id],
  )

  return rows
}

const statements = async () => {
  const { rows } = await admin.query<{ name: string; sha256: string }>(
    `select file_name as name, file_sha256 as sha256 from bank_statements
      where tenant_id = $1 order by file_name`,
    [north.id],
  )

  return rows
}

/** Reads a statement in by hand, as the page does. */
async function readIn(entries: readonly CamtEntry[]): Promise<Body> {
  const answer = await request(app.getHttpServer())
    .post('/bank/statements')
    .set('x-test-identity', owner)
    .set('content-type', 'application/octet-stream')
    .set('x-file-name', 'auszug.xml')
    .send(Buffer.from(camtStatement(practiceIban, entries)))
    .expect(201)

  return answer.body as Body
}

const change = (set: string, ...values: readonly unknown[]) =>
  admin.query(`update bank_accesses set ${set} where tenant_id = '${north.id}'`, [...values])

const keepPin = (value: string) =>
  database.forTenant({ tenantId: north.id, userId: 'test', reason: 'test' }, (tx) =>
    keepBankPin(tx, key, north.id, value),
  )

const paid = (more: Partial<CamtEntry> = {}): CamtEntry => ({
  on: '2026-12-20',
  cents: 10_000,
  name: 'Käthe Müller',
  iban: 'DE89370400440532013000',
  purpose: 'Danke für die schöne Arbeit',
  ...more,
})
const five = (): readonly CamtEntry[] => [
  paid({ cents: invoice.cents, name: 'Familie Berg', purpose: `Rechnung ${invoice.number}` }),
  { on: '2026-12-21', cents: -1_290, purpose: 'Entgelt für Kontoführung' },
  paid({ on: '2026-12-22' }),
  paid({ on: '2026-12-23', cents: -4_500, name: 'Großhandel' }),
  paid({ on: '2026-12-24', cents: 777 }),
]

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'bank-fetch-'))
  database = Database.connect(applicationDatabaseUrl())
  bank = await startPracticeBank({ pin })

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        scanner,
        secrets: key,
        bankFetching: fetching,
      }),
    ],
  }).compile()

  app = built.createNestApplication({ rawBody: true })
  await app.listen(0, '127.0.0.1')
  fetches = app.get(BankFetches)

  for (const each of [north, south]) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [each.id, each.name])
    await readyToInvoice(admin, each.id)
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [
      each.id,
    ])
  }

  const { id: customerId } = await call('post', '/customers', 201, {
    kind: 'private',
    name: 'Familie Berg',
    ...invoiceable,
  })
  const { id } = await call('post', '/documents', 201, {
    customerId,
    kind: 'final_invoice',
    documentDate: '2026-12-03',
    serviceFrom: '2026-11-01',
    serviceUntil: '2026-11-30',
  })

  await call('post', `/documents/${String(id)}/lines`, 201, {
    designation: 'Zählerschrank setzen',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: 100_000,
  })

  const issued = await call('post', `/documents/${String(id)}/issue`, 201)

  invoice = { number: String(issued['number']), cents: 119_000 }
  await admin.query(
    `insert into bank_rules (tenant_id, contains, direction, account, text)
       values ($1, 'Kontoführung', 'out', '4970', 'Kontoführung')`,
    [north.id],
  )
})

afterAll(async () => {
  await app.close()
  await bank.stop()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

beforeEach(async () => {
  await fetches.settled()
  Object.assign(limits, usual)
  whileScanning = () => Promise.resolve()
  fetches.now = () => atNoon
  bank.play({ ...plainPlay, documents: [five()] })

  // A statement and its transactions go by the rules for erasing and no other way (#1331).
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from bank_links; delete from bank_transactions; delete from bank_statements;
     delete from bank_accounts; delete from bank_accesses; delete from secrets;
     commit;`,
  )

  await admin.query(
    `insert into bank_accesses (tenant_id, bank_name, iban, url, bank_code, login, start_day)
       values ($1, 'Übungsbank', $2, $3, $4, $5, '2026-12-15')`,
    [north.id, practiceIban, bank.address, practiceBankCode, practiceLogin],
  )
  await keepPin(pin)
})

describe('a click', () => {
  it('brings the transactions, with a proposal where one fits', async () => {
    const before = bank.logins

    expect((await page()).fetching).toEqual({
      running: false,
      locked: false,
      last: null,
      failure: null,
      lastTry: false,
      balanceDiffers: false,
      missing: null,
    })
    expect(await fetched()).toEqual({
      running: false,
      locked: false,
      last: { at: atNoon.toISOString(), added: 5 },
      failure: null,
      lastTry: false,
      balanceDiffers: false,
      missing: null,
    })

    const { transactions: rows, total } = await page()

    expect(total).toBe(5)
    expect(rows.find(({ amountCents }) => amountCents === invoice.cents)?.proposals).toMatchObject([
      { kind: 'receivables', customerName: 'Familie Berg', exact: true },
    ])
    expect(rows.find(({ amountCents }) => amountCents === -1_290)?.proposals).toMatchObject([
      { kind: 'account', account: '4970' },
    ])
    expect(rows.find(({ amountCents }) => amountCents === 777)?.proposals).toEqual([])
    expect(bank.logins - before).toBe(2)
    expect((await statements()).map(({ name }) => name)).toEqual(['Abruf 2026-12-29 1432 (1).xml'])
  })

  it('is answered before the bank is, and the page says that it runs', async () => {
    const { reached, release } = bank.hold('first')

    expect(await click()).toBe(202)
    await reached
    expect(await state()).toMatchObject({ running: true, last: null })
    release()
    await fetches.settled()
    expect(await state()).toMatchObject({ running: false, last: { added: 5 } })
  })

  it('says of one, of none and of a day without transactions what they are', async () => {
    expect((await fetched({ documents: [[paid()]] })).last?.added).toBe(1)
    expect((await fetched({ documents: [] })).last?.added).toBe(0)
    expect(await transactions()).toHaveLength(1)
  })

  it('stands on the page of another business as if there were none', async () => {
    expect(await page(as(south.id, 'owner'))).not.toHaveProperty('fetching')
    expect(await click(as(south.id, 'owner'))).toBe(404)
  })

  it('is no route to a bank where the business has no access to one', async () => {
    const before = bank.logins

    await admin.query('delete from bank_accesses')

    expect(await page()).not.toHaveProperty('fetching')
    expect(await click()).toBe(404)
    expect(bank.logins).toBe(before)
  })

  it('leaves out what is announced and not booked', async () => {
    const noted = paid({ on: '2026-12-28', cents: 31_337, status: 'PDNG' })

    expect((await fetched({ documents: [[paid(), noted]], noted: [noted] })).last?.added).toBe(1)
    expect((await transactions()).map(({ cents }) => cents)).toEqual([10_000])
  })
})

describe('what a bank sent', () => {
  it('is stored byte for byte, with its umlauts and whatever its declaration looks like', async () => {
    for (const quote of ['"', "'"] as const) {
      await fetched({ documents: [[paid()], [paid({ purpose: 'Größe 5 für Jürgen' })]], quote })

      const sent = bank.sent.map((bytes) => createHash('sha256').update(bytes).digest('hex'))
      const kept = await statements()

      expect(sent).toHaveLength(2)
      expect(kept.map(({ sha256 }) => sha256)).toEqual(expect.arrayContaining(sent))

      for (const [index, sha256] of sent.entries()) {
        expect(Buffer.from(await new FileStore(storageRoot).get(sha256))).toEqual(
          Buffer.from(bank.sent[index] ?? []),
        )
      }
    }
  })

  it('comes in three parts, all of them there and none twice', async () => {
    const documents = five()
      .slice(0, 3)
      .map((entry) => [entry])

    expect((await fetched({ documents, parts: 3 })).last?.added).toBe(3)
    expect(await transactions()).toHaveLength(3)
    expect(await statements()).toHaveLength(3)
  })

  it('brings nothing at all where one of its documents cannot be read', async () => {
    expect(await fetched({ nonsense: '<html>Wartung</html>' })).toMatchObject({
      failure: 'unreadable',
      last: null,
    })
    expect(await transactions()).toEqual([])
    expect(await statements()).toEqual([])
  })

  it('brings nothing where it is about another account', async () => {
    expect(await fetched({ documentIban: 'DE89370400440532013000' })).toMatchObject({
      failure: 'unreadable',
    })
    expect(await statements()).toEqual([])
  })

  it('brings nothing where the virus scanner finds something', async () => {
    const documents = [[paid()], [paid({ purpose: 'EICAR' })]]

    expect(await fetched({ documents })).toMatchObject({ failure: 'failed' })
    expect(await transactions()).toEqual([])
    expect(await statements()).toEqual([])
  })

  it('stores no file where a later one of the same fetch is not to be had', async () => {
    const files = () =>
      readdirSync(storageRoot, { recursive: true, withFileTypes: true }).filter((each) =>
        each.isFile(),
      ).length
    const before = files()

    for (const second of [paid({ purpose: 'EICAR' }), paid({ purpose: 'Und noch eine Probe' })]) {
      const documents = [[paid({ cents: 8_151, purpose: 'Eine neue Datei' })], [second]]
      const good = second.purpose !== 'EICAR'

      expect(await fetched({ documents })).toMatchObject({ failure: good ? null : 'failed' })
      expect(files() - before).toBe(good ? 2 : 0)
    }
  })

  it('brings nothing where it is larger than a file may be', async () => {
    const nonsense = ' '.repeat(largestFileBytes)

    expect(await fetched({ nonsense })).toMatchObject({ failure: 'failed' })
    expect(await statements()).toEqual([])
  })
})

describe('what was fetched, by the rules for erasing (#1331)', () => {
  const made = async () =>
    (
      await admin.query<{ id: string; made: string; sha256: string }>(
        `select id, made_on::text as made, file_sha256 as sha256 from bank_statements
          order by (select min(booked_on) from bank_transactions where statement_id = bank_statements.id)`,
      )
    ).rows

  it('counts from the day the bank made the document', async () => {
    await fetched()

    const written = /<CreDtTm>([^<]+)</.exec(Buffer.from(bank.sent[0] ?? []).toString('utf8'))?.[1]

    expect(written).toBeDefined()
    expect((await made()).map((each) => each.made)).toEqual([berlinDay(written ?? '')])
  })

  it('goes with the fetch that brought it, and leaves what another one brought', async () => {
    const today = berlinClock(new Date()).day

    await fetched()
    await fetched({ documents: [[...five(), paid({ on: '2026-12-27', cents: 4_242 })]] })

    const [first, second] = await made()

    expect(await transactions()).toHaveLength(6)
    await admin.query(
      `begin; set local session_replication_role = replica;
       update bank_statements set made_on = '2017-12-30' where id = '${first?.id ?? ''}'; commit;`,
    )
    await admin.query(
      "insert into tenant_roles (tenant_id, key, label, rights, leads) values ($1, 'owner', 'Inhaber', '{}', true)",
      [north.id],
    )
    await admin.query(
      "insert into auth_users (id, name, email) values ('lena', 'Lena', 'l@example.de')",
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'lena', '{owner}')",
      [north.id],
    )
    await runDeadlinesOf({ database }, north.id, inTheMorningOf(today))

    const erased = await request(app.getHttpServer())
      .post('/privacy/erasures')
      .set(
        'x-test-identity',
        JSON.stringify({ userId: 'lena', tenantId: north.id, roles: ['owner'] }),
      )
      .send({ kind: 'bank_statement', ids: [first?.id] })

    expect([erased.status, erased.body]).toEqual([201, expect.anything()])
    expect(await transactions()).toEqual([
      { on: '2026-12-27', cents: 4_242, purpose: paid().purpose },
    ])
    expect((await made()).map((each) => each.id)).toEqual([second?.id])
    expect(
      (
        await admin.query<{ sha256: string }>(
          'select sha256 from files where sha256 = any($1::text[])',
          [[first?.sha256, second?.sha256]],
        )
      ).rows,
    ).toEqual([{ sha256: second?.sha256 }])
  })
})

describe('a transaction that comes again', () => {
  it('is known by its number, although the document is another file', async () => {
    await fetched()

    const [first] = await statements()

    expect((await fetched()).last?.added).toBe(0)

    const files = await statements()

    expect(files).toHaveLength(2)
    expect(files[0]?.sha256).not.toBe(files[1]?.sha256)
    expect(files.map(({ sha256 }) => sha256)).toContain(first?.sha256)
    expect(await transactions()).toHaveLength(5)
  })

  const numbered = () =>
    five().map((entry, index) => ({ ...entry, reference: `20261220000000000${String(index)}1` }))

  it('is known from a statement read in by hand afterwards', async () => {
    await fetched({ documents: [numbered()], references: 'own' })
    expect(await readIn(numbered())).toEqual({ added: 0, known: 5 })
  })

  it('is known from a statement read in by hand before', async () => {
    expect(await readIn(numbered())).toEqual({ added: 5, known: 0 })
    expect((await fetched({ documents: [numbered()], references: 'own' })).last?.added).toBe(0)
  })

  it('is not taken for another one that looks alike and has a number of its own', async () => {
    const alike = [
      paid({ reference: '1000000000000000001' }),
      paid({ reference: '1000000000000000002' }),
    ]

    expect((await fetched({ documents: [alike], references: 'own' })).last?.added).toBe(2)
    expect((await fetched({ documents: [alike], references: 'own' })).last?.added).toBe(0)
  })

  // Known limits, held here so that a change to either is a decision. Comparing without the
  // number would lose two transactions that really are alike.
  it('does not recognize a transaction the bank numbers anew each time', async () => {
    await fetched({ references: 'new' })
    expect((await fetched({ references: 'new' })).last?.added).toBe(5)
    expect(await transactions()).toHaveLength(10)
  })

  it('loses one of two alike without a number that stand in two documents', async () => {
    const documents = [[paid()], [paid()]]

    expect((await fetched({ documents, references: 'own' })).last?.added).toBe(1)
  })
})

describe('the start day', () => {
  it('is the first that counts, even where the bank sends what was before', async () => {
    const documents = [
      [paid({ on: '2026-12-14', cents: 1 }), paid({ on: '2026-12-15', cents: 2 }), paid()],
    ]

    expect((await fetched({ documents, ignoresFrom: true })).last?.added).toBe(2)
    expect((await transactions()).map(({ on }) => on)).toEqual(['2026-12-15', '2026-12-20'])
    expect(bank.lastFrom).toBe('2026-12-15')
    // The document itself stays whole.
    expect(await statements()).toHaveLength(1)
  })

  it('is asked for by the clock of Germany, half an hour after midnight', async () => {
    for (const [moment, day] of [
      ['2026-07-14T22:30:00Z', '2026-07-15'],
      ['2026-12-28T23:30:00Z', '2026-12-29'],
    ] as const) {
      await change('start_day = $1, last_succeeded_at = null', day)
      fetches.now = () => new Date(moment)
      await fetched()
      expect(bank.lastFrom).toBe(day)
    }
  })

  it('that is still to come reaches no bank', async () => {
    const before = bank.logins

    await change("start_day = '2026-12-30'")
    await fetched({}, 422)
    expect(bank.logins).toBe(before)
    expect((await state()).running).toBe(false)
  })

  it('moves on with each success, ten days back', async () => {
    await change("start_day = '2026-01-01', last_succeeded_at = '2026-12-20T12:00:00Z'")
    expect((await fetched()).missing).toBeNull()
    expect(bank.lastFrom).toBe('2026-12-10')
  })
})

describe('days the bank gives no more', () => {
  const since = { from: '2026-01-01', until: '2026-11-28' }
  const readDays = (days: Body, status = 204, who = owner) =>
    request(app.getHttpServer())
      .post('/bank/missing-days/read-in')
      .set('x-test-identity', who)
      .send(days)
      .expect(status)

  it('are named until somebody says that they are read in, whatever is fetched since', async () => {
    await change("start_day = '2026-01-01'")
    expect(await fetched({ maxDays: 30 })).toMatchObject({ failure: null, missing: since })
    expect(bank.lastFrom).toBe('2026-11-29')

    // The next one works and asks for no day too early: these are still missing.
    expect(await fetched({ maxDays: 30 })).toMatchObject({ failure: null, missing: since })
    expect(await fetched({ refuses: { at: 'first', codes: [9075] } })).toMatchObject({
      failure: 'approval',
      missing: since,
    })

    // A statement alone does not say that it has them all.
    await readIn([paid({ on: '2026-03-01' })])
    expect((await state()).missing).toEqual(since)

    await readDays(since)
    expect((await state()).missing).toBeNull()
    expect((await fetched({ maxDays: 30, refuses: null })).missing).toBeNull()
  })

  it('go from the first to the last where more are missing later', async () => {
    await change(
      "start_day = '2026-01-01', last_succeeded_at = '2026-11-20T12:00:00Z', missing_from = '2026-02-01', missing_until = '2026-03-01'",
    )
    expect((await fetched({ maxDays: 30 })).missing).toEqual({
      from: '2026-02-01',
      until: '2026-11-28',
    })

    // Said of what the page had shown before: the later ones are still to be read in.
    await readDays({ from: '2026-02-01', until: '2026-03-01' })
    expect((await state()).missing).not.toBeNull()
  })

  it('are forgotten for a day of the calendar, and by whoever may read a statement in', async () => {
    await change('missing_from = $1, missing_until = $2', since.from, since.until)
    await readDays({}, 400)
    await readDays({ ...since, until: '2026-02-30' }, 400)
    await readDays(since, 403, as(north.id, 'technician'))
    // Of another business, which has none.
    await readDays(since, 204, as(south.id, 'owner'))
    expect((await state()).missing).toEqual(since)
  })
})

describe('the balance of the bank', () => {
  it('warns where it does not fit, until it does again', async () => {
    expect(await fetched({ balances: 'wrong' })).toMatchObject({
      balanceDiffers: true,
      failure: null,
      last: { added: 5 },
    })
    // Nothing to tell it by is no all clear.
    expect(await fetched({ balances: 'none' })).toMatchObject({ balanceDiffers: true })
    expect(await fetched({ documents: [] })).toMatchObject({ balanceDiffers: true })
    expect(await fetched({ documents: [five()], balances: 'right' })).toMatchObject({
      balanceDiffers: false,
    })
  })

  it('is no reason to warn or to fail where the bank names none', async () => {
    expect(await fetched({ balances: 'none' })).toMatchObject({
      balanceDiffers: false,
      failure: null,
      last: { added: 5 },
    })
  })

  it('counts what was before the start day as well', async () => {
    const documents = [[paid({ on: '2026-12-10' }), paid()]]

    expect(await fetched({ documents, ignoresFrom: true })).toMatchObject({
      balanceDiffers: false,
      last: { added: 1 },
    })
  })
})

describe('a PIN the bank refused', () => {
  it('is tried once, however often somebody clicks', async () => {
    await keepPin('falsch')

    const before = bank.logins

    expect(await fetched()).toMatchObject({ locked: true, failure: 'refused', last: null })

    for (let again = 0; again < 3; again += 1) {
      expect(await fetched({}, 409)).toMatchObject({ locked: true })
    }

    expect(bank.logins - before).toBe(1)
  })

  it('is tried once where somebody clicks three times at once', async () => {
    await keepPin('falsch')

    const before = bank.logins
    const { reached, release } = bank.hold('first')
    const clicks = Promise.all([click(), click(), click()])

    await reached
    expect((await clicks).sort()).toEqual([202, 409, 409])
    release()
    await fetches.settled()
    expect(bank.logins - before).toBe(1)
    expect((await state()).locked).toBe(true)
  })

  it.each(['first', 'second'] as const)(
    'keeps the place until the %s login is answered, however late that is',
    async (at) => {
      bank.play({ refuses: { at, codes: [9800, 9942] } })
      limits.bankMs = at === 'first' ? 700 : 1_200

      const before = bank.logins
      const { reached, release } = bank.hold(at)

      expect(await click()).toBe(202)
      await reached

      const asked = bank.logins

      await new Promise((resolve) => setTimeout(resolve, limits.bankMs + 100))
      expect(await click()).toBe(409)
      release()
      await fetches.settled()
      expect(await state()).toMatchObject({ running: false, locked: true, failure: 'refused' })
      expect(await click()).toBe(409)
      expect(bank.logins).toBe(asked)
      expect(asked - before).toBe(at === 'first' ? 1 : 2)
    },
  )

  it('stays refused where the database does not take it down', async () => {
    await keepPin('falsch')

    const before = bank.logins

    await admin.query(
      `create function gone() returns trigger language plpgsql as
         $$ begin raise exception 'gone for a moment'; end $$;
       create trigger gone before update on bank_accesses for each row
         when (new.locked_at is not null or new.last_ended_at is not null) execute function gone()`,
    )

    try {
      expect(await click()).toBe(202)
      await fetches.settled()
    } finally {
      await admin.query('drop trigger gone on bank_accesses; drop function gone()')
    }

    // First its place is not over yet, then nobody knows how it ended.
    expect(await click()).toBe(409)
    fetches.now = () => new Date(atNoon.getTime() + 60 * 60_000)
    expect(await state()).toMatchObject({ running: false, locked: true })
    expect(await click()).toBe(409)
    expect(bank.logins - before).toBe(1)
    await keepPin(pin)
    expect(await fetched()).toMatchObject({ locked: false, last: { added: 5 } })
  })

  it('counts as refused where the server went away before the bank had answered', async () => {
    await change("running_until = '2026-12-29T13:34:00Z', login_open = true")
    expect(await state()).toMatchObject({ running: true, locked: false })
    fetches.now = () => new Date('2026-12-29T14:00:00Z')

    const before = bank.logins

    expect(await fetched({}, 409)).toMatchObject({ running: false, locked: true })
    expect(bank.logins).toBe(before)
    await keepPin(pin)
    expect(await fetched()).toMatchObject({ locked: false, last: { added: 5 } })
  })

  it('may be one of an answer nobody can read, which locks as well', async () => {
    const before = bank.logins

    const segments = [{ id: 'HIBPA', version: 3, content: 'x' }]

    expect(await fetched({ instead: { at: 'first', status: 200, segments } })).toMatchObject({
      locked: true,
      failure: 'unreadable',
    })
    await fetched({}, 409)
    expect(bank.logins - before).toBe(1)
  })

  it('is no question any more once the bank took the last login, whatever comes then', async () => {
    const later = new Date(atNoon.getTime() + 60 * 60_000)
    const open = async () => (await admin.query('select login_open from bank_accesses')).rows

    for (const [at, locked] of [
      ['second', true],
      ['order', false],
    ] as const) {
      const { reached, release } = bank.hold(at)

      expect(await click()).toBe(202)
      await reached
      expect(await open()).toEqual([{ login_open: locked }])
      // As it is found by a server that starts after this one went away.
      fetches.now = () => later
      expect(await state()).toMatchObject({ running: false, locked })
      fetches.now = () => atNoon
      release()
      await fetches.settled()
    }

    expect(await state()).toMatchObject({ failure: null, locked: false })
  })

  it('stays refused where that comes with the question and the database is gone', async () => {
    const before = bank.logins
    const { reached, release } = bank.hold('order')

    bank.play({ refuses: { at: 'order', codes: [9800, 9942] } })
    expect(await click()).toBe(202)
    await reached
    await admin.query(
      `create function gone() returns trigger language plpgsql as
         $$ begin raise exception 'gone for a moment'; end $$;
       create trigger gone before update on bank_accesses for each row execute function gone()`,
    )

    try {
      release()
      await fetches.settled()
    } finally {
      await admin.query('drop trigger gone on bank_accesses; drop function gone()')
    }

    fetches.now = () => new Date(atNoon.getTime() + 60 * 60_000)
    expect(await click()).toBe(409)
    expect(await state()).toMatchObject({ running: false, locked: true })
    expect(bank.logins - before).toBe(2)
    await keepPin(pin)
    expect(await fetched({ ...plainPlay, documents: [five()] })).toMatchObject({
      locked: false,
      last: { added: 5 },
    })
  })

  it('stays refused for a server started anew, and is free with another PIN', async () => {
    await keepPin('falsch')
    await fetched()

    const before = bank.logins
    const second = await Test.createTestingModule({
      imports: [
        ApiModule.create(database, identities, {
          files: new FileStore(storageRoot),
          secrets: key,
          bankFetching: fetching,
        }),
      ],
    }).compile()
    const restarted = second.createNestApplication()

    await restarted.listen(0, '127.0.0.1')

    try {
      await request(restarted.getHttpServer())
        .post('/bank/fetch')
        .set('x-test-identity', owner)
        .expect(409)
    } finally {
      await restarted.close()
    }

    expect(bank.logins).toBe(before)
    await keepPin(pin)
    expect(await fetched()).toMatchObject({ locked: false, failure: null, last: { added: 5 } })
  })

  it('is one the bank may refuse at the second login only', async () => {
    const refuses = { at: 'second', codes: [9800] } as const

    expect(await fetched({ refuses })).toMatchObject({ locked: true, failure: 'refused' })
  })
})

describe('a fetch that brings nothing', () => {
  const ended = (failure: FetchFailure, lastTry = false) => ({
    running: false,
    locked: false,
    failure,
    last: null,
    lastTry,
  })

  it('does not lock where the bank does not answer once, and warns', async () => {
    limits.messageMs = 200

    expect(await fetched({ silentAt: 'first' })).toMatchObject(ended('no_answer', true))
    limits.messageMs = usual.messageMs
    expect(await fetched({ silentAt: null })).toMatchObject({ failure: null, last: { added: 5 } })
  })

  it.each<[string, Partial<Play>, FetchFailure]>([
    [
      'is down for maintenance',
      { instead: { at: 'first', status: 503, segments: [] } },
      'no_answer',
    ],
    ['shows a page of the web instead', { maintenanceAt: 'first' }, 'no_answer'],
    [
      'breaks down at the second login',
      { instead: { at: 'second', status: 500, segments: [] } },
      'no_answer',
    ],
    [
      'wants an approval at the first login',
      { wantsApproval: { at: 'first', named: true } },
      'approval',
    ],
    [
      'wants an approval at the second login',
      { wantsApproval: { at: 'second', named: true } },
      'approval',
    ],
    [
      'wants an approval for the order',
      { wantsApproval: { at: 'order', named: false } },
      'approval',
    ],
    ['has no CAMT for the account', { camt: false }, 'no_camt'],
  ])('does no harm and does not lock where the bank %s', async (_, play, failure) => {
    expect(await fetched(play)).toMatchObject(ended(failure, failure === 'no_answer'))
    expect(await transactions()).toEqual([])
    // And with the same PIN somebody may try once more.
    expect(await fetched({ ...plainPlay, documents: [five()] })).toMatchObject({
      failure: null,
      last: { added: 5 },
    })
  })

  it('is one with more documents at once than can be told apart', async () => {
    const documents = Array.from({ length: 120 }, (_, index) => [paid({ cents: 100 + index })])

    expect(await fetched({ documents })).toMatchObject(ended('unreadable'))
    expect(await transactions()).toEqual([])
    expect(await fetched({ documents, parts: 2, ignoresFrom: false })).toMatchObject({
      last: { added: 120 },
    })
  })

  it('does not lock where the bank refuses the order alone', async () => {
    expect(await fetched({ refuses: { at: 'order', codes: [9210] } })).toMatchObject({
      locked: false,
      failure: 'refused',
    })
  })

  it('leaves what is there, and what the last success said', async () => {
    await fetched()
    expect(await fetched({ maintenanceAt: 'order' })).toMatchObject({
      failure: 'no_answer',
      last: { added: 5 },
    })
    expect(await transactions()).toHaveLength(5)
  })

  it('gives its place back after a fault nobody expected', async () => {
    whileScanning = () => {
      throw new Error('Nobody thought of this.')
    }

    expect(await fetched()).toMatchObject(ended('failed'))
    whileScanning = () => Promise.resolve()
    expect(await fetched()).toMatchObject({ failure: null })
  })

  it('begins at no address that is not one of a bank', async () => {
    const before = bank.logins

    await change("url = 'http://127.0.0.1:9/'")
    await fetched({}, 422)
    expect(bank.logins).toBe(before)
  })

  it('begins without a PIN that can be read at nothing', async () => {
    await admin.query('delete from secrets')
    await fetched({}, 422)
    expect((await state()).running).toBe(false)
  })
})

describe('the place of a fetch', () => {
  /** Moves the clock, for the fetch and for whoever clicks. */
  const wait = (minutes: number) => {
    const at = new Date(fetches.now().getTime() + minutes * 60_000)

    fetches.now = () => at
  }

  it('is kept while the virus scanner takes its time, from one document to the next', async () => {
    const seen: number[] = []

    whileScanning = async () => {
      wait(5)
      seen.push(await click())
    }

    expect(await fetched({ documents: five().map((entry) => [entry]) })).toMatchObject({
      failure: null,
      last: { added: 5 },
    })
    // Longer altogether than any place is given at once.
    expect(seen).toEqual([409, 409, 409, 409, 409])
  })

  it('that is lost writes nothing', async () => {
    whileScanning = async () => {
      await change("running_until = '2030-01-01'")
    }

    expect(await fetched()).toMatchObject({ running: true, last: null, failure: null })
    expect(await transactions()).toEqual([])
    expect(await statements()).toEqual([])
  })

  it('ends where the checks of all documents take too long', async () => {
    limits.scanMs = 0
    whileScanning = () => new Promise((resolve) => setTimeout(resolve, 5))

    expect(await fetched()).toMatchObject({ running: false, failure: 'failed', last: null })
    expect(await transactions()).toEqual([])
  })

  it('is free again where the server went away with the bank behind it', async () => {
    await change("running_until = '2026-12-29T13:34:00Z'")
    await fetched({}, 409)
    wait(3)
    expect(await fetched()).toMatchObject({ last: { added: 5 } })
  })
})

describe('the end of the server', () => {
  it('waits for a fetch that runs, but not for ever', async () => {
    const { reached, release } = bank.hold('first')
    let ended = false

    expect(await click()).toBe(202)
    await reached

    const end = fetches.beforeApplicationShutdown().then(() => {
      ended = true
    })

    await state()
    expect(ended).toBe(false)
    release()
    await end
    expect(await state()).toMatchObject({ running: false, last: { added: 5 } })
  })

  it('goes on without a fetch that takes longer than a bank may', async () => {
    let reached = () => {}
    let release = () => {}
    const scanning = new Promise<void>((resolve) => {
      reached = resolve
    })
    // Held by something no limit of a message ends, so that only the limit of the end is left.
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    whileScanning = () => {
      reached()

      return held
    }
    expect(await click()).toBe(202)
    await scanning
    Object.assign(limits, { messageMs: 50, bankMs: 50 })

    try {
      const ended = fetches.beforeApplicationShutdown().then(() => 'ended')
      const late = new Promise((resolve) => setTimeout(resolve, 3_000, 'still waiting'))

      expect(await Promise.race([ended, late])).toBe('ended')
      expect(await state()).toMatchObject({ running: true })
    } finally {
      release()
      await fetches.settled()
    }
  })
})

describe('how a fetch ended, as the page is told', () => {
  const nonsense = [{ id: 'HIBPA', version: 3, content: 'x' }]
  const other = 'DE89370400440532013000'
  const inParts = () => ({ documents: five().map((entry) => [entry]), parts: 2 })
  /** What the bank does, how that ends, whether it locks, and with what a click is answered then. */
  const ends: readonly [string, () => Partial<Play>, FetchFailure | null, RegExp | null][] = [
    ['says nothing', () => ({ silentAt: 'first' }), 'no_answer', null],
    [
      'breaks down',
      () => ({ instead: { at: 'order', status: 500, segments: [] } }),
      'no_answer',
      null,
    ],
    ['shows a page of the web', () => ({ maintenanceAt: 'second' }), 'no_answer', null],
    ['sends nothing', () => ({ emptyAt: 'first' }), 'no_answer', null],
    ['has no CAMT for the account', () => ({ camt: false }), 'no_camt', null],
    ['has no CAMT at all', () => ({ camtAnywhere: false }), 'no_camt', null],
    [
      'wants an approval',
      () => ({ wantsApproval: { at: 'first', named: true } }),
      'approval',
      null,
    ],
    ['wants one with 9075', () => ({ refuses: { at: 'first', codes: [9075] } }), 'approval', null],
    [
      'wants one for the accounts',
      () => ({ wantsApproval: { at: 'accounts', named: false } }),
      'approval',
      null,
    ],
    [
      'refuses the PIN',
      () => ({ refuses: { at: 'first', codes: [9800, 9942] } }),
      'refused',
      /abgelehnt/,
    ],
    [
      'refuses the PIN with an approval beside it',
      () => ({ refuses: { at: 'first', codes: [9075, 9942] } }),
      'refused',
      /abgelehnt/,
    ],
    [
      'refuses the PIN with the order',
      () => ({ refuses: { at: 'order', codes: [9800, 9942] } }),
      'refused',
      /abgelehnt/,
    ],
    [
      'refuses the PIN with the accounts',
      () => ({ refuses: { at: 'accounts', codes: [9942] } }),
      'refused',
      /abgelehnt/,
    ],
    ['refuses the order', () => ({ refuses: { at: 'order', codes: [9210] } }), 'refused', null],
    [
      'refuses a part of the message',
      () => ({ refuses: { at: 'order', codes: [9050] } }),
      'failed',
      null,
    ],
    [
      'refuses the whole order',
      () => ({ refuses: { at: 'order', codes: [9800] } }),
      'failed',
      /unklar/,
    ],
    [
      'refuses the whole message with the order',
      () => ({ refuses: { at: 'order', codes: [9000] } }),
      'failed',
      /unklar/,
    ],
    [
      'refuses the second login as a whole',
      () => ({ refuses: { at: 'second', codes: [9800] } }),
      'refused',
      /abgelehnt/,
    ],
    [
      'answers the order with nonsense',
      () => ({ instead: { at: 'order', status: 200, segments: nonsense } }),
      'unreadable',
      null,
    ],
    ['sends a document that is none', () => ({ nonsense: '<html></html>' }), 'unreadable', null],
    ['sends one about another account', () => ({ documentIban: other }), 'unreadable', null],
    [
      'answers a login with nonsense',
      () => ({ instead: { at: 'first', status: 200, segments: nonsense } }),
      'unreadable',
      /unklar/,
    ],
    [
      'breaks off the answer to a login',
      () => ({ instead: { at: 'second', status: 200, segments: nonsense, cut: true } }),
      'unreadable',
      /unklar/,
    ],
    ['has another account', () => ({ accountIban: other }), 'no_account', null],
    [
      'is gone for the second part',
      () => ({ ...inParts(), maintenanceAt: 'next' }),
      'unreachable',
      null,
    ],
    [
      'refuses the second part',
      () => ({ ...inParts(), refuses: { at: 'next', codes: [9210] } }),
      'refused',
      null,
    ],
    [
      'refuses the PIN with the second part',
      () => ({ ...inParts(), refuses: { at: 'next', codes: [9942] } }),
      'refused',
      /abgelehnt/,
    ],
    [
      'refuses the whole second part',
      () => ({ ...inParts(), refuses: { at: 'next', codes: [9800] } }),
      'failed',
      /unklar/,
    ],
    [
      'wants an approval for the second part',
      () => ({ ...inParts(), wantsApproval: { at: 'next', named: true } }),
      'approval',
      null,
    ],
    [
      'sends nonsense as the second part',
      () => ({ ...inParts(), instead: { at: 'next', status: 200, segments: nonsense } }),
      'unreadable',
      null,
    ],
    [
      'refuses the order without a reason that is known',
      () => ({ refuses: { at: 'order', codes: [9010] } }),
      'failed',
      null,
    ],
    [
      'refuses the order for the signature',
      () => ({ refuses: { at: 'order', codes: [9340] } }),
      'refused',
      /abgelehnt/,
    ],
    ['says nothing of the accounts', () => ({ silentAt: 'accounts' }), 'no_answer', null],
    [
      'answers nonsense about the accounts',
      () => ({ instead: { at: 'accounts', status: 200, segments: nonsense } }),
      'unreadable',
      null,
    ],
    // What the accounts add is not needed.
    [
      'wants an approval it names for the accounts',
      () => ({ wantsApproval: { at: 'accounts', named: true } }),
      null,
      null,
    ],
    ['refuses the accounts', () => ({ refuses: { at: 'accounts', codes: [9800] } }), null, null],
  ]

  const unclear = new Set([
    'says nothing',
    'breaks down',
    'shows a page of the web',
    'sends nothing',
    'answers the order with nonsense',
    'refuses a part of the message',
    'refuses the order without a reason that is known',
    'says nothing of the accounts',
    'answers nonsense about the accounts',
  ])

  /** Everything a business has of its bank, row for row. */
  const rows = async () =>
    (
      await admin.query<{ row: unknown }>(
        `select to_jsonb(t) as row from bank_transactions t union all
         select to_jsonb(s) from bank_statements s union all select to_jsonb(l) from bank_links l union all
         select to_jsonb(e) from journal_entries e union all select to_jsonb(a) from bank_accounts a`,
      )
    ).rows
      .map((each) => JSON.stringify(each.row))
      .sort()

  it.each(ends)(
    'is told where the bank %s, and nothing has changed',
    async (what, play, failure, lock) => {
      await fetched()
      await admin.query(
        "update bank_transactions set ignored = true where purpose like '%Kontoführung%'",
      )

      const before = await rows()

      expect(before.length).toBeGreaterThan(6)
      fetches.now = () => new Date(atNoon.getTime() + 60_000)
      limits.messageMs = 300

      const view = await fetched(play())

      expect(view).toEqual({
        running: false,
        locked: lock !== null,
        last: failure === null ? expect.anything() : { at: atNoon.toISOString(), added: 5 },
        failure,
        // Wherever the bank left the PIN without an answer, or with one nobody can read.
        lastTry: unclear.has(what) && lock === null,
        balanceDiffers: false,
        missing: null,
      })

      if (failure !== null) {
        expect(await rows()).toEqual(before)
      }

      if (lock !== null) {
        const logins = bank.logins

        bank.play({ ...plainPlay, documents: [five()] })

        for (let again = 0; again < 3; again += 1) {
          const answer = await request(app.getHttpServer())
            .post('/bank/fetch')
            .set('x-test-identity', owner)
            .expect(409)

          expect((answer.body as { message: string }).message).toMatch(lock)
          expect((answer.body as { message: string }).message).toMatch(
            /Bitte lies solange einen Kontoauszug ein\.$/,
          )
        }

        expect(bank.logins).toBe(logins)
      }
    },
  )

  it('is told the same by a server started since', async () => {
    await fetched({ wantsApproval: { at: 'first', named: true } })

    const built = await Test.createTestingModule({
      imports: [
        ApiModule.create(database, identities, {
          files: new FileStore(storageRoot),
          secrets: key,
          bankFetching: fetching,
        }),
      ],
    }).compile()
    const again = built.createNestApplication()

    await again.listen(0, '127.0.0.1')

    try {
      const { body } = await request(again.getHttpServer())
        .get('/bank')
        .set('x-test-identity', owner)
        .expect(200)

      expect((body as Page).fetching).toMatchObject({ failure: 'approval', locked: false })
    } finally {
      await again.close()
    }
  })
})

describe('a click while another fetch waits for the transactions', () => {
  it('asks the bank nothing, and is told that one runs', async () => {
    const { reached, release } = bank.hold('order')

    expect(await click()).toBe(202)
    await reached

    const before = bank.logins
    const second = await request(app.getHttpServer())
      .post('/bank/fetch')
      .set('x-test-identity', owner)

    expect([second.status, second.body]).toEqual([
      409,
      expect.objectContaining({ message: 'Es läuft schon ein Abruf.' }),
    ])
    expect(await state()).toMatchObject({ running: true, locked: false })
    release()
    await fetches.settled()
    expect(bank.logins).toBe(before)
    expect((await state()).last?.added).toBe(5)
  })
})

describe('a fetch that writes what came', () => {
  const since = { from: '2026-02-01', until: '2026-03-01' }

  it.each([
    [
      'the missing days are read in',
      async () => {
        await request(app.getHttpServer())
          .post('/bank/missing-days/read-in')
          .set('x-test-identity', owner)
          .send(since)
          .expect(204)
      },
      { missing: null, pin },
    ],
    ['another PIN is kept', () => keepPin('geheim-0816'), { missing: since, pin: 'geheim-0816' }],
  ])('goes through while %s, and so does that', async (_, meanwhile, left) => {
    const waiting = async (sessions: number) => {
      await expect
        .poll(
          async () => {
            const { rows } = await admin.query<{ n: number }>(
              "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
            )

            return rows[0]?.n
          },
          { timeout: 10_000 },
        )
        .toBe(sessions)
    }

    await change('missing_from = $1, missing_until = $2', since.from, since.until)

    // Holds the fetch between the statement and its transactions.
    const holding = await admin.connect()

    try {
      await holding.query('begin; lock table bank_transactions in share mode')
      expect(await click()).toBe(202)
      await waiting(1)

      const done = Promise.allSettled([meanwhile()])

      await waiting(2)
      await holding.query('rollback')
      expect(await done).toEqual([{ status: 'fulfilled', value: undefined }])
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    await fetches.settled()
    expect(await state()).toMatchObject({ failure: null, missing: left.missing })
    expect(await transactions()).toHaveLength(5)
    expect(
      await database.forTenant({ tenantId: north.id, userId: 'test', reason: 'test' }, (tx) =>
        readSecret(tx, key, north.id, 'bank_pin'),
      ),
    ).toMatchObject({ state: 'readable', value: left.pin })
  })
})

describe('a fetch nobody wrote the end of', () => {
  /** What a server takes with it that goes away. */
  const forget = () => {
    ;(fetches as unknown as { unwritten: Map<unknown, unknown> }).unwritten.clear()
  }
  const later = new Date(atNoon.getTime() + 60 * 60_000)
  /** Lets the database take no change of an access, as long as something is done. */
  const without = async (work: () => Promise<void>) => {
    await admin.query(
      `create function gone() returns trigger language plpgsql as
         $$ begin raise exception 'gone for a moment'; end $$;
       create trigger gone before update on bank_accesses for each row execute function gone()`,
    )

    try {
      await work()
    } finally {
      await admin.query('drop trigger gone on bank_accesses; drop function gone()')
    }
  }

  it.each([null, 'refused', 'no_camt'] as const)(
    'did not work, whatever the one before ended with (%s), and locks only with its login open',
    async (before) => {
      await change('last_failure = $1', before)

      for (const open of [false, true]) {
        await change("running_until = '2026-12-29T13:34:00Z', login_open = $1", open)
        fetches.now = () => atNoon
        expect(await state()).toMatchObject({ running: true, locked: false })
        fetches.now = () => later
        expect(await state()).toMatchObject({ running: false, locked: open, failure: 'failed' })
      }

      const answer = await request(app.getHttpServer())
        .post('/bank/fetch')
        .set('x-test-identity', owner)
        .expect(409)

      expect((answer.body as { message: string }).message).toMatch(/^Es ist unklar, /)
    },
  )

  it('has not begun where the database is gone with the click', async () => {
    const before = bank.logins

    await without(async () => {
      expect(await click()).toBe(500)
    })
    expect(bank.logins).toBe(before)
    expect(await state()).toMatchObject({ running: false, locked: false, failure: null })
    expect(await fetched()).toMatchObject({ last: { added: 5 } })
  })

  it.each(['first', 'second'] as const)(
    'locks where the database is gone with the %s login open, and the server after it',
    async (at) => {
      const { reached, release } = bank.hold(at)

      expect(await click()).toBe(202)
      await reached
      await without(async () => {
        release()
        await fetches.settled()
      })
      fetches.now = () => later
      forget()
      expect(await state()).toMatchObject({ running: false, locked: true, failure: 'failed' })

      const before = bank.logins

      for (let again = 0; again < 3; again += 1) {
        expect(await click()).toBe(409)
      }

      expect(bank.logins).toBe(before)
      expect(await transactions()).toEqual([])
    },
  )

  it('is written late by the server that knows it, once somebody looks', async () => {
    const { reached, release } = bank.hold('first')

    expect(await click()).toBe(202)
    await reached
    await without(async () => {
      release()
      await fetches.settled()
      // The page is read all the same, and says what stands there.
      expect(await state()).toMatchObject({ running: true })
    })
    // The bank had taken the login and answered the question.
    expect(await state()).toMatchObject({ running: false, locked: false, failure: 'failed' })
    expect(await fetched()).toMatchObject({ failure: null, last: { added: 5 } })
  })

  it('does not lock where the login was taken before, and brings nothing', async () => {
    const { reached, release } = bank.hold('order')

    expect(await click()).toBe(202)
    await reached
    await without(async () => {
      release()
      await fetches.settled()
    })
    forget()
    expect(await state()).toMatchObject({ running: true })
    fetches.now = () => later
    // One more like it and nobody asks again: what the bank said to the question is lost.
    expect(await state()).toMatchObject({
      running: false,
      locked: false,
      failure: 'failed',
      lastTry: true,
    })
    expect(await transactions()).toEqual([])
    expect(await statements()).toEqual([])
    expect(await fetched()).toMatchObject({ failure: null, last: { added: 5 } })
  })
})

describe('all of it', () => {
  it('sent the bank nothing but questions', async () => {
    await fetched()
    expect(new Set(bank.segments)).toEqual(
      new Set(['HKIDN', 'HKVVB', 'HKSYN', 'HKSPA', 'HKCAZ', 'HKEND']),
    )
  })
})
