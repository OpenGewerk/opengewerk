import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addDays,
  type DocumentContent,
  type IsoDate,
  shippedRules,
  type TenantId,
} from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { remindByThemselves } from '../dunning/by-itself.js'
import { remindersToSend } from '../notifications/contract-invoices.js'
import { ApiModule } from './api.module.js'
import { holdQuery } from './test-hold.js'
import { cancelledReminderRefusal, DocumentFiles } from './document-files.js'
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
 * for 14 days of interest at 1,52 % plus 9 points, 4,80 €, and the flat sum of
 * 40,00 €, into which its fee of 5,00 € goes; on 23.10.2026 the second Mahnung
 * asks only for the interest of the 14 days since.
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
    claimCents: number | null
    reachedName: string | null
    draftId: string | null
    lastUnsent: boolean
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
    .expect(201)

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

    // Three levels; towards a business no fee, the flat sum stands for it.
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
          },
          {
            name: '1. Mahnung',
            afterDays: 14,
            termDays: 7,
            feeConsumerCents: 0,
          },
          {
            name: '2. Mahnung',
            afterDays: 14,
            termDays: 7,
            feeConsumerCents: 0,
          },
        ],
      })
      .expect(200)

    on('2026-10-09')
    // The proposal says what the reminder will ask for on top: 4,80 + 40,00 €; the
    // fee of the business is in the flat sum (section 288 (5) sentence 3 BGB).
    expect((await proposals(north)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, level: { position: 2 }, claimCents: 4_480 },
    ])

    const second = await remind(north, [issued.id])

    // 14 days at 10,52 % on 1.190,00 € are 4,80 €.
    expect(second.number).toBe('MA-2026-0002')
    expect(second.content?.dunning).toMatchObject({
      levelPosition: 2,
      levelName: '1. Mahnung',
      payUntil: '2026-10-16',
      feeCents: 0,
      interestCents: 480,
      flatSumCents: 4_000,
      openCents: 119_000 + 480 + 4_000,
    })
    // The customer pays all of it by the number of the reminder (#1466).
    expect(second.content?.transfer).toEqual({
      reference: 'MA-2026-0002',
      amountCents: 119_000 + 480 + 4_000,
      code: true,
    })
    expect(second.content?.dunning?.invoices[0]).toMatchObject({
      number: issued.number,
      defaultSince: '2026-09-25',
      interestDays: 14,
    })
    expect(second.content?.billed).toEqual({
      netCents: 4_480,
      taxCents: 0,
      grossCents: 4_480,
      byRate: [],
    })
    // Without VAT, against the receivable.
    expect(await bookingsOf(second.id)).toEqual([
      { account: '1400', side: 'debit', amount_cents: 4_480 },
      { account: '2650', side: 'credit', amount_cents: 4_480 },
    ])

    // Its claim is an open item and takes a payment like an invoice.
    await http()
      .post(`/documents/${second.id}/payments`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 4_480, receivedOn: '2026-10-09' })
      .expect(201)

    // The payment books no VAT: the bank against the receivable, nothing else.
    const { rows: paid } = await admin.query<{ account: string; side: string }>(
      `select l.account, l.side from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.tenant_id = $1 and l.amount_cents = 4480 and e.document_id is distinct from $2
        order by l.position`,
      [north.id, second.id],
    )

    expect(paid).toEqual([
      { account: '1200', side: 'debit' },
      { account: '1400', side: 'credit' },
    ])

    // The second Mahnung asks for the interest since the first one only: the
    // first asked for it up to its date, and that claim is paid.
    on('2026-10-23')

    const third = await remind(north, [issued.id])

    expect(third.content?.dunning).toMatchObject({
      levelPosition: 3,
      feeCents: 0,
      interestCents: 480,
      flatSumCents: 0,
      openCents: 119_000 + 480,
    })
    expect(third.content?.dunning?.invoices[0]).toMatchObject({
      defaultSince: '2026-09-25',
      interestDays: 14,
    })

    // Past the last level, nothing more is proposed.
    on('2026-11-30')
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

  it('changes nothing for whoever lacks the right to', async () => {
    const east = await business('Elektro Ost GmbH')
    const someone = await customer(east)

    on('2026-09-05')

    const issued = await invoice(east, someone)

    on('2026-09-25')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', east.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }
    const identity = (rights: readonly string[]) =>
      JSON.stringify({ userId: 'ida', tenantId: east.id, roles: ['office'], rights })
    const reading = identity(['payment.read', 'document.read', 'document.write'])
    const writing = identity(['document.read', 'document.write'])
    const paying = identity(['payment.read', 'payment.write'])

    // A hold and the way of a customer are payments.
    await http()
      .put(`/dunning/holds/${issued.id}`)
      .set('x-test-identity', reading)
      .send({ reason: 'Reklamation' })
      .expect(403)
    await http()
      .put(`/dunning/customers/${someone}`)
      .set('x-test-identity', reading)
      .send({ mode: 'none' })
      .expect(403)
    // Automatically the server issues: only for whoever may issue.
    const notIssuing = identity([
      'payment.read',
      'payment.write',
      'document.read',
      'document.write',
    ])

    await http()
      .put(`/dunning/customers/${someone}`)
      .set('x-test-identity', notIssuing)
      .send({ mode: 'automatic' })
      .expect(403)
    await http()
      .put(`/dunning/customers/${someone}`)
      .set('x-test-identity', notIssuing)
      .send({ mode: 'none' })
      .expect(200)
    await http()
      .put(`/dunning/customers/${someone}`)
      .set('x-test-identity', notIssuing)
      .send({ mode: 'proposed' })
      .expect(200)
    // A reminder is a document, which states what is open.
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', paying)
      .send({ invoiceIds: [issued.id] })
      .expect(403)
    await http()
      .patch(`/dunning/notices/${draft.id}`)
      .set('x-test-identity', writing)
      .send({ text: 'Bitte zahlen.' })
      .expect(403)
    // Nor is the draft printed for whoever may not read payments: it says what
    // is open of the invoices.
    const printed = await http()
      .get(`/documents/${draft.id}/pdf`)
      .set('x-test-identity', identity(['document.read']))
      .expect(403)

    expect((printed.body as { message: string }).message).toMatch(/Entwurf einer Mahnung/u)

    // The levels are the owner's.
    await http()
      .put('/dunning/levels')
      .set('x-test-identity', east.office)
      .send({ levels: [] })
      .expect(403)

    expect((await proposals(east)).held).toEqual([])
    expect(
      (
        await http()
          .get(`/dunning/notices/${draft.id}`)
          .set('x-test-identity', east.office)
          .expect(200)
      ).body,
    ).toMatchObject({ text: expect.stringContaining('Sicher ist es Ihnen entgangen') })
  })

  it('keeps the levels before where the new ones cannot be used', async () => {
    const south = await business('Elektro Südwest GmbH')
    const owner = as(south.id, 'owner')
    const before = (await http().get('/dunning/levels').set('x-test-identity', owner).expect(200))
      .body as unknown

    for (const levels of [
      [],
      [{ name: ' ', afterDays: 5, termDays: 7, feeConsumerCents: 0 }],
      [{ name: 'Mahnung', afterDays: 5, termDays: 0, feeConsumerCents: 0 }],
      [{ name: 'Mahnung', afterDays: 5, termDays: 7, feeConsumerCents: -1 }],
      [null],
    ]) {
      await http().put('/dunning/levels').set('x-test-identity', owner).send({ levels }).expect(422)
    }

    expect(
      (await http().get('/dunning/levels').set('x-test-identity', owner).expect(200)).body,
    ).toEqual(before)
  })

  it('lets the standard words follow the level, and keeps words the office wrote', async () => {
    const west = await business('Elektro Westfalen GmbH')
    const someone = await customer(west)

    on('2026-09-05')

    const issued = await invoice(west, someone)

    on('2026-09-25')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', west.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }
    const textOf = async () =>
      (
        (await http().get(`/dunning/notices/${draft.id}`).set('x-test-identity', west.office))
          .body as { text: string }
      ).text
    const change = (values: object) =>
      http()
        .patch(`/dunning/notices/${draft.id}`)
        .set('x-test-identity', west.office)
        .send(values)
        .expect(200)

    // The form sends the words it shows along with the level.
    const { body: answer } = await change({ levelPosition: 2, text: await textOf() })

    expect(await textOf()).toMatch(/^Leider konnten wir/u)
    expect(answer).toEqual({ id: draft.id, text: await textOf() })

    await change({ text: 'Bitte zahlen Sie bis zum genannten Tag.' })
    await change({ levelPosition: 1, text: 'Bitte zahlen Sie bis zum genannten Tag.' })
    expect(await textOf()).toBe('Bitte zahlen Sie bis zum genannten Tag.')

    // Deleted, the draft is gone for the Mahnwesen too.
    await http().delete(`/documents/${draft.id}`).set('x-test-identity', west.office).expect(200)
    await http().get(`/dunning/notices/${draft.id}`).set('x-test-identity', west.office).expect(404)
    await http()
      .patch(`/dunning/notices/${draft.id}`)
      .set('x-test-identity', west.office)
      .send({ text: 'Bitte zahlen.' })
      .expect(404)
  })

  it('issues no reminder of an invoice paid since its draft', async () => {
    const east = await business('Elektro Ostsee GmbH')
    const someone = await customer(east)

    on('2026-09-05')

    const issued = await invoice(east, someone)

    on('2026-09-25')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', east.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    await http()
      .post(`/documents/${issued.id}/payments`)
      .set('x-test-identity', east.office)
      .send({ amountCents: 119_000, receivedOn: '2026-09-25' })
      .expect(201)

    const refused = await http()
      .post(`/documents/${draft.id}/issue`)
      .set('x-test-identity', east.office)
      .send({})
      .expect(422)

    expect((refused.body as { message: string }).message).toMatch(/nicht mehr offen/u)
  })

  it('keeps the head of a reminder out of the route of documents', async () => {
    const north = await business('Elektro Nordkap GmbH')
    const someone = await customer(north)

    on('2026-09-05')

    const issued = await invoice(north, someone)

    on('2026-09-25')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', north.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    // The date would move the day to pay along at issuing, the texts are
    // printed and not shown on the screen of a reminder.
    for (const change of [
      { documentDate: '2026-01-01' },
      { closingText: 'Zahlung bitte bar an den Monteur.' },
      { subject: 'Rechnung' },
      { paymentTermDays: 60 },
    ]) {
      await http()
        .patch(`/documents/${draft.id}`)
        .set('x-test-identity', north.office)
        .send(change)
        .expect(409)
    }

    // Issued on a later day, it is dated then all the same.
    on('2026-09-26')
    expect(
      (
        await http()
          .post(`/documents/${draft.id}/issue`)
          .set('x-test-identity', north.office)
          .send({})
          .expect(201)
      ).body,
    ).toMatchObject({ documentDate: '2026-09-26' })
  })

  it('issues no reminder a hold overtook, and writes one draft at a time', async () => {
    const west = await business('Elektro Westküste GmbH')
    const someone = await customer(west)

    on('2026-09-05')

    const held = await invoice(west, someone)
    const twice = await invoice(west, someone)

    on('2026-09-25')

    const draft = async (invoiceId: string) =>
      (
        (
          await http()
            .post('/dunning/notices')
            .set('x-test-identity', west.office)
            .send({ invoiceIds: [invoiceId] })
            .expect(201)
        ).body as { id: string }
      ).id
    const issue = (id: string) =>
      http().post(`/documents/${id}/issue`).set('x-test-identity', west.office).send({})

    // Held back after its draft was written.
    const first = await draft(held.id)

    await http()
      .put(`/dunning/holds/${held.id}`)
      .set('x-test-identity', west.office)
      .send({ reason: 'Reklamation' })
      .expect(200)
    expect(((await issue(first).expect(422)).body as { message: string }).message).toMatch(
      /Mahnsperre/u,
    )

    // One draft at a time: the proposal opens it, a second is refused.
    const one = await draft(twice.id)

    expect((await proposals(west)).proposed).toMatchObject([
      { invoice: { documentId: twice.id }, draftId: one },
    ])

    const second = await http()
      .post('/dunning/notices')
      .set('x-test-identity', west.office)
      .send({ invoiceIds: [twice.id] })
      .expect(422)

    expect((second.body as { message: string }).message).toMatch(/schon den Entwurf/u)
  })

  it('shows the tax adviser a reminder once it is out, and not its draft (#326)', async () => {
    const west = await business('Elektro Westpfalz GmbH')

    on('2026-09-05')

    const someone = await customer(west)
    const overdue = await invoice(west, someone)

    on('2026-09-25')

    const { id } = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', west.office)
        .send({ invoiceIds: [overdue.id] })
        .expect(201)
    ).body as { id: string }
    const read = (role: 'office' | 'bookkeeping' | 'tax_adviser') =>
      http().get(`/dunning/notices/${id}`).set('x-test-identity', as(west.id, role))

    await read('tax_adviser').expect(404)
    await read('bookkeeping').expect(200)
    await read('office').expect(200)
    await http()
      .post(`/documents/${id}/issue`)
      .set('x-test-identity', west.office)
      .send({})
      .expect(201)
    await read('tax_adviser').expect(200)

    // Its text may name the customer, who is restricted since.
    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on)
         values ('${west.id}', '${someone}', '2026-09-25', 'email', 'restricted', now(), '2026-10-25');
       commit;`,
    )
    await read('tax_adviser').expect(404)
    await read('office').expect(200)
  })

  it('asks a consumer for the fee only once the default began', async () => {
    const south = await business('Elektro Südpfalz GmbH')
    const someone = await customer(south, false)
    const owner = as(south.id, 'owner')
    const level = (name: string, afterDays: number) => ({
      name,
      afterDays,
      termDays: 7,
      feeConsumerCents: 250,
    })

    await http()
      .put('/dunning/levels')
      .set('x-test-identity', owner)
      .send({ levels: [level('Zahlungserinnerung', 5), level('1. Mahnung', 14)] })
      .expect(200)

    on('2026-09-05')

    const issued = await invoice(south, someone)

    on('2026-09-25')

    // The reminder that brings the default about costs nothing.
    expect((await remind(south, [issued.id])).content?.dunning).toMatchObject({
      feeCents: 0,
      flatSumCents: 0,
    })

    on('2026-10-09')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', south.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }
    const feeOfDraft = async () =>
      (
        (await http().get(`/dunning/notices/${draft.id}`).set('x-test-identity', south.office))
          .body as { figures: { feeCents: number } }
      ).figures.feeCents

    expect(await feeOfDraft()).toBe(250)

    // The levels renumbered: another level at its position lends it no fee.
    await http()
      .put('/dunning/levels')
      .set('x-test-identity', owner)
      .send({
        levels: [
          level('Zahlungserinnerung', 5),
          { ...level('Letzte Mahnung', 14), feeConsumerCents: 500 },
        ],
      })
      .expect(200)
    expect(await feeOfDraft()).toBe(0)
  })

  it('names the level a reminder reached as the reminder did, and takes calendar days only', async () => {
    const east = await business('Elektro Ostfriesland GmbH')
    const someone = await customer(east)
    const owner = as(east.id, 'owner')

    on('2026-09-05')

    const issued = await invoice(east, someone)

    on('2026-09-25')

    const first = await remind(east, [issued.id])

    // Renamed since: the proposal still says what the customer got.
    await http()
      .put('/dunning/levels')
      .set('x-test-identity', owner)
      .send({
        levels: [
          { name: 'Erinnerung', afterDays: 5, termDays: 7, feeConsumerCents: 0 },
          { name: '1. Mahnung', afterDays: 14, termDays: 7, feeConsumerCents: 0 },
        ],
      })
      .expect(200)

    on('2026-10-09')
    expect((await proposals(east)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, reachedName: 'Zahlungserinnerung' },
    ])
    expect(first.number).toBe('MA-2026-0001')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', east.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    await http()
      .patch(`/dunning/notices/${draft.id}`)
      .set('x-test-identity', east.office)
      .send({ payUntil: '2026-11-31' })
      .expect(422)
    await http()
      .patch(`/dunning/notices/${draft.id}`)
      .set('x-test-identity', east.office)
      .send({ payUntil: '2026-13-01' })
      .expect(422)
  })

  it('proposes all the same while the base rate of a half year is not known yet', async () => {
    const west = await business('Elektro Westerwald GmbH')

    // From 2027 on an invoice to a business is an e-invoice, and that one asks for the VAT number.
    await admin.query('update letterheads set vat_id = $2 where tenant_id = $1', [
      west.id,
      'DE123456788',
    ])

    const someone = await customer(west)

    // The day comes out of the package: every new rate the Bundesbank sets moves its end.
    const lastKnown = shippedRules
      .all()
      .filter((entry) => entry.key === 'base_rate.value')
      .map((entry) => entry.validUntil)
      .filter((until): until is IsoDate => until !== null)
      .sort()
      .at(-1) as IsoDate
    const invoiced = addDays(lastKnown, -56)

    on(invoiced)

    const created = await http()
      .post('/documents')
      .set('x-test-identity', west.office)
      .send({
        customerId: someone,
        kind: 'final_invoice',
        documentDate: invoiced,
        serviceFrom: addDays(invoiced, -4),
        serviceUntil: addDays(invoiced, -1),
        paymentTermDays: 14,
      })
      .expect(201)
    const id = (created.body as { id: string }).id

    await http()
      .post(`/documents/${id}/lines`)
      .set('x-test-identity', west.office)
      .send({
        designation: 'Zählerschrank',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 100_000,
      })
      .expect(201)
    await http()
      .post(`/documents/${id}/issue`)
      .set('x-test-identity', west.office)
      .send({})
      .expect(201)

    on(addDays(lastKnown, -36))
    await remind(west, [id])

    // The interest from here on needs the base rate of the next half year.
    on(addDays(lastKnown, 8))
    expect((await proposals(west)).proposed).toMatchObject([
      { invoice: { documentId: id }, level: { position: 2 }, claimCents: null },
    ])

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', west.office)
        .send({ invoiceIds: [id] })
        .expect(201)
    ).body as { id: string }

    expect(
      (
        await http()
          .get(`/dunning/notices/${draft.id}`)
          .set('x-test-identity', west.office)
          .expect(200)
      ).body,
    ).toMatchObject({ figures: null })
    await http()
      .post(`/documents/${draft.id}/issue`)
      .set('x-test-identity', west.office)
      .send({})
      .expect(422)
  })

  it('proposes the next level only once the day to pay by of the last one has passed', async () => {
    const north = await business('Elektro Nordheide GmbH')
    const someone = await customer(north)

    await http()
      .put('/dunning/levels')
      .set('x-test-identity', as(north.id, 'owner'))
      .send({
        levels: [
          { name: 'Zahlungserinnerung', afterDays: 5, termDays: 7, feeConsumerCents: 0 },
          { name: '1. Mahnung', afterDays: 0, termDays: 7, feeConsumerCents: 0 },
        ],
      })
      .expect(200)

    on('2026-09-05')

    const issued = await invoice(north, someone)

    on('2026-09-25')
    await remind(north, [issued.id])

    // Asked to pay by 02.10.2026: not before that day has passed.
    on('2026-10-02')
    expect((await proposals(north)).proposed).toEqual([])

    // Nor is one written by hand issued before then.
    const early = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', north.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    await http()
      .post(`/documents/${early.id}/issue`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(422)
    await http().delete(`/documents/${early.id}`).set('x-test-identity', north.office).expect(200)

    on('2026-10-03')
    expect((await proposals(north)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, level: { position: 2 } },
    ])
  })

  it('writes one reminder to one customer', async () => {
    const north = await business('Elektro Nordost GmbH')
    const first = await customer(north)
    const second = await customer(north, false)

    on('2026-09-05')

    const one = await invoice(north, first)
    const other = await invoice(north, second)

    on('2026-09-25')
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', north.office)
      .send({ invoiceIds: [one.id, other.id] })
      .expect(422)
  })

  it('makes a reminder only in the Mahnwesen and keeps its kind, customer and lines (#1259)', async () => {
    const west = await business('Elektro Nordwest GmbH')
    const someone = await customer(west)
    const another = await customer(west)

    on('2026-09-05')

    const issued = await invoice(west, someone)

    on('2026-09-25')

    // Not at the route of documents, which knows no level, term or invoice.
    await http()
      .post('/documents')
      .set('x-test-identity', west.office)
      .send({ customerId: someone, kind: 'dunning_notice', documentDate: '2026-09-25' })
      .expect(409)

    // Nor out of another draft.
    const quote = (
      await http()
        .post('/documents')
        .set('x-test-identity', west.office)
        .send({ customerId: someone, kind: 'quote', documentDate: '2026-09-25' })
        .expect(201)
    ).body as { id: string }

    await http()
      .patch(`/documents/${quote.id}`)
      .set('x-test-identity', west.office)
      .send({ kind: 'dunning_notice' })
      .expect(409)

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', west.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    await http()
      .patch(`/documents/${draft.id}`)
      .set('x-test-identity', west.office)
      .send({ kind: 'final_invoice' })
      .expect(409)
    await http()
      .patch(`/documents/${draft.id}`)
      .set('x-test-identity', west.office)
      .send({ customerId: another })
      .expect(409)
    await http()
      .post(`/documents/${draft.id}/lines`)
      .set('x-test-identity', west.office)
      .send({ designation: 'Porto', quantityMilli: 1000, unit: 'flat_rate', unitPriceCents: 500 })
      .expect(409)

    const { rows } = await admin.query<{ kind: string; customer_id: string; lines: number }>(
      `select d.kind, d.customer_id,
              (select count(*)::int from document_lines l where l.document_id = d.id) as lines
         from documents d where d.tenant_id = $1 order by d.created_at`,
      [west.id],
    )

    expect(rows.map((row) => row.kind)).toEqual(['final_invoice', 'quote', 'dunning_notice'])
    expect(rows[2]).toMatchObject({ customer_id: someone, lines: 0 })

    // Nor do its level, term and invoices move to another document.
    const moved = await database
      .forTenant({ tenantId: west.id }, (tx) =>
        tx.execute(
          sql`update dunning_notices set document_id = ${quote.id} where document_id = ${draft.id}`,
        ),
      )
      .then(
        () => null,
        (error: unknown) =>
          (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code,
      )

    expect(moved).toBe('42501')
  })

  it('writes and issues the reminders of a customer dunned by itself, once, and sends them', async () => {
    const south = await business('Elektro Südost GmbH')
    const automatic = await customer(south)
    const proposedOnly = await customer(south)

    on('2026-09-05')

    const first = await invoice(south, automatic)
    const second = await invoice(south, automatic)
    const held = await invoice(south, automatic)
    const drafted = await invoice(south, automatic)
    const other = await invoice(south, proposedOnly)

    await http()
      .put(`/dunning/customers/${automatic}`)
      .set('x-test-identity', south.office)
      .send({ mode: 'automatic' })
      .expect(200)
    await http()
      .put(`/dunning/holds/${held.id}`)
      .set('x-test-identity', south.office)
      .send({ reason: 'Reklamation' })
      .expect(200)

    on('2026-09-25')

    // The office is at work on one of them already.
    await http()
      .post('/dunning/notices')
      .set('x-test-identity', south.office)
      .send({ invoiceIds: [drafted.id] })
      .expect(201)

    const now = new Date('2026-09-25T06:00:00+02:00')

    // Without an address nothing is written by itself: it would go nowhere.
    expect(await remindByThemselves(database, south.id, now)).toBe(0)
    await admin.query('update customers set email = $1 where id = $2', [
      'buchhaltung@hoffmann.example.de',
      automatic,
    ])

    // The pass of the deadline engine writes it.
    await runDeadlinesOf({ database }, south.id, now)
    // The next pass finds nothing more to do.
    expect(await remindByThemselves(database, south.id, now)).toBe(0)

    const { rows } = await admin.query<{
      number: string | null
      status: string
      issued_by: string | null
      invoices: string[]
    }>(
      `select d.number, d.status, d.issued_by,
              array(select i.invoice_id::text from dunning_notice_invoices i
                     where i.document_id = d.id order by i.invoice_id) as invoices
         from documents d where d.tenant_id = $1 and d.kind = 'dunning_notice'
        order by d.number nulls last`,
      [south.id],
    )

    // One reminder for both invoices at the same level, issued by nobody;
    // beside it the office's draft, untouched.
    expect(rows).toEqual([
      {
        number: 'MA-2026-0001',
        status: 'issued',
        issued_by: null,
        invoices: [first.id, second.id].sort(),
      },
      { number: null, status: 'draft', issued_by: null, invoices: [drafted.id] },
    ])
    // The customer only proposed is still the office's to remind, and so is the
    // invoice whose draft the office has: a draft reaches no level yet.
    expect((await proposals(south)).proposed.map((each) => each.invoice.documentId).sort()).toEqual(
      [drafted.id, other.id].sort(),
    )

    const mails = await remindersToSend(database, south.id, now)

    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({
      kind: 'document',
      request: 'dunning',
      requestedBy: null,
      to: { address: 'buchhaltung@hoffmann.example.de' },
    })

    // Taken back into the office's hands, it does not go out by itself; nor
    // where the office sent it or it waits to go.
    const { rows: sent } = await admin.query<{ id: string }>(
      `select id from documents where tenant_id = $1 and number = 'MA-2026-0001'`,
      [south.id],
    )

    await http()
      .put(`/dunning/customers/${automatic}`)
      .set('x-test-identity', south.office)
      .send({ mode: 'proposed' })
      .expect(200)
    expect(await remindersToSend(database, south.id, now)).toEqual([])
    await http()
      .put(`/dunning/customers/${automatic}`)
      .set('x-test-identity', south.office)
      .send({ mode: 'automatic' })
      .expect(200)
    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name,
                                subject, body, document_id)
         values ($1, 'document', $2, 'Elektro Südost', 'buchhaltung@hoffmann.example.de', 'Hoffmann',
                 'Ihre Mahnung', 'Guten Tag', $3)`,
      [south.id, `document:${sent[0]?.id ?? ''}:by-hand`, sent[0]?.id],
    )
    expect(await remindersToSend(database, south.id, now)).toEqual([])
    await admin.query(`delete from mail_outbox where cause = $1`, [
      `document:${sent[0]?.id ?? ''}:by-hand`,
    ])

    // Fourteen days on, nothing follows a reminder that never went out: it did
    // not reach the customer, and the office sees it among the proposals.
    on('2026-10-09')

    const later = new Date('2026-10-09T06:00:00+02:00')

    expect(await remindByThemselves(database, south.id, later)).toBe(0)
    expect(
      (await proposals(south)).proposed
        .filter((each) => each.lastUnsent)
        .map((each) => each.invoice.documentId)
        .sort(),
    ).toEqual([first.id, second.id].sort())

    // Nor does the office's next reminder take it as received: no default, no
    // interest and no flat sum run from it.
    const byHand = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', south.office)
        .send({ invoiceIds: [first.id] })
        .expect(201)
    ).body as { id: string }
    const figures = (
      (await http().get(`/dunning/notices/${byHand.id}`).set('x-test-identity', south.office))
        .body as {
        figures: {
          interestCents: number
          flatSumCents: number
          invoices: { defaultSince: string | null }[]
        }
      }
    ).figures

    expect(figures).toMatchObject({ interestCents: 0, flatSumCents: 0 })
    expect(figures.invoices[0]?.defaultSince).toBeNull()
    await http().delete(`/documents/${byHand.id}`).set('x-test-identity', south.office).expect(200)

    // Once it went out on its day, the next level is written by itself.
    const { rows: written } = await admin.query<{ id: string }>(
      `select id from documents where tenant_id = $1 and number = 'MA-2026-0001'`,
      [south.id],
    )

    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name,
                                subject, body, document_id, status, sent_at)
         values ($1, 'document', $2, 'Elektro Südost', 'buchhaltung@hoffmann.example.de', 'Hoffmann',
                 'Ihre Mahnung', 'Guten Tag', $3, 'sent', '2026-09-25T08:00:00+02:00')`,
      [south.id, `document:${written[0]?.id ?? ''}:dunning`, written[0]?.id],
    )
    expect(await remindByThemselves(database, south.id, later)).toBe(1)
  })

  it('dates a reminder on the day it is issued and moves its term along, and keeps it then', async () => {
    const north = await business('Elektro Nordsee GmbH')
    const someone = await customer(north)

    on('2026-09-05')

    const issued = await invoice(north, someone)

    on('2026-09-25')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', north.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    // Three days later it goes out: dated that day, with its seven days to pay.
    on('2026-09-28')

    const answer = await http()
      .post(`/documents/${draft.id}/issue`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(201)

    expect(answer.body).toMatchObject({ number: 'MA-2026-0001', documentDate: '2026-09-28' })

    const { rows } = await admin.query<{ content: DocumentContent }>(
      'select content from document_snapshots where document_id = $1',
      [draft.id],
    )

    expect(rows[0]?.content.documentDate).toBe('2026-09-28')
    expect(rows[0]?.content.dunning?.payUntil).toBe('2026-10-05')

    // Issued, it stays as it went out.
    await http()
      .patch(`/dunning/notices/${draft.id}`)
      .set('x-test-identity', north.office)
      .send({ text: 'Bitte zahlen.' })
      .expect(422)
    await expect(
      admin.query('update dunning_notices set text = $1 where document_id = $2', [
        'Bitte zahlen.',
        draft.id,
      ]),
    ).rejects.toMatchObject({ code: 'OG001' })
  })
})

describe('the cancellation of a reminder (#1261)', () => {
  async function levels(of: Business) {
    await http()
      .put('/dunning/levels')
      .set('x-test-identity', as(of.id, 'owner'))
      .send({
        levels: [
          { name: 'Zahlungserinnerung', afterDays: 5, termDays: 7, feeConsumerCents: 0 },
          { name: '1. Mahnung', afterDays: 14, termDays: 7, feeConsumerCents: 0 },
          { name: '2. Mahnung', afterDays: 14, termDays: 7, feeConsumerCents: 0 },
        ],
      })
      .expect(200)
  }

  function cancel(of: Business, id: string) {
    return http().post(`/documents/${id}/cancellation`).set('x-test-identity', of.office).send({})
  }

  async function statusOf(id: string) {
    const { rows } = await admin.query<{ status: string }>(
      'select status from documents where id = $1',
      [id],
    )

    return rows[0]?.status
  }

  it('takes back its claim and its booking, and leaves it out of the Mahnwesen', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    await levels(north)
    on('2026-09-05')

    const issued = await invoice(north, hoffmann)

    on('2026-09-25')
    await remind(north, [issued.id])
    on('2026-10-09')

    const first = await remind(north, [issued.id])

    expect(first.number).toBe('MA-2026-0002')

    on('2026-10-12')

    const answer = await cancel(north, first.id).expect(201)
    const cancellation = answer.body as { id: string; kind: string; number: string }

    // A document of its own, with the next number of the reminders.
    expect(cancellation).toMatchObject({ kind: 'dunning_cancellation', number: 'MA-2026-0003' })
    expect(await statusOf(first.id)).toBe('cancelled')

    const { rows } = await admin.query<{ content: DocumentContent }>(
      'select content from document_snapshots where document_id = $1',
      [cancellation.id],
    )

    expect(rows[0]?.content.corrects).toEqual({
      kind: 'dunning_notice',
      number: 'MA-2026-0002',
      documentDate: '2026-10-09',
    })
    expect(rows[0]?.content.dunning).toMatchObject({
      interestCents: -480,
      flatSumCents: -4_000,
      openCents: -4_480,
    })

    // Its booking reversed: the receivable and the interest income go back.
    expect(await bookingsOf(cancellation.id)).toEqual([
      { account: '1400', side: 'credit', amount_cents: 4_480 },
      { account: '2650', side: 'debit', amount_cents: 4_480 },
    ])

    // Its claim is no open item any more and takes no payment.
    await http()
      .post(`/documents/${first.id}/payments`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 4_480, receivedOn: '2026-10-12' })
      .expect((response) => {
        expect(response.status).toBeGreaterThanOrEqual(400)
      })

    // In the Mahnwesen it counts no more: the reminder before is the last
    // level reached, and the 1. Mahnung is proposed again.
    expect((await proposals(north)).proposed).toMatchObject([
      {
        invoice: { documentId: issued.id },
        level: { position: 2, name: '1. Mahnung' },
        reachedName: 'Zahlungserinnerung',
      },
    ])

    // The screen of the cancellation names the reminder and its figures.
    const shown = await http()
      .get(`/dunning/notices/${cancellation.id}`)
      .set('x-test-identity', north.office)
      .expect(200)

    expect(shown.body).toMatchObject({
      levelName: '1. Mahnung',
      cancels: { number: 'MA-2026-0002', documentDate: '2026-10-09' },
      figures: { openCents: -4_480 },
    })

    // Cancelled once, and not again; nor is the cancellation cancelled.
    await cancel(north, first.id).expect(409)
    await cancel(north, cancellation.id).expect(400)

    // A message written about it before goes out no more: its file is refused
    // when the message is sent.
    await expect(
      app.get(DocumentFiles).forMail({ tenantId: north.id, reason: 'mail' }, first.id, 'pdf'),
    ).rejects.toThrow(cancelledReminderRefusal)
  })

  it('takes back what began the default, so that the next reminder begins it anew', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    await levels(north)
    on('2026-09-05')

    const issued = await invoice(north, hoffmann)

    on('2026-09-25')

    const reminder = await remind(north, [issued.id])

    on('2026-09-26')
    await cancel(north, reminder.id).expect(201)

    // The Zahlungserinnerung is proposed again, and the one written now
    // begins the default: no interest, no flat sum.
    on('2026-10-09')
    expect((await proposals(north)).proposed).toMatchObject([
      { invoice: { documentId: issued.id }, level: { position: 1 }, reachedName: null },
    ])

    const again = await remind(north, [issued.id])

    expect(again.content?.dunning).toMatchObject({
      levelPosition: 1,
      interestCents: 0,
      flatSumCents: 0,
    })
    expect(again.content?.dunning?.invoices[0]).toMatchObject({ defaultSince: null })
  })

  it('waits for a later reminder of its invoices, for its payments, and does not take a draft', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    await levels(north)
    on('2026-09-05')

    const issued = await invoice(north, hoffmann)

    on('2026-09-25')

    const first = await remind(north, [issued.id])

    // A later reminder written as a draft holds the earlier one.
    on('2026-10-09')

    const draft = (
      await http()
        .post('/dunning/notices')
        .set('x-test-identity', north.office)
        .send({ invoiceIds: [issued.id] })
        .expect(201)
    ).body as { id: string }

    expect((await cancel(north, first.id).expect(409)).body).toMatchObject({
      message: expect.stringContaining('Entwurf einer weiteren Mahnung') as unknown,
    })
    // A draft is deleted, not cancelled.
    expect((await cancel(north, draft.id).expect(409)).body).toMatchObject({
      message: expect.stringContaining('gelöscht') as unknown,
    })

    // Issued, it holds the earlier one as well.
    const second = await http()
      .post(`/documents/${draft.id}/issue`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(201)
    const number = (second.body as { number: string }).number

    expect((await cancel(north, first.id).expect(409)).body).toMatchObject({
      message: expect.stringContaining(`Mahnung ${number}`) as unknown,
    })
    expect(await statusOf(first.id)).toBe('issued')

    // A payment on the later one holds it until the payment goes back.
    await http()
      .post(`/documents/${draft.id}/payments`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 4_480, receivedOn: '2026-10-09' })
      .expect(201)
    expect((await cancel(north, draft.id).expect(409)).body).toMatchObject({
      message: expect.stringContaining('Zahlungen erfasst') as unknown,
    })
    expect(await statusOf(draft.id)).toBe('issued')
  })

  it('lets the file of the reminder be kept while it is cancelled', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    await levels(north)
    on('2026-09-05')

    const issued = await invoice(north, hoffmann)

    on('2026-09-25')

    const reminder = await remind(north, [issued.id])

    // The cancellation stopped right after it locked the reminder and its
    // invoices.
    const held = holdQuery((text) =>
      text.includes('from "dunning_notice_invoices" inner join "documents"'),
    )
    const cancelling = Promise.resolve(cancel(north, reminder.id))

    await held.reached

    // Keeping the first file of the reminder checks its foreign key with a
    // key share lock, and that does not wait for the cancellation.
    const keeping = await admin.connect()

    try {
      await keeping.query('begin')
      await keeping.query("set local lock_timeout = '2s'")
      await expect(
        keeping.query('select id from documents where id = $1 for key share', [reminder.id]),
      ).resolves.toBeDefined()
      await keeping.query('rollback')
    } finally {
      keeping.release()
      held.release()
    }

    expect((await cancelling).status).toBe(201)
  })

  it('is made by the route alone, never by hand', async () => {
    const north = await business('Elektro Nord GmbH')
    const hoffmann = await customer(north)

    await expect(
      admin.query(
        `insert into documents (tenant_id, customer_id, kind, document_date)
         values ($1, $2, 'dunning_cancellation', '2026-10-12')`,
        [north.id, hoffmann],
      ),
    ).rejects.toThrow('Ein Storno einer Mahnung entsteht nur aus der Mahnung')

    // Nor at the route of documents, as a new one or out of a draft.
    const sent = await http()
      .post('/documents')
      .set('x-test-identity', north.office)
      .send({ customerId: hoffmann, kind: 'dunning_cancellation', documentDate: '2026-10-12' })
      .expect(409)

    expect((sent.body as { message: string }).message).toContain('nie von Hand')

    const quote = (
      await http()
        .post('/documents')
        .set('x-test-identity', north.office)
        .send({ customerId: hoffmann, kind: 'quote', documentDate: '2026-10-12' })
        .expect(201)
    ).body as { id: string }

    await http()
      .patch(`/documents/${quote.id}`)
      .set('x-test-identity', north.office)
      .send({ kind: 'dunning_cancellation' })
      .expect(409)

    // Nor through the sync of a device: a conflict about that one operation.
    const pushed = await http()
      .post('/sync')
      .set('x-test-identity', north.office)
      .send({
        deviceId: 'office-desk',
        operations: [
          {
            id: newId<'operation'>(),
            entity: 'documents',
            recordId: newId<'document'>(),
            kind: 'create',
            baseVersion: null,
            patches: Object.entries({
              customerId: hoffmann,
              kind: 'dunning_cancellation',
              documentDate: '2026-10-12',
            }).map(([field, to]) => ({ field, from: null, to })),
            recordedAt: new Date().toISOString(),
          },
        ],
      })
      .expect(201)

    expect((pushed.body as { receipts: { outcome: string; reason: string }[] }).receipts).toEqual([
      expect.objectContaining({ outcome: 'conflict', reason: 'set_by_server' }),
    ])
  })
})
