import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addDays, type DocumentContent, type IsoDate, type TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The payment terms of a customer and the cash discount (#329), from the
 * customer to the frozen invoice and the payment that takes the discount.
 *
 * A customer's own term sits between the business's setting and a
 * document's own; a discount comes from the document or else its customer,
 * is printed with its last day and amount on an invoice, and a payment that
 * comes in time and settles the invoice with it takes it. The discount books
 * as a lessening of the revenue with the tax on it, inside the booking of its
 * allocation, and goes with the payment when that is reversed.
 */

let admin: Pool
let database: Database
let app: INestApplication

const today = todayInGermany()
// A day well before the last day of any discount here, for an invoice issued then.
const monthAgo = addDays(today, -30)

interface Business {
  readonly id: TenantId
  readonly office: string
}

interface Discount {
  readonly hundredths: number
  readonly days: number
  readonly until: string | null
  readonly amountCents: number | null
  readonly payableCents: number | null
}

interface Term {
  readonly days: number
  readonly dueOn: string | null
  readonly cashDiscounts: readonly Discount[]
}

interface Entry {
  readonly text: string
  readonly reverses_id: string | null
  readonly lines: readonly { account: string; side: string; amount_cents: number }[]
}

function http() {
  return request(app.getHttpServer())
}

async function business(
  name: string,
  setup: { cash?: boolean; withoutChart?: boolean } = {},
): Promise<Business> {
  const id = newId<'tenant'>() as TenantId

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)

  if (!setup.withoutChart) {
    await chooseChart(id)
  }

  if (setup.cash) {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', as(id, 'owner'))
      .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
      .expect(201)
  }

  return { id, office: as(id, 'office') }
}

async function chooseChart(id: string): Promise<void> {
  await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [id, 'skr03'])
}

async function customer(of: Business, terms: Record<string, unknown> = {}) {
  const created = await http()
    .post('/customers')
    .set('x-test-identity', of.office)
    .send({ kind: 'private', name: 'Familie Berg', ...invoiceable, ...terms })
    .expect(201)

  return (created.body as { id: string }).id
}

