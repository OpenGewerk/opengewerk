import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { DocumentContent, TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The Mahnwesen (#328), from an overdue invoice to the reminders written for
 * it: proposed by level, issued with a number of their own, their fee, the
 * default interest and the flat sum frozen, booked without VAT and open for a
 * payment; an invoice held back and a customer not dunned out of every
 * proposal; the levels as the office saves them.
 *
 * The story of the boards: an invoice of 1.190,00 € to a business, issued on
 * 05.09.2026 and due on 19.09.2026, never sent by mail. On 25.09.2026 the
 * reminder is due and puts it in default; on 09.10.2026 the first Mahnung asks
 * for 14 days of interest at 1,52 % plus 9 points, 4,80 €, the fee of 5,00 €
 * and the flat sum of 40,00 €.
 */

let admin: Pool
let database: Database
let app: INestApplication

interface Business {
  readonly id: TenantId
  readonly office: string
}

function http() {
  return request(app.getHttpServer())
}

function on(day: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T10:00:00+02:00`) })
}

async function business(name: string): Promise<Business> {
  const id = newId<'tenant'>() as TenantId

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)
  await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [id, 'skr03'])

  return { id, office: as(id, 'office') }
}

async function customer(of: Business, isBusiness = true): Promise<string> {
  const created = await http()
    .post('/customers')
    .set('x-test-identity', of.office)
    .send({
      kind: isBusiness ? 'business' : 'private',
      name: isBusiness ? 'Bäckerei Hoffmann e.K.' : 'Familie Weber',
      isBusiness,
      ...invoiceable,
    })
    .expect(201)

  return (created.body as { id: string }).id
}

/** An invoice of 1.000,00 € net, 1.190,00 € gross, issued today, due in 14 days. */
async function invoice(of: Business, customerId: string): Promise<{ id: string; number: string }> {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', of.office)
    .send({
      customerId,
      kind: 'final_invoice',
      documentDate: '2026-09-05',
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-04',
      paymentTermDays: 14,
    })
    .expect(201)
  const id = (created.body as { id: string }).id

  await http()
    .post(`/documents/${id}/lines`)
    .set('x-test-identity', of.office)
    .send({
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    })
    .expect(201)

  const issued = await http()
    .post(`/documents/${id}/issue`)
    .set('x-test-identity', of.office)
    .send({})
    .expect(201)

  return { id, number: (issued.body as { number: string }).number }
}

interface Proposals {
  readonly proposed: readonly {
    invoice: { documentId: string }
    level: { position: number; name: string }
  }[]
  readonly held: readonly { invoice: { documentId: string }; reason: string }[]
}

async function proposals(of: Business): Promise<Proposals> {
  return (await http().get('/dunning/proposals').set('x-test-identity', of.office).expect(200))
    .body as Proposals
}

/** Writes and issues a reminder of these invoices. */
async function remind(of: Business, invoiceIds: readonly string[]) {
  const draft = (
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', of.office)
      .send({ invoiceIds })
      .expect(201)
  ).body as { id: string }
  const answer = await http()
    .post(`/documents/${draft.id}/issue`)
    .set('x-test-identity', of.office)
    .send({})

  expect(answer.body, JSON.stringify(answer.body)).toHaveProperty('number')

  const issued = answer.body as { id: string; number: string }
  const { rows } = await admin.query<{ content: DocumentContent }>(
    'select content from document_snapshots where document_id = $1',
    [draft.id],
  )

  return { ...issued, content: rows[0]?.content }
}

async function bookingsOf(documentId: string) {
  const { rows } = await admin.query<{ account: string; side: string; amount_cents: number }>(
    `select l.account, l.side, l.amount_cents::int from journal_lines l
       join journal_entries e on e.id = l.entry_id where e.document_id = $1 order by l.position`,
    [documentId],
  )

  return rows
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the Mahnwesen (#328)', () => {
  it('proposes the levels in turn and issues reminders that ask for fee, interest and flat sum', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    on('2026-09-05')

    const issued = await invoice(north, hoffmann)

    // Overdue, but the reminder is due only five days after the due day.
    on('2026-09-22')
    expect((await proposals(north)).proposed).toEqual([])

    on('2026-09-25')
    expect((await proposals(north)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, level: { position: 1, name: 'Zahlungserinnerung' } },
    ])

    const first = await remind(north, [issued.id])

    // Its own number, and nothing on top: it begins the default.
    expect(first.number).toBe('MA-2026-0001')
    expect(first.content?.dunning).toMatchObject({
      levelPosition: 1,
      interestCents: 0,
      flatSumCents: 0,
      feeCents: 0,
      openCents: 119_000,
    })
    expect(await bookingsOf(first.id)).toEqual([])
    expect((await proposals(north)).proposed).toEqual([])

    // A fee of 5,00 € towards a business at the first Mahnung.
    await http()
      .put('/dunning/levels')
      .set('x-test-identity', as(north.id, 'owner'))
      .send({
        levels: [
          {
            name: 'Zahlungserinnerung',
            afterDays: 5,
            termDays: 7,
            feeConsumerCents: 0,
            feeBusinessCents: 0,
          },
          {
            name: '1. Mahnung',
            afterDays: 14,
            termDays: 7,
            feeConsumerCents: 0,
            feeBusinessCents: 500,
          },
        ],
      })
      .expect(200)

    on('2026-10-09')
    // The proposal says what the reminder will ask for on top: 5,00 + 4,80 + 40,00 €.
    expect((await proposals(north)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, level: { position: 2 }, claimCents: 4_980 },
    ])

    const second = await remind(north, [issued.id])

    // 14 days at 10,52 % on 1.190,00 € are 4,80 €.
    expect(second.number).toBe('MA-2026-0002')
    expect(second.content?.dunning).toMatchObject({
      levelPosition: 2,
      levelName: '1. Mahnung',
      payUntil: '2026-10-16',
      feeCents: 500,
      interestCents: 480,
      flatSumCents: 4_000,
      openCents: 119_000 + 500 + 480 + 4_000,
    })
    expect(second.content?.dunning?.invoices[0]).toMatchObject({
      number: issued.number,
      defaultSince: '2026-09-25',
      interestDays: 14,
    })
    expect(second.content?.billed).toEqual({
      netCents: 4_980,
      taxCents: 0,
      grossCents: 4_980,
      byRate: [],
    })
    // Without VAT, against the receivable.
    expect(await bookingsOf(second.id)).toEqual([
      { account: '1400', side: 'debit', amount_cents: 4_980 },
      { account: '2650', side: 'credit', amount_cents: 4_980 },
    ])

    // Its claim is an open item and takes a payment like an invoice.
    await http()
      .post(`/documents/${second.id}/payments`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 4_980, receivedOn: '2026-10-09' })
      .expect(201)

    // Past the last level, nothing more is proposed.
    on('2026-10-30')
    expect((await proposals(north)).proposed).toEqual([])
  })

  it('leaves an invoice held back and a customer not dunned out of the proposals', async () => {
    const south = await business('Elektro Süd GmbH')
    const held = await customer(south)
    const notDunned = await customer(south, false)

    on('2026-09-05')

    const disputed = await invoice(south, held)
    const quiet = await invoice(south, notDunned)

    on('2026-09-25')
    expect((await proposals(south)).proposed).toHaveLength(2)

    await http()
      .put(`/dunning/holds/${disputed.id}`)
      .set('x-test-identity', south.office)
      .send({ reason: 'Reklamation an der Wallbox' })
      .expect(200)
    await http()
      .put(`/dunning/customers/${notDunned}`)
      .set('x-test-identity', south.office)
      .send({ mode: 'none' })
      .expect(200)

    const after = await proposals(south)

    expect(after.proposed).toEqual([])
    expect(after.held).toMatchObject([
      { invoice: { documentId: disputed.id }, reason: 'Reklamation an der Wallbox' },
    ])
    // Nor is one written by hand.
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', south.office)
      .send({ invoiceIds: [disputed.id] })
      .expect(422)

    await http()
      .delete(`/dunning/holds/${disputed.id}`)
      .set('x-test-identity', south.office)
      .expect(204)
    expect((await proposals(south)).proposed).toMatchObject([
      { invoice: { documentId: disputed.id } },
    ])
    expect(quiet.id).not.toBe(disputed.id)
  })

  it('shows the proposals only to whoever may read payments', async () => {
    const west = await business('Elektro West GmbH')
    const reader = JSON.stringify({
      userId: 'gerd',
      tenantId: west.id,
      roles: ['office'],
      rights: ['document.read', 'document.write'],
    })

    await http().get('/dunning/proposals').set('x-test-identity', reader).expect(403)
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', reader)
      .send({ invoiceIds: [] })
      .expect(403)
  })
})
