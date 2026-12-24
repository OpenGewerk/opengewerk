import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The journal of a business through HTTP (#321). Worth testing: who may read
 * and book, what is refused before the database is asked, that a reversal
 * and a closed month hold, and that a business sees nothing of the next.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication

const owner = as(north.id, 'owner')
const office = as(north.id, 'office')
const southOwner = as(south.id, 'owner')

function http() {
  return request(app.getHttpServer())
}

interface Entry {
  readonly id: string
  readonly number: number
  readonly kind: string
  readonly text: string
  readonly customerId: string | null
  readonly customerName: string | null
  readonly reverses: string | null
  readonly reversedBy: { year: number; number: number } | null
  readonly lines: readonly {
    account: string
    side: string
    amountCents: number
    name: string | null
  }[]
}

interface View {
  readonly chart: string | null
  readonly period: { year: number; month: number; label: string }
  readonly closed: boolean
  readonly months: readonly { month: number; closed: boolean }[]
  readonly entries: readonly Entry[]
}

/** The bank balance on a day, against the carryforward of SKR03. */
function opening(bookedOn: string, amountCents = 125_000, bank = '1200') {
  return {
    chart: 'skr03',
    bookedOn,
    text: 'Saldovortrag Bank',
    lines: [
      { account: bank, side: 'debit', amountCents },
      { account: '9000', side: 'credit', amountCents },
    ],
  }
}

async function month(year: number, number: number, who = owner): Promise<View> {
  return (
    await http()
      .get(`/journal?year=${String(year)}&month=${String(number)}`)
      .set('x-test-identity', who)
      .expect(200)
  ).body as View
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

afterAll(async () => {
  try {
    await app.close()
  } finally {
    try {
      await database.close()
    } finally {
      await admin.end()
    }
  }
})

describe('the journal', () => {
  it('books nothing before the chart is chosen', async () => {
    expect(await month(2026, 1)).toMatchObject({ chart: null, entries: [] })

    const refused = await http()
      .post('/journal/opening')
      .set('x-test-identity', owner)
      .send(opening('2026-01-01'))
      .expect(409)

    expect(refused.body.message).toBe('Zuerst wird der Kontenrahmen gewählt, dann gebucht.')
  })

  it('is read and booked by the owner only, not by the office', async () => {
    await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03' })
      .expect(200)

    await http().get('/journal').set('x-test-identity', office).expect(403)

    for (const [path, body] of [
      ['/journal/opening', opening('2026-01-01')],
      ['/journal/periods', { year: 2026, month: 1 }],
      [`/journal/${newId<'journal-entry'>()}/reversal`, { bookedOn: '2026-01-02' }],
    ] as const) {
      await http().post(path).set('x-test-identity', office).send(body).expect(403)
    }

    expect((await month(2026, 1)).entries).toEqual([])
  })

  it('takes an opening booking, numbered, with the names of its accounts', async () => {
    const view = (
      await http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send(opening('2026-01-01'))
        .expect(201)
    ).body as View

    expect(view.period).toEqual({ year: 2026, month: 1, label: 'Januar 2026' })
    expect(view.entries).toHaveLength(1)
    expect(view.entries[0]).toMatchObject({ number: 1, kind: 'opening', text: 'Saldovortrag Bank' })
    expect(view.entries[0]?.lines).toEqual([
      expect.objectContaining({
        account: '1200',
        side: 'debit',
        amountCents: 125_000,
        name: 'Bank',
      }),
      expect.objectContaining({
        account: '9000',
        side: 'credit',
        amountCents: 125_000,
        name: 'Saldenvorträge, Sachkonten',
      }),
    ])
  })

  it('names the customer an opening booking is about, as long as he is in the lists (#1291)', async () => {
    const customerOf = async (tenant: string) => {
      const id = newId<'customer'>()

      await admin.query(
        "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Berg')",
        [id, tenant],
      )

      return id as string
    }
    const customerId = await customerOf(north.id)
    const gone = await customerOf(north.id)
    const book = (body: object) =>
      http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send({ ...opening('2025-12-01', 4_200), text: 'Anzahlung Familie Berg', ...body })
    const shown = async () =>
      (await month(2025, 12)).entries.map((entry) => [
        entry.kind,
        entry.customerId,
        entry.customerName,
      ])

    const restricted = await customerOf(north.id)

    await admin.query('update customers set deleted_at = now() where id = $1', [gone])
    await admin.query(
      `begin; set local app.user_id = 'jonas';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${north.id}', '${restricted}', '2025-12-01', 'letter', 'restricted', now(), '2026-01-01');
       commit;`,
    )

    for (const other of [
      await customerOf(south.id),
      newId(),
      gone,
      restricted,
      'Familie Berg',
      7,
    ]) {
      const refused = await book({ customerId: other }).expect(409)

      expect(refused.body.message).toBe('Diesen Kunden gibt es nicht.')
    }

    expect(await shown()).toEqual([])

    const view = (await book({ customerId }).expect(201)).body as View

    await book({}).expect(201)
    // Its reversal is found by the booking it cancels and names nobody itself.
    await http()
      .post(`/journal/${view.entries[0]?.id ?? ''}/reversal`)
      .set('x-test-identity', owner)
      .send({ bookedOn: '2025-12-02' })
      .expect(201)
    expect(await shown()).toEqual([
      ['opening', customerId, 'Familie Berg'],
      ['opening', null, null],
      ['reversal', null, null],
    ])

    // Marked deleted he goes from the journal, and restricted on a request for
    // deletion just the same: nobody can tell one from the other there.
    await admin.query('update customers set deleted_at = now() where id = $1', [customerId])
    expect(await shown()).toEqual([
      ['opening', null, null],
      ['opening', null, null],
      ['reversal', null, null],
    ])
    await admin.query('update customers set deleted_at = null where id = $1', [customerId])

    const recording = await admin.connect()

    try {
      await recording.query('begin')
      await recording.query("select set_config('app.user_id', 'lena', true)")
      await recording.query(
        `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         values ($1, $2, '2025-12-03', 'letter', 'restricted', now(), '2026-01-03', 'lena')`,
        [north.id, customerId],
      )
      await recording.query('commit')
    } catch (error) {
      await recording.query('rollback')
      throw error
    } finally {
      recording.release()
    }

    expect(await shown()).toEqual([
      ['opening', null, null],
      ['opening', null, null],
      ['reversal', null, null],
    ])
    expect((await book({ customerId }).expect(409)).body.message).toBe(
      'Diesen Kunden gibt es nicht.',
    )
  })

  it('refuses before the database what does not hold, in the words of the rule', async () => {
    const cases: readonly [object, string][] = [
      [
        {
          ...opening('2026-01-02'),
          lines: [
            { account: '1200', side: 'debit', amountCents: 100 },
            { account: '9000', side: 'credit', amountCents: 99 },
          ],
        },
        'Soll und Haben einer Buchung sind nicht gleich.',
      ],
      [
        {
          ...opening('2026-01-02'),
          lines: [
            { account: '1200', side: 'debit', amountCents: 100 },
            { account: '8400', side: 'credit', amountCents: 100 },
          ],
        },
        'Auf 8400 geht keine Eröffnungsbuchung: Erlöse und Aufwand beginnen jedes Jahr bei null.',
      ],
      [
        {
          ...opening('2026-01-02'),
          lines: [
            { account: '1210', side: 'debit', amountCents: 100 },
            { account: '9000', side: 'credit', amountCents: 100 },
          ],
        },
        'Ein Konto 1210 führt der Betrieb im SKR03 nicht.',
      ],
      [
        { ...opening('2026-01-02'), lines: [{ account: '1200', side: 'links', amountCents: 100 }] },
        'Eine Zeile steht im Soll oder im Haben.',
      ],
      [{ ...opening('2026-01-02'), lines: 'viel' }, 'Eine Buchung hat Zeilen.'],
      [{ ...opening('2026-02-30') }, 'Das Buchungsdatum ist kein Tag des Kalenders.'],
      [{ ...opening('2026-01-02'), text: '' }, 'Eine Buchung braucht einen Text.'],
    ]

    for (const [body, sentence] of cases) {
      const refused = await http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send(body)
        .expect(400)

      expect(refused.body.message, sentence).toBe(sentence)
    }

    expect((await month(2026, 1)).entries).toHaveLength(1)
  })

  it('reverses an opening booking once, and no reversal, and not before the booking', async () => {
    const [entry] = (await month(2026, 1)).entries

    await http()
      .post(`/journal/${entry!.id}/reversal`)
      .set('x-test-identity', owner)
      .send({ bookedOn: '2025-12-31' })
      .expect(400)

    const view = (
      await http()
        .post(`/journal/${entry!.id}/reversal`)
        .set('x-test-identity', owner)
        .send({ bookedOn: '2026-01-05' })
        .expect(201)
    ).body as View
    const reversal = view.entries.find((candidate) => candidate.kind === 'reversal')

    expect(reversal).toMatchObject({ number: 2, reverses: entry!.id })
    expect(reversal?.lines.map((line) => [line.account, line.side])).toEqual([
      ['1200', 'credit'],
      ['9000', 'debit'],
    ])
    expect(view.entries.find((candidate) => candidate.id === entry!.id)?.reversedBy).toEqual({
      year: 2026,
      number: 2,
    })

    const again = await http()
      .post(`/journal/${entry!.id}/reversal`)
      .set('x-test-identity', owner)
      .send({ bookedOn: '2026-01-06' })
      .expect(409)
    expect(again.body.message).toBe('Diese Buchung ist schon storniert.')

    const ofReversal = await http()
      .post(`/journal/${reversal!.id}/reversal`)
      .set('x-test-identity', owner)
      .send({ bookedOn: '2026-01-06' })
      .expect(409)
    expect(ofReversal.body.message).toMatch(/Eröffnungsbuchung/)
  })

  it('shows in the month of a booking that a later month reversed it', async () => {
    const march = (
      await http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send({ ...opening('2026-03-02', 700), text: 'Saldovortrag Kasse März' })
        .expect(201)
    ).body as View
    const entry = march.entries.find((candidate) => candidate.text === 'Saldovortrag Kasse März')

    const april = (
      await http()
        .post(`/journal/${entry!.id}/reversal`)
        .set('x-test-identity', owner)
        .send({ bookedOn: '2026-04-01' })
        .expect(201)
    ).body as View
    const reversal = april.entries.find((candidate) => candidate.reverses === entry!.id)

    const reread = (await month(2026, 3)).entries.find((candidate) => candidate.id === entry!.id)

    expect(reread?.reversedBy).toEqual({ year: 2026, number: reversal!.number })
  })

  it('closes a month that is over, once, and books nothing into it after', async () => {
    const closed = (
      await http()
        .post('/journal/periods')
        .set('x-test-identity', owner)
        .send({ year: 2026, month: 1 })
        .expect(201)
    ).body as View

    expect(closed.closed).toBe(true)
    expect(closed.months.filter((row) => row.closed).map((row) => row.month)).toEqual([1])

    const twice = await http()
      .post('/journal/periods')
      .set('x-test-identity', owner)
      .send({ year: 2026, month: 1 })
      .expect(409)
    expect(twice.body.message).toBe('Januar 2026 ist schon festgeschrieben.')

    const into = await http()
      .post('/journal/opening')
      .set('x-test-identity', owner)
      .send(opening('2026-01-20'))
      .expect(409)
    expect(into.body.message).toBe(
      'Der Monat 01/2026 ist festgeschrieben und nimmt keine Buchung mehr an.',
    )

    const running = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
    const [year, number] = running.split('-').map(Number) as [number, number]

    await http()
      .post('/journal/periods')
      .set('x-test-identity', owner)
      .send({ year, month: number })
      .expect(400)
  })

  it('keeps the chart once something is booked, and an own account with bookings on it', async () => {
    const change = await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr04' })
      .expect(409)
    expect(change.body.message).toBe(
      'Im Journal steht schon eine Buchung. Der Kontenrahmen bleibt, solange gebucht ist.',
    )

    const created = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03', number: '1210', name: 'Zweite Bank' })
      .expect(201)
    const second = (created.body as { own: { id: string; number: string }[] }).own.find(
      (account) => account.number === '1210',
    )

    await http()
      .post('/journal/opening')
      .set('x-test-identity', owner)
      .send(opening('2026-02-01', 5_000, '1210'))
      .expect(201)

    const removed = await http()
      .delete(`/settings/chart/accounts/${second!.id}`)
      .set('x-test-identity', owner)
      .expect(409)
    expect(removed.body.message).toBe(
      'Auf das Konto 1210 ist gebucht. Es bleibt, solange die Buchungen bleiben.',
    )
  })

  it('shows a business nothing of another, and finds no booking of another to reverse', async () => {
    await http()
      .put('/settings/chart')
      .set('x-test-identity', southOwner)
      .send({ chart: 'skr04' })
      .expect(200)

    expect((await month(2026, 1, southOwner)).entries).toEqual([])

    const [entry] = (await month(2026, 2)).entries
    const refused = await http()
      .post(`/journal/${entry!.id}/reversal`)
      .set('x-test-identity', southOwner)
      .send({ bookedOn: '2026-02-05' })
      .expect(404)
    expect(refused.body.message).toBe('Diese Buchung gibt es nicht.')
  })

  it('books, reverses and closes nothing for whom may book but not read', async () => {
    // A role of its own with the right to book only: the answer of a change
    // is the month, which it may not read.
    const booksOnly = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: [],
      rights: ['journal.write'],
    })
    const before = (await month(2026, 8)).entries.length

    for (const [path, body] of [
      ['/journal/opening', opening('2026-08-01')],
      [`/journal/${newId<'journal-entry'>()}/reversal`, { bookedOn: '2026-08-02' }],
      ['/journal/periods', { year: 2026, month: 8 }],
    ] as const) {
      await http().post(path).set('x-test-identity', booksOnly).send(body).expect(403)
    }

    expect((await month(2026, 8)).entries).toHaveLength(before)
  })

  it('books only in the chart the screen showed', async () => {
    const before = (await month(2026, 7)).entries.length
    // North has SKR03 by now; a draft made while SKR04 was shown is not booked.
    const refused = await http()
      .post('/journal/opening')
      .set('x-test-identity', owner)
      .send({ ...opening('2026-07-01'), chart: 'skr04' })
      .expect(409)

    expect(refused.body.message).toBe(
      'Der Kontenrahmen ist inzwischen der SKR03. Die Buchung bitte darin noch einmal ansehen.',
    )

    const { chart: _left, ...unnamed } = opening('2026-07-01')

    await http().post('/journal/opening').set('x-test-identity', owner).send(unnamed).expect(400)
    expect((await month(2026, 7)).entries).toHaveLength(before)
  })

  it('reads a month that is a month, and none that is not', async () => {
    for (const query of [
      'year=2026&month=13',
      'year=2026&month=0',
      'year=abc&month=1',
      'month=1',
      'year=2026&month=1&month=2',
    ]) {
      await http().get(`/journal?${query}`).set('x-test-identity', owner).expect(400)
    }
  })

  it('closes no month it is sent as anything but two numbers', async () => {
    for (const body of [
      { year: '2026', month: '1' },
      { year: 2026, month: { valueOf: null, toString: null } },
      { year: 2026, month: [1] },
      { year: 2026 },
    ]) {
      const refused = await http()
        .post('/journal/periods')
        .set('x-test-identity', owner)
        .send(body)
        .expect(400)

      expect(refused.body.message, JSON.stringify(body)).toBe(
        'Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.',
      )
    }
  })
})