/** A draft with one line of 1.000,00 € net, 1.190,00 € gross. */
async function draft(of: Business, customerId: string, fields: Record<string, unknown> = {}) {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', of.office)
    .send({
      customerId,
      kind: 'final_invoice',
      documentDate: today,
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
      ...fields,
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

  return id
}

async function issue(of: Business, documentId: string) {
  return (
    await http()
      .post(`/documents/${documentId}/issue`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(201)
  ).body as { id: string; number: string; documentDate: string }
}

async function frozenTerm(documentId: string): Promise<Term | null> {
  const { rows } = await admin.query<{ content: { paymentTerm: Term | null } }>(
    'select content from document_snapshots where document_id = $1',
    [documentId],
  )

  return rows[0]?.content.paymentTerm ?? null
}

async function bookingsOfPayment(paymentId: string): Promise<Entry[]> {
  const { rows } = await admin.query<{ id: string; text: string; reverses_id: string | null }>(
    'select id, text, reverses_id from journal_entries where payment_id = $1 order by year, number',
    [paymentId],
  )
  const entries: Entry[] = []

  for (const row of rows) {
    const lines = await admin.query<Entry['lines'][number]>(
      'select account, side, amount_cents::int from journal_lines where entry_id = $1 order by position',
      [row.id],
    )

    entries.push({ text: row.text, reverses_id: row.reverses_id, lines: lines.rows })
  }

  return entries
}

async function balanceOf(of: Business, account: string): Promise<number> {
  const { rows } = await admin.query<{ balance: string }>(
    `select coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end), 0) as balance
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = $1 and l.account = $2`,
    [of.id, account],
  )

  return Number(rows[0]?.balance ?? 0)
}

function pay(
  of: Business,
  customerId: string,
  body: {
    amountCents: number
    receivedOn?: string
    shares: { documentId: string; amountCents: number; discountCents?: number }[]
  },
) {
  return http()
    .post('/payments')
    .set('x-test-identity', of.office)
    .send({ customerId, receivedOn: today, ...body })
}

async function openOf(of: Business, documentId: string): Promise<number> {
  const answer = await http()
    .get('/payments/open-items')
    .set('x-test-identity', of.office)
    .expect(200)

  return (
    (answer.body as { invoices: { documentId: string; openCents: number }[] }).invoices.find(
      (invoice) => invoice.documentId === documentId,
    )?.openCents ?? 0
  )
}

/** What the list of open items shows as come in for an invoice: money, no discount. */
async function receivedOf(of: Business, documentId: string): Promise<number> {
  const answer = await http()
    .get('/payments/open-items')
    .set('x-test-identity', of.office)
    .expect(200)

  return (
    (answer.body as { invoices: { documentId: string; receivedCents: number }[] }).invoices.find(
      (invoice) => invoice.documentId === documentId,
    )?.receivedCents ?? 0
  )
}

/** The discount the list of open items offers on an invoice, or null. */
async function offerOf(of: Business, documentId: string): Promise<unknown> {
  const answer = await http()
    .get('/payments/open-items')
    .set('x-test-identity', of.office)
    .expect(200)
  const listed = (
    answer.body as { invoices: { documentId: string; cashDiscount: unknown }[] }
  ).invoices.find((invoice) => invoice.documentId === documentId)

  return listed === undefined ? 'not listed' : listed.cashDiscount
}

/**
 * Sets the taxation kept with the booking of a document past its seal, which
 * no booking does (#1230). In one transaction: the trigger is off only for
 * this change, and no other connection sees it off.
 */
async function rewriteKept(documentId: string, value: boolean | null): Promise<void> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query('alter table journal_entries disable trigger journal_entries_sealed_once')
    await client.query('update journal_entries set cash_accounting = $2 where document_id = $1', [
      documentId,
      value,
    ])
    await client.query('alter table journal_entries enable trigger journal_entries_sealed_once')
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

let north: Business
let east: Business

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  // Accrual accounting in the north, cash accounting in the east, both SKR03.
  north = await business('Elektro Nord GmbH')
  east = await business('Elektro Ost GmbH', { cash: true })
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the payment term of a customer (#329)', () => {
  it('takes the place of the business’s, and a document’s own takes the place of the customer’s', async () => {
    const thirty = await customer(north, { paymentTermDays: 30 })
    const own = await draft(north, thirty)
    const shorter = await draft(north, thirty, { paymentTermDays: 10 })

    await issue(north, own)
    await issue(north, shorter)

    expect((await frozenTerm(own))?.days).toBe(30)
    expect((await frozenTerm(shorter))?.days).toBe(10)
    // Without one of its own, the business's default.
    const plain = await draft(north, await customer(north))

    await issue(north, plain)
    expect((await frozenTerm(plain))?.days).toBe(14)
  })
})

describe('the cash discount on a document (#329)', () => {
  it('comes from the customer, with its last day, its amount and what is left to pay', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)
    const { documentDate } = await issue(north, invoice)

    expect(await frozenTerm(invoice)).toEqual({
      days: 14,
      dueOn: addDays(documentDate as IsoDate, 14),
      cashDiscounts: [
        {
          hundredths: 200,
          days: 10,
          until: addDays(documentDate as IsoDate, 10),
          amountCents: 2_380,
          payableCents: 116_620,
        },
      ],
    })
  })

  it('is the document’s own when it has one, and none when it says zero', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const own = await draft(north, discounted, { cashDiscountHundredths: 300, cashDiscountDays: 7 })
    const none = await draft(north, discounted, { cashDiscountHundredths: 0, cashDiscountDays: 0 })

    await issue(north, own)
    await issue(north, none)

    expect((await frozenTerm(own))?.cashDiscounts).toMatchObject([
      { hundredths: 300, days: 7, amountCents: 3_570 },
    ])
    expect((await frozenTerm(none))?.cashDiscounts).toEqual([])
  })

  it('is left off when it ends after the due day, and not taken from the customer on a progress invoice', async () => {
    const long = await customer(north, {
      paymentTermDays: 7,
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })
    const tooLong = await draft(north, long)
    const progress = await draft(
      north,
      await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 }),
      { kind: 'progress_invoice' },
    )

    await issue(north, tooLong)
    await issue(north, progress)

    expect((await frozenTerm(tooLong))?.cashDiscounts).toEqual([])
    expect((await frozenTerm(progress))?.cashDiscounts).toEqual([])
  })

  it('goes from a quote to the invoice made out of it when the quote had its own', async () => {
    const plain = await customer(north)
    const quote = await draft(north, plain, {
      kind: 'quote',
      cashDiscountHundredths: 250,
      cashDiscountDays: 8,
    })

    await issue(north, quote)
    expect((await frozenTerm(quote))?.cashDiscounts).toEqual([
      { hundredths: 250, days: 8, until: null, amountCents: null, payableCents: null },
    ])

    const successor = await http()
      .post(`/documents/${quote}/successors`)
      .set('x-test-identity', north.office)
      .send({ kind: 'final_invoice', documentDate: today })
      .expect(201)

    expect(successor.body).toMatchObject({ cashDiscountHundredths: 250, cashDiscountDays: 8 })
  })
})

describe('a cash discount somebody enters (#329)', () => {
  it('is refused at the customer when it is half, zero or out of range', async () => {
    const id = await customer(north)
    const patch = (fields: Record<string, unknown>) =>
      http().patch(`/customers/${id}`).set('x-test-identity', north.office).send(fields)

    expect(
      ((await patch({ cashDiscountHundredths: 200 }).expect(422)).body as { message: string })
        .message,
    ).toBe('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.')
    expect(
      (
        (await patch({ cashDiscountHundredths: 0, cashDiscountDays: 0 }).expect(422)).body as {
          message: string
        }
      ).message,
    ).toBe('Ein Kunde ohne Skonto hat beide Felder leer.')
    expect(
      ((await patch({ paymentTermDays: 400 }).expect(422)).body as { message: string }).message,
    ).toBe('Das Zahlungsziel liegt zwischen 0 und 365 Tagen, 0 heißt sofort zahlbar.')

    // Both together, then one of them against the one stored.
    await patch({ cashDiscountHundredths: 200, cashDiscountDays: 10 }).expect(200)
    await patch({ cashDiscountDays: 12 }).expect(200)
    expect(
      ((await patch({ cashDiscountDays: null }).expect(422)).body as { message: string }).message,
    ).toBe('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.')
    await patch({ cashDiscountHundredths: null, cashDiscountDays: null }).expect(200)
  })

  it('is refused at a document by its route and by the sync', async () => {
    const id = await draft(north, await customer(north))

    expect(
      (
        (
          await http()
            .patch(`/documents/${id}`)
            .set('x-test-identity', north.office)
            .send({ cashDiscountHundredths: 3000, cashDiscountDays: 10 })
            .expect(400)
        ).body as { message: string }
      ).message,
    ).toBe('Das Skonto liegt über 0 und höchstens bei 20 %.')

    // Half the pair set to null beside the other kept is half a discount, as
    // the sync has it, said by the route and not first by the database (#1232).
    await http()
      .patch(`/documents/${id}`)
      .set('x-test-identity', north.office)
      .send({ cashDiscountHundredths: 200, cashDiscountDays: 10 })
      .expect(200)

    for (const half of [{ cashDiscountHundredths: null }, { cashDiscountDays: null }]) {
      expect(
        (
          (
            await http()
              .patch(`/documents/${id}`)
              .set('x-test-identity', north.office)
              .send(half)
              .expect(400)
          ).body as { message: string }
        ).message,
      ).toBe('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.')
    }

    // One half beside the other kept is a whole pair, and goes through.
    await http()
      .patch(`/documents/${id}`)
      .set('x-test-identity', north.office)
      .send({ cashDiscountDays: 12 })
      .expect(200)
    expect(
      (
        await admin.query<{ hundredths: number; days: number }>(
          'select cash_discount_hundredths as hundredths, cash_discount_days as days from documents where id = $1',
          [id],
        )
      ).rows,
    ).toEqual([{ hundredths: 200, days: 12 }])

    // Both cleared together is no discount of its own.
    await http()
      .patch(`/documents/${id}`)
      .set('x-test-identity', north.office)
      .send({ cashDiscountHundredths: null, cashDiscountDays: null })
      .expect(200)

    const operation = (...changes: readonly (readonly [string, unknown, unknown?])[]) => ({
      id: newId<'operation'>(),
      entity: 'documents',
      recordId: id,
      kind: 'update',
      baseVersion: null,
      patches: changes.map(([field, to, from = null]) => ({ field, from, to })),
      recordedAt: new Date().toISOString(),
    })
    const sync = (operations: unknown[]) =>
      http()
        .post('/sync')
        .set('x-test-identity', north.office)
        .send({ deviceId: 'office-desktop', operations })

    // One of the two against an empty other is half a discount.
    expect(
      (
        (await sync([operation(['cashDiscountHundredths', 200])]).expect(400)).body as {
          message: string
        }
      ).message,
    ).toBe('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.')

    const both = await sync([
      operation(['cashDiscountHundredths', 200], ['cashDiscountDays', 10]),
    ]).expect(201)

    expect(
      (both.body as { receipts: { outcome: string }[] }).receipts.map((one) => one.outcome),
    ).toEqual(['applied'])
    expect(
      (
        (await sync([operation(['cashDiscountDays', 999, 10])]).expect(400)).body as {
          message: string
        }
      ).message,
    ).toBe('Die Skontofrist liegt zwischen einem Tag und 365 Tagen.')
  })
})

describe('a cash discount on a progress invoice (#1226)', () => {
  /**
   * A progress invoice of 1.190,00 € with 2 % agreed on it, paid with the
   * discount today, and a final invoice over it and 1.000,00 € net more. The
   * work was done before the payment, or on its day.
   */
  async function finalAfterDiscount(paid: 'after' | 'byWork' | 'split') {
    const plain = await customer(north)
    const progress = await draft(north, plain, {
      kind: 'progress_invoice',
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })
    const { number } = await issue(north, progress)

    // Agreed on the progress invoice itself: offered, 2 % of 1.190,00 €.
    expect((await frozenTerm(progress))?.cashDiscounts).toMatchObject([
      { hundredths: 200, days: 10, amountCents: 2_380 },
    ])

    const payments: string[] = []

    if (paid === 'split') {
      // Half of it yesterday, the day of the work, without a discount.
      const first = await pay(north, plain, {
        amountCents: 59_500,
        receivedOn: addDays(today, -1),
        shares: [{ documentId: progress, amountCents: 59_500 }],
      }).expect(201)
      const firstId = (first.body as { payment: { id: string } }).payment.id

      payments.push(firstId)
    }

    const rest = await pay(north, plain, {
      amountCents: paid === 'split' ? 57_120 : 116_620,
      shares: [
        {
          documentId: progress,
          amountCents: paid === 'split' ? 57_120 : 116_620,
          discountCents: 2_380,
        },
      ],
    }).expect(201)

    payments.push((rest.body as { payment: { id: string } }).payment.id)

    expect(await openOf(north, progress)).toBe(0)

    const final = (
      (
        await http()
          .post(`/documents/${progress}/successors`)
          .set('x-test-identity', north.office)
          .send({ kind: 'final_invoice', documentDate: today })
          .expect(201)
      ).body as { id: string }
    ).id

    await http()
      .post(`/documents/${final}/lines`)
      .set('x-test-identity', north.office)
      .send({
        designation: 'Zählerschrank anschließen',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 100_000,
      })
      .expect(201)

    if (paid !== 'after') {
      await admin.query(
        'update documents set service_from = $2, service_until = $2 where id = $1',
        [final, paid === 'byWork' ? today : addDays(today, -1)],
      )
    }

    await http()
      .post(`/documents/${final}/issue`)
      .set('x-test-identity', north.office)
      .send({ received: { [number]: 116_620 }, discounted: { [number]: 2_380 } })
      .expect(201)

    const { rows } = await admin.query<{ content: DocumentContent }>(
      'select content from document_snapshots where document_id = $1',
      [final],
    )
    const content = rows[0]?.content

    const { rows: sums } = await admin.query<{ account: string; cents: string }>(
      `select l.account, sum(case when l.side = 'credit' then l.amount_cents else -l.amount_cents end)::text as cents
         from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.document_id = any($1) or e.payment_id = any($2)
        group by l.account`,
      [[progress, final], payments],
    )
    const balanceOf = (account: string) =>
      Number(sums.find((row) => row.account === account)?.cents ?? 0)

    return { content, balanceOf }
  }

  it('is confirmed before the final invoice is issued, beside what came in (#1254)', async () => {
    const plain = await customer(north)
    const progress = await draft(north, plain, {
      kind: 'progress_invoice',
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })
    const { number } = await issue(north, progress)

    await pay(north, plain, {
      amountCents: 116_620,
      shares: [{ documentId: progress, amountCents: 116_620, discountCents: 2_380 }],
    }).expect(201)

    const final = (
      (
        await http()
          .post(`/documents/${progress}/successors`)
          .set('x-test-identity', north.office)
          .send({ kind: 'final_invoice', documentDate: today })
          .expect(201)
      ).body as { id: string }
    ).id
    const issuing = (body: object) =>
      http().post(`/documents/${final}/issue`).set('x-test-identity', north.office).send(body)

    // The same amount received, and no discount confirmed or another one:
    // what goes out would not be what the office checked.
    await issuing({ received: { [number]: 116_620 } }).expect(409)
    await issuing({ received: { [number]: 116_620 }, discounted: { [number]: 2_000 } }).expect(409)
    await issuing({ received: { [number]: 116_620 }, discounted: { [number]: 2_380 } }).expect(201)
  })

  it('is offered where agreed on it, and a final invoice takes it off beside what came in', async () => {
    const { content } = await finalAfterDiscount('after')
    const deduction = content?.deductions[0]

    // What came in and the discount granted beside it: together the 1.190,00 €
    // the progress invoice billed, so the customer does not pay the discount after all.
    expect(deduction?.received?.grossCents).toBe(116_620)
    expect(deduction?.discounted).toMatchObject({
      netCents: 2_000,
      taxCents: 380,
      grossCents: 2_380,
    })
    expect((content?.totals.grossCents ?? 0) - (content?.billed.grossCents ?? 0)).toBe(119_000)
  })

  // A progress invoice keeps its tax as not due until paid, so the discount
  // takes it off there. Nothing stays on the account of tax not due, the tax
  // due is the tax of the whole work less the tax of the discount, the revenue
  // the work less the discount, and the receivable what the final invoice asks for.
  it.each([
    ['after the work, whose booking the final invoice reverses', 'after'],
    ['by the day of the work, whose booking stays', 'byWork'],
    ['half by the day of the work and the rest after it with the discount', 'split'],
  ] as const)('is booked once, paid %s', async (_, paid) => {
    const { content, balanceOf } = await finalAfterDiscount(paid)

    expect(balanceOf('1766')).toBe(0)
    expect(balanceOf('1776')).toBe((content?.totals.taxCents ?? 0) - 380)
    expect(balanceOf('8400')).toBe((content?.totals.netCents ?? 0) - 2_000)
    expect(-balanceOf('1400')).toBe(content?.billed.grossCents)
  })
})

describe('a payment that takes the cash discount (#329)', () => {
  it('settles the invoice and books the discount off revenue and tax due, inside its allocation', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)
    const { number } = await issue(north, invoice)
    const answer = await pay(north, discounted, {
      amountCents: 116_620,
      shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
    }).expect(201)
    const paymentId = (answer.body as { payment: { id: string } }).payment.id

    expect(await openOf(north, invoice)).toBe(0)
    expect(await bookingsOfPayment(paymentId)).toEqual([
      {
        text: `Zahlung ${number}`,
        reverses_id: null,
        lines: [
          { account: '1200', side: 'debit', amount_cents: 116_620 },
          { account: '1400', side: 'credit', amount_cents: 116_620 },
        ],
      },
      {
        text: `Zahlung ${number} mit Skonto`,
        reverses_id: null,
        lines: [
          { account: '1400', side: 'credit', amount_cents: 2_380 },
          { account: '8400', side: 'debit', amount_cents: 2_000 },
          { account: '1776', side: 'debit', amount_cents: 380 },
        ],
      },
    ])

    const card = (
      await http()
        .get(`/documents/${invoice}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { payments: { amountCents: number; discountCents: number }[]; discountCents: number }

    expect(card.payments).toMatchObject([{ amountCents: 116_620, discountCents: 2_380 }])
    expect(card.discountCents).toBe(2_380)

    // Settled with the discount, it takes nothing more.
    expect(
      (
        (
          await pay(north, discounted, {
            amountCents: 2_380,
            shares: [{ documentId: invoice, amountCents: 2_380 }],
          }).expect(422)
        ).body as { message: string }
      ).message,
    ).toBe(`So viel fordert die Rechnung ${number} nicht mehr. Offen ist noch 0,00\u00a0€.`)

    // Reversed, the invoice is open for all of it again, and every booking
    // is taken back.
    await http()
      .post(`/payments/${paymentId}/reversal`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(200)

    expect(await openOf(north, invoice)).toBe(119_000)
    expect(
      (await bookingsOfPayment(paymentId)).filter((entry) => entry.reverses_id !== null),
    ).toHaveLength(2)
  })

  it('is never set on an allocation afterwards, not even while its part is filled in', async () => {
    const plain = await customer(north)
    const invoice = await draft(north, plain)

    await issue(north, invoice)

    // An allocation as one from before #327 is left (migration 0167): no part yet.
    const { rows } = await admin.query<{ id: string }>(
      `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
       values ($1, $2, 50000, $3, 'outside') returning id`,
      [north.id, plain, today],
    )
    const paymentId = rows[0]?.id
    const allocation = await admin.query<{ id: string }>(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
       values ($1, $2, 'invoice', $3, 50000, $4) returning id`,
      [north.id, paymentId, invoice, today],
    )
    const split = JSON.stringify({
      netCents: 42_017,
      taxCents: 7_983,
      grossCents: 50_000,
      byRate: [],
    })

    // Its part is filled in once, and nothing else with it.
    await expect(
      admin.query(
        `update payment_allocations set split = $2, discount_cents = 100, discount_split = $2
          where id = $1`,
        [allocation.rows[0]?.id, split],
      ),
    ).rejects.toThrow(/Zuordnung ändert sich nicht/u)
    await admin.query('update payment_allocations set split = $2 where id = $1', [
      allocation.rows[0]?.id,
      split,
    ])
    await expect(
      admin.query('update payment_allocations set discount_cents = 1 where id = $1', [
        allocation.rows[0]?.id,
      ]),
    ).rejects.toThrow(/Zuordnung ändert sich nicht/u)
  })

  it('takes the tax off where it never fell due under cash accounting', async () => {
    const discounted = await customer(east, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(east, discounted)

    await issue(east, invoice)
    await http()
      .post(`/documents/${invoice}/payments`)
      .set('x-test-identity', east.office)
      .send({ amountCents: 116_620, receivedOn: today, discountCents: 2_380 })
      .expect(201)

    expect(await openOf(east, invoice)).toBe(0)
    // Nothing left on receivables or on tax not due; the tax due is what was paid.
    expect(await balanceOf(east, '1400')).toBe(0)
    expect(await balanceOf(east, '1766')).toBe(0)
    expect(await balanceOf(east, '1776')).toBe(-18_620)
    expect(await balanceOf(east, '8400')).toBe(-98_000)
  })

  /**
   * The setting can change after the invoice was booked, as a new period from
   * a day before its work. Payment and discount follow where the invoice put
   * its tax, here tax due, not the setting of today.
   */
  it('follows how the invoice was booked when the setting changed since', async () => {
    const later = await business('Betrieb, der später umstellt')
    const discounted = await customer(later, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(later, discounted)

    await issue(later, invoice)
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', as(later.id, 'owner'))
      .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
      .expect(201)
    await pay(later, discounted, {
      amountCents: 116_620,
      shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
    }).expect(201)

    expect(await openOf(later, invoice)).toBe(0)
    expect(await balanceOf(later, '1400')).toBe(0)
    expect(await balanceOf(later, '1766')).toBe(0)
    expect(await balanceOf(later, '1776')).toBe(-18_620)
    expect(await balanceOf(later, '8400')).toBe(-98_000)
  })

  /**
   * An invoice issued before the business chose its chart has no booking.
   * Under accrual accounting its tax fell due before the journal, and the
   * discount corrects it in the period of the payment (section 17 (1) UStG),
   * against the receivable the opening of the books brings (#324). Under cash
   * accounting its payment books revenue and tax, and the discount, money
   * that never came in, books nothing.
   */
  it('corrects the tax due of an invoice from before the chart only under accrual accounting', async () => {
    const accrual = await business('Betrieb mit Kontenrahmen ab heute', { withoutChart: true })
    const cash = await business('Ist-Betrieb mit Kontenrahmen ab heute', {
      cash: true,
      withoutChart: true,
    })

    for (const of of [accrual, cash]) {
      const discounted = await customer(of, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
      const invoice = await draft(of, discounted)

      await issue(of, invoice)
      await chooseChart(of.id)
      await pay(of, discounted, {
        amountCents: 116_620,
        shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
      }).expect(201)

      expect(await openOf(of, invoice)).toBe(0)
    }

    expect(await balanceOf(accrual, '1400')).toBe(-119_000)
    expect(await balanceOf(accrual, '1776')).toBe(380)
    expect(await balanceOf(accrual, '8400')).toBe(2_000)

    expect(await balanceOf(cash, '1400')).toBe(0)
    expect(await balanceOf(cash, '1776')).toBe(-18_620)
    expect(await balanceOf(cash, '8400')).toBe(-98_000)
  })

  /**
   * Since #1230 the booking of an invoice keeps the taxation it was made
   * under, and a payment goes by that before what the lines tell: they do not
   * tell it in every case. Here the lines say tax due and the kept value says
   * taxed on what was received, set by hand past the seal, which no booking
   * does; the payment moves the tax as under cash accounting.
   */
  it('goes by the taxation kept with the booking of the invoice before its lines', async () => {
    const kept = await business('Betrieb mit vermerkter Versteuerung')
    const plain = await customer(kept)
    const invoice = await draft(kept, plain)

    await issue(kept, invoice)
    expect(
      (
        await admin.query<{ cash: boolean | null }>(
          `select cash_accounting as cash from journal_entries where document_id = $1`,
          [invoice],
        )
      ).rows,
    ).toEqual([{ cash: false }])
    await rewriteKept(invoice, true)

    await pay(kept, plain, {
      amountCents: 119_000,
      shares: [{ documentId: invoice, amountCents: 119_000 }],
    }).expect(201)

    // The payment moved the tax from not due to due, as under cash accounting.
    expect(await balanceOf(kept, '1766')).toBe(19_000)
  })

  /**
   * A booking from before 0180 keeps no taxation (#1230): it is read by its
   * lines as before, and a setting changed after it does not move its tax.
   */
  it('reads a booking from before the taxation was kept by its lines', async () => {
    const before = await business('Betrieb mit Buchung von davor')
    const discounted = await customer(before, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(before, discounted)

    await issue(before, invoice)
    await rewriteKept(invoice, null)

    await http()
      .post('/settings/parameters')
      .set('x-test-identity', as(before.id, 'owner'))
      .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
      .expect(201)
    await pay(before, discounted, {
      amountCents: 116_620,
      shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
    }).expect(201)

    expect(await openOf(before, invoice)).toBe(0)
    expect(await balanceOf(before, '1766')).toBe(0)
    expect(await balanceOf(before, '1776')).toBe(-18_620)
    expect(await balanceOf(before, '8400')).toBe(-98_000)
  })

  it('is refused late, above what was printed and without settling the invoice', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted, { documentDate: monthAgo })
    // Issued a month ago: its last day of the discount is long past.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${monthAgo}T10:00:00+01:00`) })

    let issued: Awaited<ReturnType<typeof issue>>

    try {
      issued = await issue(north, invoice)
    } finally {
      vi.useRealTimers()
    }

    const { number, documentDate } = issued
    const refusal = async (body: Parameters<typeof pay>[2]) =>
      ((await pay(north, discounted, body).expect(422)).body as { message: string }).message

    expect(documentDate).toBe(monthAgo)
    expect(
      await refusal({
        amountCents: 116_620,
        shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
      }),
    ).toBe(
      `Die Skontofrist der Rechnung ${number} war am Tag der Zahlung abgelaufen. Der Rest bleibt offen.`,
    )
    // On its last day it was in time; ten days and a weekend at most later.
    expect(
      (
        await pay(north, discounted, {
          amountCents: 1,
          receivedOn: addDays(monthAgo as IsoDate, 9),
          shares: [{ documentId: invoice, amountCents: 1, discountCents: 2_380 }],
        }).expect(422)
      ).body,
    ).toMatchObject({ message: expect.stringMatching(/^Skonto gibt es nur, wenn/u) })

    const late = addDays(monthAgo as IsoDate, 9)

    expect(
      await refusal({
        amountCents: 116_619,
        receivedOn: late,
        shares: [{ documentId: invoice, amountCents: 116_619, discountCents: 2_381 }],
      }),
    ).toBe(`Die Rechnung ${number} bietet höchstens 23,80\u00a0€ Skonto an.`)
    expect(
      await refusal({
        amountCents: 100_000,
        receivedOn: late,
        shares: [{ documentId: invoice, amountCents: 100_000, discountCents: 2_380 }],
      }),
    ).toBe(
      `Skonto gibt es nur, wenn die Zahlung die Rechnung ${number} damit ausgleicht. Offen sind 1.190,00\u00a0€.`,
    )

    // Without a discount the same money pays part, and the rest stays open.
    await pay(north, discounted, {
      amountCents: 116_620,
      shares: [{ documentId: invoice, amountCents: 116_620 }],
    }).expect(201)
    expect(await openOf(north, invoice)).toBe(2_380)
  })

  /**
   * A payment taken back leaves the invoice open again, beside one that
   * already took the discount: the invoice offers it once, and the payment
   * that pays the rest pays it in full.
   */
  it('is granted once, however the invoice comes to be open again', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)
    const { number } = await issue(north, invoice)
    const first = (
      await pay(north, discounted, {
        amountCents: 50_000,
        shares: [{ documentId: invoice, amountCents: 50_000 }],
      }).expect(201)
    ).body as { payment: { id: string } }

    // Less than the 23,80 € offered, and still the one discount.
    await pay(north, discounted, {
      amountCents: 68_000,
      shares: [{ documentId: invoice, amountCents: 68_000, discountCents: 1_000 }],
    }).expect(201)
    await http()
      .post(`/payments/${first.payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(200)
    expect(await openOf(north, invoice)).toBe(50_000)
    // Come in is the money, 680,00 €; the 10,00 € discount settles but did not come in.
    expect(await receivedOf(north, invoice)).toBe(68_000)
    // Granted once, so offered no more: not in the list, not at the invoice.
    expect(await offerOf(north, invoice)).toBeNull()
    expect(
      (
        (
          await http()
            .get(`/documents/${invoice}/payments`)
            .set('x-test-identity', north.office)
            .expect(200)
        ).body as { cashDiscount: unknown }
      ).cashDiscount,
    ).toBeNull()

    expect(
      (
        (
          await pay(north, discounted, {
            amountCents: 49_000,
            shares: [{ documentId: invoice, amountCents: 49_000, discountCents: 1_000 }],
          }).expect(422)
        ).body as { message: string }
      ).message,
    ).toBe(
      `Für die Rechnung ${number} ist schon 10,00\u00a0€ Skonto gewährt, und Skonto gibt es je Rechnung einmal.`,
    )
    await pay(north, discounted, {
      amountCents: 50_000,
      shares: [{ documentId: invoice, amountCents: 50_000 }],
    }).expect(201)
    expect(await openOf(north, invoice)).toBe(0)
  })

  /**
   * The card works the payment out from what it shows as open. Has a part
   * come in since, payment and discount no longer settle the invoice: the
   * request is refused, rather than cut to what is open now with the
   * difference left as credit nobody confirmed.
   */
  it('settles the invoice exactly or is refused, before anything is written', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)
    const { number } = await issue(north, invoice)
    const at = (body: Record<string, unknown>) =>
      http()
        .post(`/documents/${invoice}/payments`)
        .set('x-test-identity', north.office)
        .send({ receivedOn: today, ...body })

    await at({ amountCents: 1_000 }).expect(201)
    const before = await admin.query(
      'select count(*)::int as n from payments where tenant_id = $1',
      [north.id],
    )

    for (const amountCents of [116_620, 200_000]) {
      expect(
        ((await at({ amountCents, discountCents: 2_380 }).expect(422)).body as { message: string })
          .message,
      ).toBe(
        `Skonto gibt es nur, wenn die Zahlung die Rechnung ${number ?? ''} damit ausgleicht. Offen sind 1.180,00\u00a0€.`,
      )
    }

    expect(
      (
        await admin.query('select count(*)::int as n from payments where tenant_id = $1', [
          north.id,
        ])
      ).rows[0],
    ).toEqual(before.rows[0])

    await at({ amountCents: 115_620, discountCents: 2_380 }).expect(201)
    expect(await openOf(north, invoice)).toBe(0)
  })

  it('is no larger than an amount the database keeps, at the invoice and in the dialog', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)

    await issue(north, invoice)

    expect(
      (
        (
          await http()
            .post(`/documents/${invoice}/payments`)
            .set('x-test-identity', north.office)
            .send({ receivedOn: today, amountCents: 1_000, discountCents: 2_147_483_648 })
            .expect(422)
        ).body as { message: string }
      ).message,
    ).toBe('Ein Betrag geht bis 21.474.836,47 €.')
    expect(
      (
        (
          await pay(north, discounted, {
            amountCents: 1_000,
            shares: [{ documentId: invoice, amountCents: 1_000, discountCents: 2_147_483_648 }],
          }).expect(422)
        ).body as { message: string }
      ).message,
    ).toBe('Ein Betrag geht bis 21.474.836,47 €.')
  })

  /**
   * Payment and discount each fit a column of whole cents; together they need
   * not. The open items add them as bigint (CodeRabbit on #1227).
   */
  it('adds a payment and its discount beyond what one column holds', async () => {
    const large = await customer(north, { cashDiscountHundredths: 500, cashDiscountDays: 10 })
    const invoice = await draft(north, large)

    await http()
      .post(`/documents/${invoice}/lines`)
      .set('x-test-identity', north.office)
      .send({
        designation: 'Umspannwerk',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 1_849_900_000,
      })
      .expect(201)
    await issue(north, invoice)

    // 18.500.000,00 € net, 22.015.000,00 € gross, 5 % discount.
    await pay(north, large, {
      amountCents: 2_091_425_000,
      shares: [{ documentId: invoice, amountCents: 2_091_425_000, discountCents: 110_075_000 }],
    }).expect(201)
    expect(await openOf(north, invoice)).toBe(0)
    expect(await receivedOf(north, invoice)).toBe(0)
  })

  it('is refused on an invoice that offers none', async () => {
    const plain = await customer(north)
    const invoice = await draft(north, plain)
    const { number } = await issue(north, invoice)

    expect(
      (
        (
          await pay(north, plain, {
            amountCents: 116_620,
            shares: [{ documentId: invoice, amountCents: 116_620, discountCents: 2_380 }],
          }).expect(422)
        ).body as { message: string }
      ).message,
    ).toBe(`Die Rechnung ${number} bietet kein Skonto an.`)
  })
})

describe('a cash discount at the card of an invoice (#329)', () => {
  /**
   * Sent again after a lost answer, a request is the one written only with
   * the same discount: the same key with another one is another payment.
   */
  it('takes a request sent again only with the discount it was sent with', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)

    await issue(north, invoice)

    const key = newId<'payment'>()
    const at = (discountCents: number) =>
      http()
        .post(`/documents/${invoice}/payments`)
        .set('x-test-identity', north.office)
        .send({ amountCents: 116_620, receivedOn: today, discountCents, key })
    const first = (await at(2_380).expect(201)).body as { payment: { id: string } }

    expect(((await at(2_380).expect(201)).body as { payment: { id: string } }).payment.id).toBe(
      first.payment.id,
    )
    expect(((await at(0).expect(422)).body as { message: string }).message).toMatch(
      /^Aus diesem Formular ist schon/u,
    )
    expect(await openOf(north, invoice)).toBe(0)
  })

  it('is refused rather than turned into credit, and checked before anything is written', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted)
    const { number } = await issue(north, invoice)
    const at = (body: Record<string, unknown>) =>
      http()
        .post(`/documents/${invoice}/payments`)
        .set('x-test-identity', north.office)
        .send({ receivedOn: today, ...body })
    const before = await admin.query(
      'select count(*)::int as n from payments where tenant_id = $1',
      [north.id],
    )

    // A discount as large as the invoice leaves it no part of the payment.
    expect(
      (
        (await at({ amountCents: 1_000, discountCents: 119_000 }).expect(422)).body as {
          message: string
        }
      ).message,
    ).toBe(`Die Rechnung ${number} bietet höchstens 23,80\u00a0€ Skonto an.`)

    for (const wrong of [-1, 1.5, '100']) {
      expect(
        (
          (await at({ amountCents: 116_620, discountCents: wrong }).expect(422)).body as {
            message: string
          }
        ).message,
      ).toBe('Das Skonto ist ein Betrag in Euro und Cent.')
    }

    const after = await admin.query(
      'select count(*)::int as n from payments where tenant_id = $1',
      [north.id],
    )

    expect(after.rows[0]).toEqual(before.rows[0])
  })

  it('is refused once a part came in after the last day', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted, { documentDate: monthAgo })

    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${monthAgo}T10:00:00+01:00`) })

    try {
      await issue(north, invoice)
    } finally {
      vi.useRealTimers()
    }

    // A part late, then the rest recorded with a day in time.
    const late = (
      await pay(north, discounted, {
        amountCents: 50_000,
        receivedOn: addDays(monthAgo as IsoDate, 20),
        shares: [{ documentId: invoice, amountCents: 50_000 }],
      }).expect(201)
    ).body as { payment: { id: string } }
    const atInvoice = async () =>
      (
        (
          await http()
            .get(`/documents/${invoice}/payments`)
            .set('x-test-identity', north.office)
            .expect(200)
        ).body as { cashDiscount: unknown }
      ).cashDiscount

    // Offered no more, in the list and at the invoice, as the server refuses it.
    expect(await offerOf(north, invoice)).toBeNull()
    expect(await atInvoice()).toBeNull()

    expect(
      (
        (
          await pay(north, discounted, {
            amountCents: 66_620,
            receivedOn: addDays(monthAgo as IsoDate, 9),
            shares: [{ documentId: invoice, amountCents: 66_620, discountCents: 2_380 }],
          }).expect(422)
        ).body as { message: string }
      ).message,
    ).toMatch(/nach dem letzten Tag der Skontofrist eingegangen/u)

    // Once the late part is reversed, the offer is back.
    await http()
      .post(`/payments/${late.payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({})
      .expect(200)
    expect(await offerOf(north, invoice)).not.toBeNull()
    expect(await atInvoice()).not.toBeNull()
  })

  /**
   * What counts is the day the money came in, not the day it went to the
   * invoice: credit that came in on time and was set off after the last day
   * was paid on time (CodeRabbit on #1227).
   */
  it('counts credit by the day it came in, not the day it was set off', async () => {
    const discounted = await customer(north, { cashDiscountHundredths: 200, cashDiscountDays: 10 })
    const invoice = await draft(north, discounted, { documentDate: monthAgo })

    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${monthAgo}T10:00:00+01:00`) })

    try {
      await issue(north, invoice)
    } finally {
      vi.useRealTimers()
    }

    const credit = (
      await pay(north, discounted, {
        amountCents: 50_000,
        receivedOn: addDays(monthAgo as IsoDate, 5),
        shares: [],
      }).expect(201)
    ).body as { payment: { id: string } }

    await http()
      .post(`/payments/${credit.payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: invoice, amountCents: 50_000, on: addDays(monthAgo as IsoDate, 20) })
      .expect(201)

    expect(await offerOf(north, invoice)).not.toBeNull()
    await pay(north, discounted, {
      amountCents: 66_620,
      receivedOn: addDays(monthAgo as IsoDate, 9),
      shares: [{ documentId: invoice, amountCents: 66_620, discountCents: 2_380 }],
    }).expect(201)
    expect(await openOf(north, invoice)).toBe(0)
  })
})

describe('the payment term an issued document froze (#329)', () => {
  it('is on the document, stays when the customer changes, and changes for nobody', async () => {
    const discounted = await customer(north, {
      paymentTermDays: 30,
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })
    const invoice = await draft(north, discounted)

    await issue(north, invoice)

    const frozen = await frozenTerm(invoice)
    const onDocument = async () =>
      (
        await admin.query<{ issued_payment_term: unknown }>(
          'select issued_payment_term from documents where id = $1',
          [invoice],
        )
      ).rows[0]?.issued_payment_term

    expect(frozen?.cashDiscounts).toHaveLength(1)
    expect(await onDocument()).toEqual(frozen)

    await http()
      .patch(`/customers/${discounted}`)
      .set('x-test-identity', north.office)
      .send({ paymentTermDays: 7, cashDiscountHundredths: 300, cashDiscountDays: 5 })
      .expect(200)

    expect(await onDocument()).toEqual(frozen)
    await expect(
      admin.query(
        `update documents set issued_payment_term = '{"days": 7, "dueOn": null, "cashDiscounts": []}'
          where id = $1`,
        [invoice],
      ),
    ).rejects.toThrow(/Zahlungsziel eines festgeschriebenen Belegs/u)
  })

  it('is empty on a draft, as the database holds it', async () => {
    const id = await draft(north, await customer(north))

    await expect(
      admin.query(
        `update documents set issued_payment_term = '{"days": 14, "dueOn": null, "cashDiscounts": []}'
          where id = $1`,
        [id],
      ),
    ).rejects.toThrow(/documents_issued_payment_term/u)
  })
})

describe('half a cash discount (#329)', () => {
  it('is refused by the database, at a customer and at a document', async () => {
    const id = await customer(north)
    const document = await draft(north, id)

    for (const [table, key] of [
      ['customers', id],
      ['documents', document],
    ] as const) {
      await expect(
        admin.query(`update ${table} set cash_discount_hundredths = 200 where id = $1`, [key]),
      ).rejects.toThrow(/cash_discount/u)
      await expect(
        admin.query(`update ${table} set cash_discount_days = 10 where id = $1`, [key]),
      ).rejects.toThrow(/cash_discount/u)
    }
  })

  it('is refused for a customer made on a device, as zero and zero is', async () => {
    const create = (fields: Record<string, unknown>) =>
      http()
        .post('/sync')
        .set('x-test-identity', north.office)
        .send({
          deviceId: 'office-desktop',
          operations: [
            {
              id: newId<'operation'>(),
              entity: 'customers',
              recordId: newId<'customer'>(),
              kind: 'create',
              baseVersion: null,
              patches: Object.entries({ kind: 'private', name: 'Familie Kern', ...fields }).map(
                ([field, to]) => ({ field, from: null, to }),
              ),
              recordedAt: new Date().toISOString(),
            },
          ],
        })

    expect(
      (
        (await create({ cashDiscountHundredths: 0, cashDiscountDays: 0 }).expect(400)).body as {
          message: string
        }
      ).message,
    ).toBe('Ein Kunde ohne Skonto hat beide Felder leer.')
    expect(
      ((await create({ cashDiscountDays: 10 }).expect(400)).body as { message: string }).message,
    ).toBe('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.')

    const made = await create({ cashDiscountHundredths: 200, cashDiscountDays: 10 }).expect(201)

    expect(
      (made.body as { receipts: { outcome: string }[] }).receipts.map((one) => one.outcome),
    ).toEqual(['applied'])
  })
})
