import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addDays, type IsoDate, type TenantId } from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { type HeldOpen, heldOpen, untilWaiting } from '../database/test-locks.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { openReceivables } from '../deadlines/sources.js'
import {
  bookPendingPayments,
  discountedOf,
  lockedPayment,
  receivedOf,
} from '../payments/payments.js'
import { bookPendingPaymentsEverywhere } from '../payments/pending.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'

/**
 * The open items (#327): a payment of a customer spread over its open
 * invoices, what is more as its credit, set off later or paid back, and a
 * payment recorded by mistake reversed as a whole. Each books into the
 * journal of the business once it keeps one: the money bank to receivables,
 * and what an invoice still needs from it, the tax under cash accounting and
 * of a progress invoice.
 */

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))
const today = todayInGermany()

interface Business {
  readonly id: TenantId
  readonly office: string
  readonly owner: string
  readonly customerId: string
  readonly otherCustomerId: string
  readonly jobId: string
}

interface DocumentRow {
  readonly id: string
  readonly status: string
  readonly number: string | null
  readonly documentDate: string
}

interface Entry {
  readonly id: string
  readonly kind: string
  readonly text: string
  readonly allocation_id: string | null
  readonly reverses_id: string | null
  readonly lines: readonly { account: string; side: string; amount_cents: number }[]
}

function http() {
  return request(app.getHttpServer())
}

async function customer(office: string, name: string) {
  const created = await http()
    .post('/customers')
    .set('x-test-identity', office)
    .send({ kind: 'private', name, ...invoiceable })
    .expect(201)

  return (created.body as { id: string }).id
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

  const customerId = await customer(office, 'Familie Berg')
  const otherCustomerId = await customer(office, 'Familie Lang')
  const job = await http()
    .post('/jobs')
    .set('x-test-identity', office)
    .send({ customerId, kind: 'project', designation: 'Zählerschrank Lindenweg' })
    .expect(201)

  return {
    id,
    office,
    owner,
    customerId,
    otherCustomerId,
    jobId: (job.body as { id: string }).id,
  } as Business
}

const period = { serviceFrom: '2026-09-01', serviceUntil: '2026-09-15' }

/** An issued invoice of 1.747,00 € net and 331,93 € tax, 2.078,93 € in all. */
async function issued(
  of: Business,
  kind = 'final_invoice',
  customerId = of.customerId,
): Promise<DocumentRow> {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', of.office)
    .send({
      customerId,
      ...(customerId === of.customerId ? { jobId: of.jobId } : {}),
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

  return (
    await http()
      .post(`/documents/${document.id}/issue`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(201)
  ).body as DocumentRow
}

const gross = 207_893

function pay(
  of: Business,
  body: {
    amountCents: number
    receivedOn?: string
    shares: { documentId: string; amountCents: number }[]
    customerId?: string
    key?: string
  },
) {
  return http()
    .post('/payments')
    .set('x-test-identity', of.office)
    .send({ customerId: of.customerId, receivedOn: today, ...body })
}

async function paid(of: Business, body: Parameters<typeof pay>[1]) {
  const answer = await pay(of, body).expect(201)

  return answer.body as {
    payment: { id: string }
    allocations: { id: string; documentId: string }[]
  }
}

async function openItemsOf(of: Business, customerId?: string) {
  const answer = await http()
    .get(`/payments/open-items${customerId ? `?customerId=${customerId}` : ''}`)
    .set('x-test-identity', of.office)
    .expect(200)

  return answer.body as {
    invoices: { documentId: string; openCents: number; receivedCents: number; state: string }[]
    credits: { paymentId: string; creditCents: number }[]
  }
}

/** Every booking of a payment, in the order of their numbers, with their lines. */
async function bookingsOfPayment(paymentId: string): Promise<Entry[]> {
  const { rows } = await admin.query<Omit<Entry, 'lines'>>(
    `select id, kind, text, allocation_id, reverses_id from journal_entries
      where payment_id = $1 order by year, number`,
    [paymentId],
  )
  const entries: Entry[] = []

  for (const row of rows) {
    const lines = await admin.query<Entry['lines'][number]>(
      'select account, side, amount_cents::int from journal_lines where entry_id = $1 order by position',
      [row.id],
    )

    entries.push({ ...row, lines: lines.rows })
  }

  return entries
}

/** Debit less credit of an account over every booking of a business. */
async function balanceOf(of: Business, account: string): Promise<number> {
  const { rows } = await admin.query<{ balance: string }>(
    `select coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end), 0) as balance
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = $1 and l.account = $2`,
    [of.id, account],
  )

  return Number(rows[0]?.balance ?? 0)
}

let north: Business
let east: Business

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-posten-'))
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
  await app.listen(0, '127.0.0.1')
  // Accrual accounting in the north, cash accounting in the east, both SKR03.
  north = await business('Elektro Nord GmbH', { chart: 'skr03' })
  east = await business('Elektro Ost GmbH', { chart: 'skr03', cash: true })
})

/** Every transaction a test holds open, let go after it, even when it failed. */
const holding: HeldOpen<unknown>[] = []

function hold<T>(...args: Parameters<typeof heldOpen<T>>): HeldOpen<T> {
  const held = heldOpen(...args)

  holding.push(held)

  return held
}

afterEach(async () => {
  for (const held of holding.splice(0)) {
    held.release()
    await held.done.catch(() => undefined)
  }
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

describe('a payment', () => {
  it('pays the invoices of its customer as far as each is open, and what is more is the credit', async () => {
    const first = await issued(north)
    const second = await issued(north)
    const { payment, allocations } = await paid(north, {
      amountCents: 300_000,
      shares: [
        { documentId: first.id, amountCents: gross },
        { documentId: second.id, amountCents: 50_000 },
      ],
    })

    expect(allocations).toHaveLength(2)

    const items = await openItemsOf(north, north.customerId)

    expect(items.invoices.find((item) => item.documentId === first.id)).toBeUndefined()
    expect(items.invoices.find((item) => item.documentId === second.id)).toMatchObject({
      openCents: gross - 50_000,
      receivedCents: 50_000,
      state: 'partly_paid',
    })
    expect(items.credits.find((credit) => credit.paymentId === payment.id)?.creditCents).toBe(
      300_000 - gross - 50_000,
    )

    // The card at either invoice knows where the whole payment went, which
    // its reversal opens again.
    const card = (
      await http()
        .get(`/documents/${first.id}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { payments: { spread: { invoices: unknown[]; creditCents: number } }[] }

    expect(card.payments[0]?.spread).toEqual({
      invoices: [
        { number: first.number, amountCents: gross, discountCents: 0, takenOffBy: null },
        { number: second.number, amountCents: 50_000, discountCents: 0, takenOffBy: null },
      ],
      refundedCents: 0,
      claimedCents: 0,
      creditCents: 300_000 - gross - 50_000,
      releasedCents: 0,
    })

    // Under accrual accounting the invoices booked their tax with the work:
    // the payment books the money, the whole of it, credit included.
    expect(await bookingsOfPayment(payment.id)).toMatchObject([
      {
        kind: 'regular',
        allocation_id: null,
        text: `Zahlung ${first.number ?? ''} und 1 weitere`,
        lines: [
          { account: '1200', side: 'debit', amount_cents: 300_000 },
          { account: '1400', side: 'credit', amount_cents: 300_000 },
        ],
      },
    ])
  })

  it('is refused for more than an invoice still asks, naming what is open, and writes nothing', async () => {
    const invoice = await issued(north)

    await paid(north, {
      amountCents: 100_000,
      shares: [{ documentId: invoice.id, amountCents: 100_000 }],
    })

    const before = await admin.query(
      'select count(*)::int as n from payments where tenant_id = $1',
      [north.id],
    )
    const refused = await pay(north, {
      amountCents: 200_000,
      shares: [{ documentId: invoice.id, amountCents: gross - 100_000 + 1 }],
    }).expect(422)

    expect((refused.body as { message: string }).message).toMatch(
      /So viel fordert die Rechnung .* nicht mehr\. Offen ist noch 1\.078,93\s€\./,
    )
    expect(
      (
        await admin.query('select count(*)::int as n from payments where tenant_id = $1', [
          north.id,
        ])
      ).rows,
    ).toEqual(before.rows)
  })

  it('goes only to invoices of its own customer that are issued, and not beyond itself', async () => {
    const own = await issued(north)
    const others = await issued(north, 'final_invoice', north.otherCustomerId)
    const draft = (
      await http()
        .post('/documents')
        .set('x-test-identity', north.office)
        .send({ customerId: north.customerId, kind: 'final_invoice', documentDate: '2026-09-18' })
        .expect(201)
    ).body as DocumentRow

    const message = async (body: Parameters<typeof pay>[1]) =>
      ((await pay(north, body).expect(422)).body as { message: string }).message

    expect(
      await message({
        amountCents: 1_000,
        shares: [{ documentId: others.id, amountCents: 1_000 }],
      }),
    ).toContain('gehört zu einem anderen Kunden')
    expect(
      await message({ amountCents: 1_000, shares: [{ documentId: draft.id, amountCents: 1_000 }] }),
    ).toBe('Eine Zahlung geht erst an eine festgeschriebene Rechnung.')
    expect(
      await message({ amountCents: 1_000, shares: [{ documentId: own.id, amountCents: 1_001 }] }),
    ).toBe('Verteilt ist mehr, als eingegangen ist.')
    expect(
      await message({
        amountCents: 2_000,
        shares: [
          { documentId: own.id, amountCents: 1_000 },
          { documentId: own.id, amountCents: 1_000 },
        ],
      }),
    ).toBe('Jede Rechnung steht in der Verteilung nur einmal.')
    // Two days on from now, not from the start of the suite: a run across
    // midnight still sends a day the server finds in the future.
    expect(
      await message({ amountCents: 1_000, receivedOn: addDays(todayInGermany(), 2), shares: [] }),
    ).toBe('Ein Eingang liegt nicht in der Zukunft.')
    expect(await message({ amountCents: 1_000, customerId: newId<'customer'>(), shares: [] })).toBe(
      'Diesen Kunden gibt es nicht.',
    )
    // One digit too many is a sentence, not an error of the database.
    expect(await message({ amountCents: 3_000_000_000, shares: [] })).toBe(
      'Ein Betrag geht bis 21.474.836,47 €.',
    )
  })

  it('moves the tax of what it pays under cash accounting, to the cent once the invoice is paid', async () => {
    const invoice = await issued(east)

    // The invoice put its tax on the account for tax not due.
    expect(await balanceOf(east, '1766')).toBe(-33_193)

    const first = await paid(east, {
      amountCents: 100_000,
      shares: [{ documentId: invoice.id, amountCents: 100_000 }],
    })
    const [, allocation] = await bookingsOfPayment(first.payment.id)

    expect(allocation).toMatchObject({
      allocation_id: first.allocations[0]?.id,
      lines: [
        { account: '1766', side: 'debit', amount_cents: 15_966 },
        { account: '1776', side: 'credit', amount_cents: 15_966 },
      ],
    })

    await paid(east, {
      amountCents: gross - 100_000,
      shares: [{ documentId: invoice.id, amountCents: gross - 100_000 }],
    })

    expect(await balanceOf(east, '1766')).toBe(0)
    expect(await balanceOf(east, '1776')).toBe(-33_193)
    expect(await balanceOf(east, '1400')).toBe(0)
  })

  it('books revenue and tax from the receivables for an invoice from before the chart, under cash accounting', async () => {
    const early = await business('Elektro Früh GmbH', { cash: true })
    // Issued before the business kept a journal: the invoice has no booking.
    const invoice = await issued(early)

    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [
      early.id,
    ])

    const { payment, allocations } = await paid(early, {
      amountCents: 10_000,
      shares: [{ documentId: invoice.id, amountCents: 10_000 }],
    })
    const booking = (await bookingsOfPayment(payment.id)).find(
      (entry) => entry.allocation_id === allocations[0]?.id,
    )

    expect(booking?.lines).toEqual(
      expect.arrayContaining([
        { account: '1400', side: 'debit', amount_cents: 10_000 },
        { account: '8400', side: 'credit', amount_cents: 8_403 },
        { account: '1776', side: 'credit', amount_cents: 1_597 },
      ]),
    )
    expect(booking?.lines).toHaveLength(3)
  })

  it('moves the tax of a progress invoice when it is paid, under accrual accounting too', async () => {
    const progress = await issued(north, 'progress_invoice')
    const { payment } = await paid(north, {
      amountCents: gross,
      shares: [{ documentId: progress.id, amountCents: gross }],
    })

    expect((await bookingsOfPayment(payment.id))[1]?.lines).toEqual([
      { account: '1766', side: 'debit', amount_cents: 33_193 },
      { account: '1776', side: 'credit', amount_cents: 33_193 },
    ])
  })

  it('is recorded and read only by whoever may, not by a technician', async () => {
    const technician = as(north.id, 'technician')
    const paymentId = newId<'payment'>()

    await http().get('/payments/open-items').set('x-test-identity', technician).expect(403)
    await http().post('/payments').set('x-test-identity', technician).send({}).expect(403)

    for (const path of ['set-offs', 'claim-set-offs', 'repayments', 'refunds', 'reversal']) {
      await http()
        .post(`/payments/${paymentId}/${path}`)
        .set('x-test-identity', technician)
        .send({})
        .expect(403)
    }
  })

  /**
   * Bookkeeping enters what came in with nothing but `payment.write`, and
   * neither writes a document nor the device's records (#325).
   */
  it('is recorded, read and reversed by bookkeeping, which writes no document', async () => {
    const bookkeeping = as(north.id, 'bookkeeping')
    const invoice = await issued(north)
    const answer = await http()
      .post('/payments')
      .set('x-test-identity', bookkeeping)
      .send({
        customerId: north.customerId,
        receivedOn: today,
        amountCents: 10_000,
        shares: [{ documentId: invoice.id, amountCents: 10_000 }],
      })
      .expect(201)
    const { payment } = answer.body as { payment: { id: string } }

    await http().get('/payments/open-items').set('x-test-identity', bookkeeping).expect(200)
    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', bookkeeping)
      .send({})
      .expect(200)
    await http()
      .post('/documents')
      .set('x-test-identity', bookkeeping)
      .send({ customerId: north.customerId, kind: 'quote' })
      .expect(403)
  })

  it('of another business is not there', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, {
      amountCents: 5_000,
      shares: [{ documentId: invoice.id, amountCents: 1_000 }],
    })

    for (const path of ['set-offs', 'refunds', 'reversal']) {
      const answer = await http()
        .post(`/payments/${payment.id}/${path}`)
        .set('x-test-identity', east.office)
        .send({ documentId: invoice.id, amountCents: 1_000, on: today })
        .expect(422)

      expect((answer.body as { message: string }).message).toBe('Diese Zahlung gibt es nicht.')
    }

    const items = await openItemsOf(east)

    expect(items.credits.some((credit) => credit.paymentId === payment.id)).toBe(false)
    expect(items.invoices.some((item) => item.documentId === invoice.id)).toBe(false)
  })
})

describe('a payment as it was written', () => {
  it('is reversed once and changed in nothing else, nor is the part its allocation pays', async () => {
    const invoice = await issued(north)
    const { payment, allocations } = await paid(north, {
      amountCents: 10_000,
      shares: [{ documentId: invoice.id, amountCents: 10_000 }],
    })
    const refused = (work: Promise<unknown>) =>
      work.then(
        () => null,
        (error: unknown) =>
          (error as { code?: string; cause?: { code?: string } }).cause?.code ??
          (error as { code?: string }).code,
      )
    const asApplication = (statement: (id: string) => SQL, id: string | undefined) =>
      database.forTenant({ tenantId: north.id }, (tx) => tx.execute(statement(id ?? '')))

    // The application may change only these columns, and the triggers only so.
    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .expect(200)
    expect(
      await refused(
        asApplication(
          (id) =>
            sql`update payments set reversed_on = '2026-01-01', reversed_at = now() where id = ${id}`,
          payment.id,
        ),
      ),
    ).toBe('OG021')
    expect(
      await refused(
        asApplication(
          (id) => sql`update payments set journal = 'outside' where id = ${id}`,
          payment.id,
        ),
      ),
    ).toBe('OG021')
    expect(
      await refused(
        asApplication(
          (id) => sql`update payment_allocations set split = '{"grossCents": 1}' where id = ${id}`,
          allocations[0]?.id,
        ),
      ),
    ).toBe('OG021')
    expect(
      await refused(
        asApplication(
          (id) => sql`update payments set amount_cents = 1 where id = ${id}`,
          payment.id,
        ),
      ),
    ).toBe('42501')
    // Its allocation books nothing of its own here, the payment does.
    expect(
      await refused(
        asApplication(
          (id) => sql`delete from payment_allocations where id = ${id}`,
          allocations[0]?.id,
        ),
      ),
    ).toBe('OG021')
  })
})

describe('a credit', () => {
  it('is set off against a later invoice of the customer, which books its tax that day under cash accounting', async () => {
    const earlier = await issued(east)
    const later = await issued(east)
    const { payment } = await paid(east, {
      amountCents: gross + 10_000,
      shares: [{ documentId: earlier.id, amountCents: gross }],
    })

    const setOff = await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', east.office)
      .send({ documentId: later.id, amountCents: 10_000, on: today })
      .expect(201)
    const allocationId = (setOff.body as { id: string }).id
    const booking = (await bookingsOfPayment(payment.id)).find(
      (entry) => entry.allocation_id === allocationId,
    )

    expect(booking).toMatchObject({
      text: `Verrechnung Guthaben, ${later.number ?? ''}`,
      lines: [
        { account: '1766', side: 'debit', amount_cents: 1_597 },
        { account: '1776', side: 'credit', amount_cents: 1_597 },
      ],
    })
    expect(
      (await openItemsOf(east)).credits.some((credit) => credit.paymentId === payment.id),
    ).toBe(false)
  })

  it('shows at the invoice it went to the day it was set off and the day its payment came in', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, {
      amountCents: 5_000,
      receivedOn: '2026-10-02',
      shares: [],
    })

    await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: invoice.id, amountCents: 5_000, on: today })
      .expect(201)

    const card = (
      await http()
        .get(`/documents/${invoice.id}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { payments: { receivedOn: string; paymentReceivedOn: string; fromCredit: boolean }[] }

    expect(card.payments).toEqual([
      expect.objectContaining({
        receivedOn: today,
        paymentReceivedOn: '2026-10-02',
        fromCredit: true,
      }),
    ])

    // Set off on the very day the payment came in, it is from the credit all the same.
    const sameDay = await issued(north)
    const { payment: fresh } = await paid(north, { amountCents: 2_000, shares: [] })

    await http()
      .post(`/payments/${fresh.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: sameDay.id, amountCents: 2_000, on: today })
      .expect(201)

    const sameDayCard = (
      await http()
        .get(`/documents/${sameDay.id}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { payments: { fromCredit: boolean }[] }

    expect(sameDayCard.payments).toEqual([expect.objectContaining({ fromCredit: true })])
  })

  it('is not set off beyond what the invoice still asks for', async () => {
    const invoice = await issued(north)

    await paid(north, {
      amountCents: gross - 500,
      shares: [{ documentId: invoice.id, amountCents: gross - 500 }],
    })

    const { payment } = await paid(north, { amountCents: 10_000, shares: [] })
    const refused = await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: invoice.id, amountCents: 1_000, on: today })
      .expect(422)

    expect((refused.body as { message: string }).message).toContain(
      `So viel fordert die Rechnung ${invoice.number ?? ''} nicht mehr.`,
    )
  })

  it('is not set off beyond itself, against another customer, or before its payment', async () => {
    const invoice = await issued(north)
    const others = await issued(north, 'final_invoice', north.otherCustomerId)
    const { payment } = await paid(north, {
      amountCents: 5_000,
      receivedOn: '2026-10-02',
      shares: [],
    })
    const message = async (body: object) =>
      (
        (
          await http()
            .post(`/payments/${payment.id}/set-offs`)
            .set('x-test-identity', north.office)
            .send(body)
            .expect(422)
        ).body as { message: string }
      ).message

    expect(await message({ documentId: invoice.id, amountCents: 5_001, on: today })).toMatch(
      /Es sind noch 50,00\s€\./,
    )
    expect(await message({ documentId: others.id, amountCents: 1_000, on: today })).toContain(
      'gehört zu einem anderen Kunden als das Guthaben',
    )
    expect(await message({ documentId: invoice.id, amountCents: 1_000, on: '2026-10-01' })).toBe(
      'Der Tag liegt nicht vor der Zahlung, aus der das Guthaben stammt.',
    )
    expect(
      await message({
        documentId: invoice.id,
        amountCents: 1_000,
        on: addDays(todayInGermany(), 2),
      }),
    ).toBe('Der Tag liegt nicht in der Zukunft.')
  })

  it('is paid back from the bank, and not more than is left', async () => {
    const { payment } = await paid(north, { amountCents: 8_000, shares: [] })

    await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 8_001, on: today })
      .expect(422)

    const refund = await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 8_000, on: today })
      .expect(201)

    expect(
      (await bookingsOfPayment(payment.id)).find(
        (entry) => entry.allocation_id === (refund.body as { id: string }).id,
      ),
    ).toMatchObject({
      text: 'Rückzahlung Guthaben',
      lines: [
        { account: '1400', side: 'debit', amount_cents: 8_000 },
        { account: '1200', side: 'credit', amount_cents: 8_000 },
      ],
    })

    const again = await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send({ amountCents: 1, on: today })
      .expect(422)

    expect((again.body as { message: string }).message).toBe(
      'Aus dieser Zahlung ist kein Guthaben mehr da.',
    )
  })
})

describe('an invoice named twice in a spread', () => {
  it('is refused in capitals too, and nothing is written', async () => {
    const invoice = await issued(north)
    const refused = await pay(north, {
      amountCents: 2 * gross,
      shares: [
        { documentId: invoice.id, amountCents: gross },
        { documentId: invoice.id.toUpperCase(), amountCents: gross },
      ],
    }).expect(422)

    expect((refused.body as { message: string }).message).toBe(
      'Jede Rechnung steht in der Verteilung nur einmal.',
    )

    const { rows } = await admin.query<{ n: number }>(
      'select count(*)::int as n from payment_allocations where document_id = $1',
      [invoice.id],
    )

    expect(rows).toEqual([{ n: 0 }])
  })
})

describe('the cash discount a final invoice takes off (#1226)', () => {
  const amount = (netCents: number, taxCents: number) => ({
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
    byRate: [
      {
        rate: 'standard' as const,
        basisPoints: 1_900,
        netCents,
        taxCents,
        grossCents: netCents + taxCents,
      },
    ],
  })
  const granted = {
    cents: 116_620,
    split: amount(98_000, 18_620),
    lastOn: today,
    discount: amount(2_000, 380),
  }

  it('is the discount granted while the progress invoice still asks for it', () => {
    expect(discountedOf(amount(100_000, 19_000), amount(98_000, 18_620), granted)).toEqual(
      amount(2_000, 380),
    )
    expect(discountedOf(amount(100_000, 19_000), amount(98_000, 18_620), undefined)).toBeNull()
  })

  it('is never more than a Rechnungskorrektur left the progress invoice asking for', () => {
    // Taken back whole: the money went back as credit, the discount stays
    // granted and takes nothing off.
    expect(discountedOf(amount(0, 0), amount(0, 0), granted)).toBeNull()
    // Lessened to 1.180,00 € after 1.166,20 € came in: 13,80 € of it is left.
    expect(discountedOf(amount(99_160, 18_840), amount(98_000, 18_620), granted)?.grossCents).toBe(
      1_380,
    )
  })
})

describe('what came in on an invoice', () => {
  it('is never more than the invoice asks for, whatever its parts add up to', () => {
    const billed = {
      netCents: 10_000,
      taxCents: 1_900,
      grossCents: 11_900,
      byRate: [{ rate: 19, netCents: 10_000, taxCents: 1_900, grossCents: 11_900 }],
    } as unknown as Parameters<typeof receivedOf>[0]
    const twice = {
      ...billed,
      grossCents: 23_800,
    } as Parameters<typeof receivedOf>[0]

    expect(
      receivedOf(billed, { cents: 23_800, split: twice, lastOn: today, discount: null }),
    ).toEqual(billed)
    expect(
      receivedOf(billed, { cents: 11_900, split: billed, lastOn: today, discount: null }),
    ).toEqual(billed)
  })
})

/** Restricts the customer of a business on a request for deletion (Art. 18 DSGVO). */
async function restricted(one: Awaited<ReturnType<typeof business>>): Promise<void> {
  // As the office records the request and its answer restricts the customer.
  const office = await admin.connect()
  // A connection whose transaction could not be ended leaves the pool.
  let broken: Error | undefined

  try {
    await office.query('begin')
    await office.query("select set_config('app.user_id', 'lena', true)")
    await office.query(
      `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
       values ($1, $2, $3, 'letter', 'restricted', now(), $3, 'lena')`,
      [one.id, one.customerId, today],
    )
    await office.query('commit')
  } catch (error) {
    await office.query('rollback').catch((failed: unknown) => {
      broken = failed instanceof Error ? failed : new Error(String(failed))
    })
    throw error
  } finally {
    office.release(broken)
  }
}

describe('a write of money sent again with its key', () => {
  it('records a payment once and answers with it, and refuses the key for another payment', async () => {
    const invoice = await issued(north)
    const key = newId<'payment'>()
    const body = {
      amountCents: gross,
      shares: [{ documentId: invoice.id, amountCents: gross }],
      key,
    }
    const first = (await pay(north, body).expect(201)).body as {
      payment: { id: string }
      allocations: { id: string }[]
    }
    // The answer got lost; the same form sends it again.
    const second = (await pay(north, body).expect(201)).body as typeof first

    expect(second.payment.id).toBe(first.payment.id)
    expect(second.allocations.map((one) => one.id)).toEqual(first.allocations.map((one) => one.id))
    expect(
      (await bookingsOfPayment(first.payment.id)).filter(
        (entry) => entry.kind === 'regular' && entry.allocation_id === null,
      ),
    ).toHaveLength(1)

    const other = await pay(north, { ...body, amountCents: gross + 100 }).expect(422)

    expect((other.body as { message: string }).message).toBe(
      'Aus diesem Formular ist schon eine andere Zahlung erfasst worden. Bitte die Seite neu laden.',
    )
  })

  it('takes a key another business used as one of its own, and says nothing of that payment', async () => {
    const key = newId<'payment'>()
    const theirs = await paid(east, { amountCents: 1_000, shares: [], key })
    const ours = (await pay(north, { amountCents: 1_000, shares: [], key }).expect(201)).body as {
      payment: { id: string; customerId: string }
    }

    // Each business has its own payment under the key; whether the other has
    // one is not to be told from the answer.
    expect(ours.payment.id).not.toBe(theirs.payment.id)
    expect(ours.payment.customerId).toBe(north.customerId)
  })

  it('refuses the key for the same amount spread another way', async () => {
    const first = await issued(north)
    const second = await issued(north)
    const key = newId<'payment'>()

    await paid(north, {
      amountCents: 1_000,
      shares: [{ documentId: first.id, amountCents: 1_000 }],
      key,
    })

    const other = await pay(north, {
      amountCents: 1_000,
      shares: [{ documentId: second.id, amountCents: 1_000 }],
      key,
    }).expect(422)

    expect((other.body as { message: string }).message).toBe(
      'Aus diesem Formular ist schon eine andere Zahlung erfasst worden. Bitte die Seite neu laden.',
    )
  })

  it('records a payment at an invoice once, though the invoice is paid by then', async () => {
    const invoice = await issued(north)
    const body = { amountCents: gross, receivedOn: today, key: newId() }
    const first = await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', north.office)
      .send(body)
      .expect(201)
    const second = await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', north.office)
      .send(body)
      .expect(201)

    expect((second.body as { payment: { id: string } }).payment.id).toBe(
      (first.body as { payment: { id: string } }).payment.id,
    )
  })

  it('binds the key at the card to its invoice: the same key at another invoice is another payment', async () => {
    const paidUp = await issued(north)
    const stillOpen = await issued(north)

    await paid(north, {
      amountCents: gross,
      shares: [{ documentId: paidUp.id, amountCents: gross }],
    })

    const body = { amountCents: 1_000, receivedOn: today, key: newId() }

    // All of it credit: the invoice asks for nothing any more.
    const recorded = await http()
      .post(`/documents/${paidUp.id}/payments`)
      .set('x-test-identity', north.office)
      .send(body)
      .expect(201)
    const elsewhere = await http()
      .post(`/documents/${stillOpen.id}/payments`)
      .set('x-test-identity', north.office)
      .send(body)
      .expect(201)

    expect((elsewhere.body as { payment: { id: string } }).payment.id).not.toBe(
      (recorded.body as { payment: { id: string } }).payment.id,
    )

    const again = await http()
      .post(`/documents/${paidUp.id}/payments`)
      .set('x-test-identity', north.office)
      .send(body)
      .expect(201)

    expect((again.body as { payment: { id: string } }).payment.id).toBe(
      (recorded.body as { payment: { id: string } }).payment.id,
    )
  })

  it('takes a payment at an invoice of a customer marked deleted, but no new credit for it', async () => {
    const leaving = await business('Elektro Abschied GmbH', { chart: 'skr03' })
    const invoice = await issued(leaving)

    await admin.query('update customers set deleted_at = now() where id = $1', [leaving.customerId])

    // What the invoice still asks for is paid all the same.
    await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', leaving.office)
      .send({ amountCents: 1_000, receivedOn: today })
      .expect(201)

    const beyond = 'Ein Kunde, der als gelöscht markiert ist, bekommt kein neues Guthaben.'
    const refused = await pay(leaving, { amountCents: 1_000, shares: [] }).expect(422)

    expect((refused.body as { message: string }).message).toContain(beyond)
    expect((refused.body as { message: string }).message).toContain('den Kunden neu anlegen')

    // Nor what goes beyond the invoice, at the card or spread over it.
    const atCard = await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', leaving.office)
      .send({ amountCents: gross + 500, receivedOn: today })
      .expect(422)

    expect((atCard.body as { message: string }).message).toContain(beyond)

    const spread = await pay(leaving, {
      amountCents: 9_000,
      shares: [{ documentId: invoice.id, amountCents: 1 }],
    }).expect(422)

    expect((spread.body as { message: string }).message).toContain(beyond)
    expect((await openItemsOf(leaving)).credits).toEqual([])
  })

  it.each(['marked deleted', 'restricted'] as const)(
    'answers with a payment written before its customer was %s, and takes no other',
    async (how) => {
      const one = await business(`Elektro Wiederholung ${how} GmbH`, { chart: 'skr03' })
      const invoice = await issued(one)
      const sent = {
        amountCents: gross + 500,
        shares: [{ documentId: invoice.id, amountCents: gross }],
        key: newId<'payment'>(),
      }
      const alone = { amountCents: 700, shares: [], key: newId<'payment'>() }
      const first = await paid(one, sent)
      const second = await paid(one, alone)

      if (how === 'restricted') {
        await restricted(one)
      } else {
        await admin.query('update customers set deleted_at = now() where id = $1', [one.customerId])
      }

      // The answers got lost, and the form sends the same again.
      expect((await paid(one, sent)).payment.id).toBe(first.payment.id)
      expect((await paid(one, alone)).payment.id).toBe(second.payment.id)
      await pay(one, { ...alone, key: newId<'payment'>() }).expect(422)

      const { rows } = await admin.query<{ count: string }>(
        'select count(*) from payments where tenant_id = $1',
        [one.id],
      )

      expect(rows[0]?.count).toBe('2')
    },
  )

  it('refuses a key that is none', async () => {
    const refused = await pay(north, { amountCents: 1_000, shares: [], key: 'nochmal' }).expect(422)

    expect((refused.body as { message: string }).message).toBe(
      'Die Kennung des Formulars ist keine gültige Kennung.',
    )
  })

  it('sets a credit off and pays one back once each', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, { amountCents: 20_000, shares: [] })
    const setOff = { documentId: invoice.id, amountCents: 12_000, on: today, key: newId() }
    const refund = { amountCents: 8_000, on: today, key: newId() }

    for (const [path, body] of [
      ['set-offs', setOff],
      ['refunds', refund],
    ] as const) {
      const first = await http()
        .post(`/payments/${payment.id}/${path}`)
        .set('x-test-identity', north.office)
        .send(body)
        .expect(201)
      const second = await http()
        .post(`/payments/${payment.id}/${path}`)
        .set('x-test-identity', north.office)
        .send(body)
        .expect(201)

      expect((second.body as { id: string }).id).toBe((first.body as { id: string }).id)
    }

    const { rows } = await admin.query<{ n: number }>(
      'select count(*)::int as n from payment_allocations where payment_id = $1',
      [payment.id],
    )

    expect(rows).toEqual([{ n: 2 }])

    const other = await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send({ ...refund, amountCents: 7_000 })
      .expect(422)

    expect((other.body as { message: string }).message).toBe(
      'Aus diesem Formular ist schon etwas anderes erfasst worden. Bitte die Seite neu laden.',
    )
  })
})

describe('reversing a payment', () => {
  it('reverses each of its bookings, opens its invoices again and takes its credit', async () => {
    const invoice = await issued(east)
    const { payment } = await paid(east, {
      amountCents: 150_000,
      shares: [{ documentId: invoice.id, amountCents: 100_000 }],
    })

    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', east.office)
      .expect(200)

    const bookings = await bookingsOfPayment(payment.id)
    const regular = bookings.filter((entry) => entry.kind === 'regular')
    const reversals = bookings.filter((entry) => entry.kind === 'reversal')

    expect(regular).toHaveLength(2)
    expect(reversals.map((entry) => entry.reverses_id).sort()).toEqual(
      regular.map((entry) => entry.id).sort(),
    )

    const items = await openItemsOf(east)

    expect(items.invoices.find((item) => item.documentId === invoice.id)?.openCents).toBe(gross)
    expect(items.credits.some((credit) => credit.paymentId === payment.id)).toBe(false)
    expect(await balanceOf(east, '1766')).toBeLessThan(0)

    // What was its credit is gone with it: nothing is set off or paid back from it.
    for (const [path, body] of [
      ['set-offs', { documentId: invoice.id, amountCents: 1_000, on: today }],
      ['refunds', { amountCents: 1_000, on: today }],
    ] as const) {
      const refused = await http()
        .post(`/payments/${payment.id}/${path}`)
        .set('x-test-identity', east.office)
        .send(body)
        .expect(422)

      expect((refused.body as { message: string }).message).toBe('Die Zahlung ist storniert.')
    }
  })
})

describe('a refund sent again after its payment was reversed', () => {
  it('answers with the refund the first request wrote', async () => {
    const { payment } = await paid(north, { amountCents: 5_000, shares: [] })
    const refund = { amountCents: 2_000, on: today, key: newId() }
    const first = await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send(refund)
      .expect(201)

    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({ creditCents: 3_000 })
      .expect(200)

    const again = await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', north.office)
      .send(refund)
      .expect(201)

    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id)
  })
})

describe('a set-off sent again after its payment was reversed', () => {
  it('answers with the set-off the first request wrote', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, { amountCents: 5_000, shares: [] })
    const setOff = { documentId: invoice.id, amountCents: 2_000, on: today, key: newId() }
    const first = await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send(setOff)
      .expect(201)

    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({ creditCents: 3_000 })
      .expect(200)

    const again = await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send(setOff)
      .expect(201)

    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id)
  })
})

describe('reversing a payment while its credit is set off', () => {
  it('is refused once the set-off went to an invoice it had not locked', async () => {
    const first = await issued(north)
    const second = await issued(north)
    const { payment } = await paid(north, {
      amountCents: 10_000,
      shares: [{ documentId: first.id, amountCents: 4_000 }],
    })
    // A set-off at the same moment: it holds the other invoice and the payment.
    const settingOff = await admin.connect()

    try {
      await settingOff.query('begin')
      await settingOff.query("select set_config('app.tenant_id', $1, true)", [north.id])
      await settingOff.query("select set_config('app.user_id', 'lena', true)")
      await settingOff.query('select 1 from documents where id = $1 for update', [second.id])
      await settingOff.query('select 1 from payments where id = $1 for update', [payment.id])

      const reversing = Promise.resolve(
        http().post(`/payments/${payment.id}/reversal`).set('x-test-identity', north.office),
      )

      await untilWaiting(admin, reversing)
      await settingOff.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 1000, $4)`,
        [north.id, payment.id, second.id, today],
      )
      await settingOff.query('commit')

      const answer = await reversing

      expect(answer.status).toBe(422)
      expect((answer.body as { message: string }).message).toContain(
        'Die Zahlung wurde eben noch verrechnet.',
      )
    } finally {
      await settingOff.query('rollback').catch(() => undefined)
      settingOff.release()
    }
  })
})

describe('the same payment sent again while the first still waits', () => {
  it('waits for it and answers with the one payment', async () => {
    const invoice = await issued(north)
    const key = newId<'payment'>()
    const body = {
      amountCents: gross,
      shares: [{ documentId: invoice.id, amountCents: gross }],
      key,
    }
    // Something else holds the invoice, so that both requests wait for it.
    let holder = 0
    const holding = hold(database, north.id, async (tx) => {
      await tx.execute(sql`select 1 from documents where id = ${invoice.id} for update`)
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)

      holder = rows[0]?.pid ?? 0
    })

    await holding.open

    const first = Promise.resolve(pay(north, body))

    await untilWaiting(admin, first)

    const second = Promise.resolve(pay(north, body))
    // The sessions that wait for the hold: the first request for the invoice,
    // the second for it or for the first. Both, or the test fails before it
    // lets go; afterEach releases the hold then.
    const deadline = Date.now() + 2000
    let waiting = 0

    while (Date.now() < deadline) {
      const { rows } = await admin.query<{ waiting: number }>(
        `with blocked as (
           select pid, pg_blocking_pids(pid) as by
             from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock')
         select count(*)::int as waiting
           from blocked w
          where $1 = any(w.by)
             or exists (select 1 from blocked f where f.pid = any(w.by) and $1 = any(f.by))`,
        [holder],
      )

      waiting = rows[0]?.waiting ?? 0

      if (waiting >= 2) {
        break
      }

      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    expect(waiting).toBe(2)
    holding.release()
    await holding.done

    const answers = await Promise.all([first, second])

    expect(answers.map((answer) => answer.status)).toEqual([201, 201])
    const [one, two] = answers.map(
      (answer) => (answer.body as { payment: { id: string } }).payment.id,
    )

    expect(two).toBe(one)
  })
})

describe('a payment while its customer is being deleted', () => {
  it('waits for the customer, locked as deleting locks it, and then finds it gone', async () => {
    const reed = await business('Elektro Ried GmbH')
    const deleting = await admin.connect()

    try {
      // What deleting a customer does first: lock it, then mark it.
      await deleting.query('begin')
      await deleting.query('select 1 from customers where id = $1 for update', [reed.customerId])
      await deleting.query('update customers set deleted_at = now() where id = $1', [
        reed.customerId,
      ])

      const paying = Promise.resolve(pay(reed, { amountCents: 1_000, shares: [] }))
      let finished = false

      void paying.then(() => {
        finished = true
      })
      await untilWaiting(admin, paying)

      expect(finished).toBe(false)

      await deleting.query('commit')

      const answer = await paying

      expect(answer.status).toBe(422)
      expect((answer.body as { message: string }).message).toContain('als gelöscht markiert')
    } finally {
      await deleting.query('rollback').catch(() => undefined)
      deleting.release()
    }
  })
})

describe('reversing a payment while a final invoice is issued', () => {
  it('waits for the invoice it went to, locked as issuing locks it, before it checks', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, {
      amountCents: 1_000,
      shares: [{ documentId: invoice.id, amountCents: 1_000 }],
    })
    // What issuing a final invoice holds on the invoices it takes off.
    const issuing = hold(database, north.id, (tx) =>
      tx.execute(sql`select 1 from documents where id = ${invoice.id} for share`),
    )

    await issuing.open

    const reversing = Promise.resolve(
      http().post(`/payments/${payment.id}/reversal`).set('x-test-identity', north.office),
    )
    let finished = false

    void reversing.then(() => {
      finished = true
    })
    await untilWaiting(admin, reversing)

    // Still waiting while the invoice is held: without its lock it would be done.
    expect(finished).toBe(false)

    issuing.release()
    await issuing.done

    expect((await reversing).status).toBe(200)
  })
})

describe('a payment from before the open items', () => {
  it('is booked once, with the part of its invoice worked out', async () => {
    const west = await business('Elektro West GmbH', { chart: 'skr03', cash: true })
    const invoice = await issued(west)
    const legacy = newId<'payment'>()

    // As migration 0167 leaves one recorded after the chart was chosen.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 100000, $4, 'pending')`,
      [legacy, west.id, west.customerId, today],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 100000, $4)`,
      [west.id, legacy, invoice.id, today],
    )

    expect(
      await database.forTenant({ tenantId: west.id }, (tx) => bookPendingPayments(tx, west.id)),
    ).toBe(1)
    expect(
      await database.forTenant({ tenantId: west.id }, (tx) => bookPendingPayments(tx, west.id)),
    ).toBe(0)
    expect((await bookingsOfPayment(legacy)).map((entry) => entry.lines)).toEqual([
      [
        { account: '1200', side: 'debit', amount_cents: 100_000 },
        { account: '1400', side: 'credit', amount_cents: 100_000 },
      ],
      [
        { account: '1766', side: 'debit', amount_cents: 15_966 },
        { account: '1776', side: 'credit', amount_cents: 15_966 },
      ],
    ])
    expect(
      (
        await admin.query<{ journal: string; split: { grossCents: number } }>(
          `select p.journal, a.split from payments p join payment_allocations a on a.payment_id = p.id
            where p.id = $1`,
          [legacy],
        )
      ).rows,
    ).toMatchObject([{ journal: 'booked', split: { grossCents: 100_000 } }])
  })

  it('is booked also where completing the older ones fails', async () => {
    const rhein = await business('Elektro Rhein GmbH', { chart: 'skr03', cash: true })
    const said: unknown[] = []

    for (const journal of ['outside', 'pending']) {
      const invoice = await issued(rhein)
      const id = newId<'payment'>()

      await admin.query(
        `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
           values ($1, $2, $3, 100000, $4, $5)`,
        [id, rhein.id, rhein.customerId, today, journal],
      )
      await admin.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
           values ($1, $2, 'invoice', $3, 100000, $4)`,
        [rhein.id, id, invoice.id, today],
      )
    }

    // Somebody else holds the older invoice, and the start waits for no more than a moment.
    const other = await admin.connect()

    try {
      await other.query('begin')
      await other.query(
        `select 1 from documents d where d.tenant_id = $1 and exists (
           select 1 from payment_allocations a join payments p on p.id = a.payment_id
            where a.document_id = d.id and p.journal = 'outside') for update`,
        [rhein.id],
      )
      await admin.query("alter role opengewerk_app set lock_timeout = '200ms'")

      const impatient = Database.connect(applicationDatabaseUrl())

      try {
        const booked = await bookPendingPaymentsEverywhere(impatient, (tenantId) => {
          said.push(tenantId)
        })

        expect(booked.get(rhein.id)).toBe(1)
        expect(said).toEqual([rhein.id])
      } finally {
        await impatient.close()
      }
    } finally {
      await admin.query('alter role opengewerk_app reset lock_timeout')
      await other.query('rollback')
      other.release()
    }
  })

  it('gets its part worked out where it stays outside the journal, and counts in the EÜR', async () => {
    const harz = await business('Elektro Harz GmbH', { chart: 'skr03', cash: true })
    const invoice = await issued(harz)
    const legacy = newId<'payment'>()
    // A year whose form is on board, whenever this runs.
    const received = '2026-09-20'
    const receipts = async () => {
      const answer = await http()
        .get('/income-statements/2026')
        .set('x-test-identity', as(harz.id, 'owner'))
        .expect(200)
      const { statement } = answer.body as { statement: { incomeCents: number } }

      return statement.incomeCents
    }

    // As migration 0167 leaves one received before the chart was chosen.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 100000, $4, 'outside')`,
      [legacy, harz.id, harz.customerId, received],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 100000, $4)`,
      [harz.id, legacy, invoice.id, received],
    )
    expect(await receipts()).toBe(0)

    await bookPendingPaymentsEverywhere(database)

    expect(await receipts()).toBe(100_000)
    expect(await bookingsOfPayment(legacy)).toEqual([])
    expect(
      (await admin.query('select journal from payments where id = $1', [legacy])).rows,
    ).toEqual([{ journal: 'outside' }])
  })

  it('is booked as money in alone when 0167 made it credit, and shows as credit', async () => {
    const east = await business('Elektro Ost GmbH', { chart: 'skr03', cash: true })
    const legacy = newId<'payment'>()

    // As migration 0167 leaves one recorded on a progress invoice after its
    // final invoice: no allocation, all of it credit.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 50000, $4, 'pending')`,
      [legacy, east.id, east.customerId, today],
    )

    expect(
      await database.forTenant({ tenantId: east.id }, (tx) => bookPendingPayments(tx, east.id)),
    ).toBe(1)
    expect((await bookingsOfPayment(legacy)).map((entry) => entry.lines)).toEqual([
      [
        { account: '1200', side: 'debit', amount_cents: 50_000 },
        { account: '1400', side: 'credit', amount_cents: 50_000 },
      ],
    ])
    expect(
      (await openItemsOf(east)).credits.map((credit) => [credit.paymentId, credit.creditCents]),
    ).toEqual([[legacy, 50_000]])
  })
})

describe('the payments from before, booked while a credit is set off', () => {
  it('lock their invoices before themselves, as setting off does', async () => {
    const rhine = await business('Elektro Rhein GmbH', { chart: 'skr03', cash: true })
    const invoice = await issued(rhine)
    const legacy = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 100000, $4, 'pending')`,
      [legacy, rhine.id, rhine.customerId, today],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 100000, $4)`,
      [rhine.id, legacy, invoice.id, today],
    )

    // What setting a credit off holds first: the invoice.
    const settingOff = hold(database, rhine.id, (tx) =>
      tx.execute(sql`select 1 from documents where id = ${invoice.id} for update`),
    )

    await settingOff.open

    const booking = database.forTenant({ tenantId: rhine.id }, (tx) =>
      bookPendingPayments(tx, rhine.id),
    )

    await untilWaiting(admin, booking)

    // Waiting for the invoice, it holds no payment yet, so setting off can
    // take the payment next instead of waiting in a circle.
    const free = await admin.query('select id from payments where id = $1 for update nowait', [
      legacy,
    ])

    expect(free.rows).toHaveLength(1)

    settingOff.release()
    await settingOff.done

    expect(await booking).toBe(1)
  })
})

describe('a payment from before with a credit set off before it was booked', () => {
  it('is booked once, and the set-off is not booked a second time', async () => {
    const river = await business('Elektro Neckar GmbH', { chart: 'skr03', cash: true })
    const invoice = await issued(river)
    const later = await issued(river)
    const legacy = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 150000, $4, 'pending')`,
      [legacy, river.id, river.customerId, today],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 100000, $4)`,
      [river.id, legacy, invoice.id, today],
    )
    await http()
      .post(`/payments/${legacy}/set-offs`)
      .set('x-test-identity', river.office)
      .send({ documentId: later.id, amountCents: 50_000, on: today })
      .expect(201)

    expect(
      await database.forTenant({ tenantId: river.id }, (tx) => bookPendingPayments(tx, river.id)),
    ).toBe(1)

    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from journal_entries e join payment_allocations a on a.id = e.allocation_id
        where a.payment_id = $1 and a.document_id = $2 and e.kind = 'regular'`,
      [legacy, later.id],
    )

    expect(rows).toEqual([{ n: 1 }])
  })
})

describe('reversing a payment the person saw with more credit', () => {
  it('is refused once part of the credit went somewhere since', async () => {
    const invoice = await issued(north)
    const { payment } = await paid(north, { amountCents: 20_000, shares: [] })

    await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: invoice.id, amountCents: 5_000, on: today })
      .expect(201)

    const stale = await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({ creditCents: 20_000 })
      .expect(422)

    expect((stale.body as { message: string }).message).toBe(
      'Aus der Zahlung ist inzwischen etwas verrechnet oder zurückgezahlt worden. Bitte die Seite neu laden und noch einmal stornieren.',
    )

    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', north.office)
      .send({ creditCents: 15_000 })
      .expect(200)
  })
})

describe('the payments from before, at the start of the server', () => {
  it('are booked in every business, and one that fails keeps the next from nothing', async () => {
    const broken = await business('Elektro Kaputt GmbH', { chart: 'skr03' })
    const fine = await business('Elektro Heil GmbH', { chart: 'skr03', cash: true })
    const document = newId<'document'>()
    const brokenPayment = newId<'payment'>()
    const finePayment = newId<'payment'>()
    const invoice = await issued(fine)

    // An issued invoice whose snapshot holds no figures, which no route writes.
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, document_date)
         values ($1, $2, $3, 'final_invoice', 'draft', '2026-09-18')`,
      [document, broken.id, broken.customerId],
    )
    await admin.query(
      `update documents set status = 'issued', number = 'RE-2026-9999', issued_at = now() where id = $1`,
      [document],
    )
    await admin.query(
      `insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, '{}')`,
      [broken.id, document],
    )

    for (const [tenant, customerId, payment, documentId] of [
      [broken.id, broken.customerId, brokenPayment, document],
      [fine.id, fine.customerId, finePayment, invoice.id],
    ] as const) {
      await admin.query(
        `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
           values ($1, $2, $3, 1000, $4, 'pending')`,
        [payment, tenant, customerId, today],
      )
      await admin.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
           values ($1, $2, 'invoice', $3, 1000, $4)`,
        [tenant, payment, documentId, today],
      )
    }

    const failed: string[] = []
    const booked = await bookPendingPaymentsEverywhere(database, (tenantId) => {
      failed.push(tenantId)
    })

    expect(failed).toEqual([broken.id])
    expect(booked.get(fine.id)).toBe(1)
    expect(
      (
        await admin.query<{ id: string; journal: string }>(
          'select id, journal from payments where id = any($1) order by journal',
          [[brokenPayment, finePayment]],
        )
      ).rows,
    ).toEqual([
      { id: finePayment, journal: 'booked' },
      { id: brokenPayment, journal: 'pending' },
    ])
  })
})

describe('cancelling a final invoice whose payment paid the progress invoice it takes off', () => {
  /** The final invoice that takes a progress invoice off, issued with what came in on it. */
  async function finalOf(
    of: Business,
    progress: DocumentRow,
    receivedCents = gross,
  ): Promise<DocumentRow> {
    const final = (
      await http()
        .post(`/documents/${progress.id}/successors`)
        .set('x-test-identity', of.office)
        .send({ kind: 'final_invoice' })
        .expect(201)
    ).body as DocumentRow

    await http()
      .patch(`/documents/${final.id}`)
      .set('x-test-identity', of.office)
      .send(period)
      .expect(200)
    await http()
      .post(`/documents/${final.id}/lines`)
      .set('x-test-identity', of.office)
      .send({
        designation: 'Messung',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)

    return (
      await http()
        .post(`/documents/${final.id}/issue`)
        .set('x-test-identity', of.office)
        .send({ received: { [progress.number ?? '']: receivedCents } })
        .expect(201)
    ).body as DocumentRow
  }

  /** A payment on a progress invoice, its credit set off against the final invoice that takes it off. */
  async function entangled(setup: Parameters<typeof business>[1] = {}) {
    const of = await business('Elektro Kreuz GmbH', setup)
    const progress = await issued(of, 'progress_invoice')
    const { payment } = await paid(of, {
      amountCents: gross + 15_000,
      shares: [{ documentId: progress.id, amountCents: gross }],
    })
    const final = await finalOf(of, progress)

    await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', of.office)
      .send({ documentId: final.id, amountCents: 5_000, on: today })
      .expect(201)

    return { of, progress, final, payment }
  }

  it('takes the payment along once it is confirmed by name, and only then', async () => {
    const { of, progress, final, payment } = await entangled()

    // Neither goes back by itself: the final invoice takes off what the
    // payment paid, and the payment is on the final invoice.
    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)

    const asked = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(409)

    expect((asked.body as { reversing: string[] }).reversing).toEqual([payment.id])
    expect((asked.body as { message: string }).message).toContain('nur zusammen mit ihr stornieren')

    const credits = (asked.body as { credits: Record<string, number> }).credits

    expect(credits).toEqual({ [payment.id]: 10_000 })

    // A list that names another payment confirms nothing, nor one without the credit.
    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: [newId<'payment'>()], credits })
      .expect(409)
    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: [payment.id] })
      .expect(409)

    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: [payment.id], credits })
      .expect(201)

    const { rows } = await admin.query<{ reversed: boolean }>(
      'select reversed_at is not null as reversed from payments where id = $1',
      [payment.id],
    )

    expect(rows).toEqual([{ reversed: true }])
    // The progress invoice asks again for what the payment had paid on it.
    expect(
      (await openItemsOf(of)).invoices.find((item) => item.documentId === progress.id)?.openCents,
    ).toBe(gross)
  })

  it('refuses a claim set off against a claim without waiting for it (#1318)', async () => {
    const { of } = await entangled()
    const [first, second] = [newId<'payment'>(), newId<'payment'>()]

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
         values ('${first}', '${of.id}', '${of.customerId}', 5000, '${today}', 'outside', '${today}', now(), true),
                ('${second}', '${of.id}', '${of.customerId}', 5000, '${today}', 'outside', '${today}', now(), true);
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${of.id}', '${first}', 'refund', 2000, '${today}'), ('${of.id}', '${second}', 'refund', 2000, '${today}');
       commit;`,
    )

    // The other way round at the same moment, as it holds its own side.
    const other = hold(database, of.id, (tx) =>
      tx.execute(sql`select 1 from payments where id = ${second} for no key update`),
    )

    await other.open

    const setting = Promise.resolve(
      http()
        .post(`/payments/${first}/claim-set-offs`)
        .set('x-test-identity', of.office)
        .send({ claimPaymentId: second, amountCents: 1_000, on: today }),
    )
    const answer = await Promise.race([
      setting,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ])

    expect(answer?.status).toBe(422)
    expect((answer?.body as { message?: string } | undefined)?.message).toContain('storniert')
    other.release()
    await other.done
    await setting
  })

  it('says of a payment to the bank that covers a claim that the claim is open again (#1318)', async () => {
    const { of, final, payment } = await entangled()
    const claimed = newId<'payment'>()

    // A refund that stayed when the cash book reversed its payment.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
         values ('${claimed}', '${of.id}', '${of.customerId}', 5000, '${today}', 'outside', '${today}', now(), true);
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${of.id}', '${claimed}', 'refund', 2000, '${today}');
       commit;`,
    )
    await http()
      .post(`/payments/${payment.id}/claim-set-offs`)
      .set('x-test-identity', of.office)
      .send({ claimPaymentId: claimed, amountCents: 2_000, on: today })
      .expect(201)

    const asked = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(409)
    const { message, ...going } = asked.body as {
      message: string
      reversing: string[]
      credits: Record<string, number>
      claims: Record<string, number>
    }

    expect(message).toMatch(
      /Davon sind 20,00\s€ mit einer Forderung an den Kunden verrechnet; dieser Betrag ist danach wieder offen/,
    )
    expect(going.claims).toEqual({ [payment.id]: 2_000 })

    // Confirmed without the claim, as before it was covered, it asks again.
    for (const claims of [undefined, { [payment.id]: 0 }, { [payment.id]: 1_000 }]) {
      await http()
        .post(`/documents/${final.id}/cancellation`)
        .set('x-test-identity', of.office)
        .send({ reversing: going.reversing, credits: going.credits, claims })
        .expect(409)
    }

    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: going.reversing, credits: going.credits, claims: going.claims })
      .expect(201)

    const items = (await openItemsOf(of)) as unknown as {
      claims: { paymentId: string; openCents: number }[]
    }

    expect(items.claims).toEqual([
      expect.objectContaining({ paymentId: claimed, openCents: 2_000 }),
    ])
  })

  it('refuses the payment at once while the final invoice is held, rather than wait for it', async () => {
    const { of, final, payment } = await entangled()
    // As a cancellation of the final invoice holds it.
    const cancelling = hold(database, of.id, (tx) =>
      tx.execute(sql`select 1 from documents where id = ${final.id} for update`),
    )

    await cancelling.open

    const reversal = Promise.resolve(
      http().post(`/payments/${payment.id}/reversal`).set('x-test-identity', of.office),
    )
    const answer = await Promise.race([
      reversal,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ])

    expect(answer?.status).toBe(422)

    cancelling.release()
    await cancelling.done
    await reversal
  })

  // Held by recording a payment or issuing, the progress invoice; the customer
  // by any change of him, which waits for the counters the cancellation holds
  // from its first write on (#1318).
  it.each([
    ['another invoice of the payment', 'progress'],
    ['the customer', 'customer'],
  ] as const)('asks to try again rather than wait when %s is held', async (_, held) => {
    const { of, progress, final, payment } = await entangled()
    const recording = hold(database, of.id, (tx) =>
      tx.execute(
        held === 'customer'
          ? sql`update customers set phone = '040 1' where id = ${of.customerId}`
          : sql`select 1 from documents where id = ${progress.id} for update`,
      ),
    )

    await recording.open

    const cancelling = Promise.resolve(
      http()
        .post(`/documents/${final.id}/cancellation`)
        .set('x-test-identity', of.office)
        .send({ reversing: [payment.id], credits: { [payment.id]: 10_000 } }),
    )
    const answer = await Promise.race([
      cancelling,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ])

    expect(answer?.status).toBe(409)
    expect((answer?.body as { message?: string } | undefined)?.message).toContain(
      'noch einmal stornieren',
    )

    recording.release()
    await recording.done
    await cancelling
  })

  it('refuses at once a payment another final invoice keeps as well, without asking', async () => {
    const of = await business('Elektro Zweimal GmbH')
    const first = await issued(of, 'progress_invoice')
    const second = await issued(of, 'progress_invoice')
    const { payment } = await paid(of, {
      amountCents: 2 * gross + 10_000,
      shares: [
        { documentId: first.id, amountCents: gross },
        { documentId: second.id, amountCents: gross },
      ],
    })
    const firstFinal = await finalOf(of, first)

    // Bound to the first final invoice alone yet, the credit goes to it.
    await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', of.office)
      .send({ documentId: firstFinal.id, amountCents: 5_000, on: today })
      .expect(201)

    const secondFinal = await finalOf(of, second)
    const refused = await http()
      .post(`/documents/${firstFinal.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(422)

    expect((refused.body as { message: string }).message).toContain(
      `Schlussrechnung ${secondFinal.number ?? ''} zieht ab`,
    )
  })

  it('says of a payment reversed before its final invoice that it is reversed', async () => {
    const of = await business('Elektro Zurück GmbH')
    const progress = await issued(of, 'progress_invoice')
    const { payment } = await paid(of, {
      amountCents: gross,
      shares: [{ documentId: progress.id, amountCents: gross }],
    })

    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(200)
    await finalOf(of, progress, 0)

    const again = await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)

    expect((again.body as { message: string }).message).toBe('Die Zahlung ist schon storniert.')
  })

  it('takes nothing along a refund recorded since the office was asked', async () => {
    const { of, final, payment } = await entangled()
    const asked = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(409)
    const credits = (asked.body as { credits: Record<string, number> }).credits

    await http()
      .post(`/payments/${payment.id}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 10_000, on: today })
      .expect(201)

    // Asked again, with the credit of now.
    const again = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: [payment.id], credits })
      .expect(409)

    expect((again.body as { credits: Record<string, number> }).credits).toEqual({
      [payment.id]: 0,
    })

    const { rows } = await admin.query<{ status: string }>(
      'select status from documents where id = $1',
      [final.id],
    )

    expect(rows).toEqual([{ status: 'issued' }])
  })

  it('asks to try again rather than wait while a refund holds the payment', async () => {
    const { of, final, payment } = await entangled()
    // A refund that holds the payment while it is written, as paying back does.
    const refunding = await admin.connect()

    try {
      await refunding.query('begin')
      await refunding.query("select set_config('app.tenant_id', $1, true)", [of.id])
      await refunding.query("select set_config('app.user_id', 'lena', true)")
      await refunding.query('select 1 from payments where id = $1 for update', [payment.id])
      await refunding.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
           values ($1, $2, 'refund', 10000, $3)`,
        [of.id, payment.id, today],
      )

      const cancelling = Promise.resolve(
        http()
          .post(`/documents/${final.id}/cancellation`)
          .set('x-test-identity', of.office)
          .send({ reversing: [payment.id], credits: { [payment.id]: 10_000 } }),
      )
      const answer = await Promise.race([
        cancelling,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ])

      expect(answer?.status).toBe(409)
      expect((answer?.body as { message?: string } | undefined)?.message).toContain(
        'noch einmal stornieren',
      )

      await refunding.query('commit')
      await cancelling
    } finally {
      await refunding.query('rollback').catch(() => undefined)
      refunding.release()
    }

    const { rows } = await admin.query<{ status: string }>(
      'select status from documents where id = $1',
      [final.id],
    )

    expect(rows).toEqual([{ status: 'issued' }])
  })

  it('takes nothing along while another payment is on the final invoice', async () => {
    const { of, final, payment } = await entangled()

    await paid(of, { amountCents: 1_000, shares: [{ documentId: final.id, amountCents: 1_000 }] })

    const asked = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({ reversing: [payment.id], credits: { [payment.id]: 10_000 } })
      .expect(409)

    expect((asked.body as { message: string }).message).toContain('Zahlungen erfasst')

    const { rows } = await admin.query<{ status: string; reversed: boolean }>(
      `select d.status, p.reversed_at is not null as reversed
         from documents d, payments p where d.id = $1 and p.id = $2`,
      [final.id, payment.id],
    )

    expect(rows).toEqual([{ status: 'issued', reversed: false }])
  })

  it('sets the credit of a payment a final invoice binds off against no other final invoice', async () => {
    const of = await business('Elektro Kreuz Zwei GmbH')
    const first = await issued(of, 'progress_invoice')
    const second = await issued(of, 'progress_invoice')
    const { payment } = await paid(of, {
      amountCents: gross + 10_000,
      shares: [{ documentId: first.id, amountCents: gross }],
    })
    const firstFinal = await finalOf(of, first)
    const secondFinal = await finalOf(of, second, 0)
    const refused = await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', of.office)
      .send({ documentId: secondFinal.id, amountCents: 5_000, on: today })
      .expect(422)

    expect((refused.body as { message: string }).message).toContain(
      `Schlussrechnung ${firstFinal.number ?? ''} abzieht`,
    )
    // Against its own final invoice it goes.
    await http()
      .post(`/payments/${payment.id}/set-offs`)
      .set('x-test-identity', of.office)
      .send({ documentId: firstFinal.id, amountCents: 5_000, on: today })
      .expect(201)
  })

  it('sets the credit of a payment two final invoices bind off against neither', async () => {
    const of = await business('Elektro Doppel GmbH')
    const first = await issued(of, 'progress_invoice')
    const second = await issued(of, 'progress_invoice')
    const { payment } = await paid(of, {
      amountCents: 2 * gross + 10_000,
      shares: [
        { documentId: first.id, amountCents: gross },
        { documentId: second.id, amountCents: gross },
      ],
    })

    for (const final of [await finalOf(of, first), await finalOf(of, second)]) {
      await http()
        .post(`/payments/${payment.id}/set-offs`)
        .set('x-test-identity', of.office)
        .send({ documentId: final.id, amountCents: 5_000, on: today })
        .expect(422)
    }
  })

  it('reverses every booking of the payment it takes along, in one request', async () => {
    const { of, final, payment } = await entangled({ chart: 'skr03', cash: true })
    const asked = await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(409)

    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', of.office)
      .send({
        reversing: [payment.id],
        credits: (asked.body as { credits: Record<string, number> }).credits,
      })
      .expect(201)

    const bookings = await bookingsOfPayment(payment.id)
    const regular = bookings.filter((entry) => entry.kind === 'regular')
    const net = new Map<string, number>()

    for (const entry of bookings) {
      for (const line of entry.lines) {
        net.set(
          line.account,
          (net.get(line.account) ?? 0) +
            (line.side === 'debit' ? line.amount_cents : -line.amount_cents),
        )
      }
    }

    // The money in, the tax of the progress invoice and the set-off: each
    // with its reversal, and nothing of the payment left on any account.
    expect(regular.length).toBeGreaterThan(1)
    expect(bookings.filter((entry) => entry.kind === 'reversal')).toHaveLength(regular.length)
    expect([...net.values()].every((cents) => cents === 0)).toBe(true)
  })

  it('takes nothing along for whoever may cancel invoices but not write payments', async () => {
    const { of, final, payment } = await entangled()
    const issuer = JSON.stringify({
      userId: 'ines',
      tenantId: of.id,
      roles: ['office'],
      rights: ['document.read', 'document.write', 'document.issue'],
    })

    await http()
      .post(`/documents/${final.id}/cancellation`)
      .set('x-test-identity', issuer)
      .send({ reversing: [payment.id] })
      .expect(403)
  })
})

describe('cancelling a final invoice while its late payment is held', () => {
  it('books on the payment without waiting for whoever pays back or sets off its credit', async () => {
    const progress = await issued(north, 'progress_invoice')
    const { payment } = await paid(north, {
      amountCents: 60_000,
      receivedOn: '2026-10-05',
      shares: [{ documentId: progress.id, amountCents: 50_000 }],
    })
    const final = (
      await http()
        .post(`/documents/${progress.id}/successors`)
        .set('x-test-identity', north.office)
        .send({ kind: 'final_invoice' })
        .expect(201)
    ).body as DocumentRow

    await http()
      .patch(`/documents/${final.id}`)
      .set('x-test-identity', north.office)
      .send(period)
      .expect(200)
    await http()
      .post(`/documents/${final.id}/lines`)
      .set('x-test-identity', north.office)
      .send({
        designation: 'Messung',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await http()
      .post(`/documents/${final.id}/issue`)
      .set('x-test-identity', north.office)
      .send({ received: { [progress.number ?? '']: 50_000 } })
      .expect(201)

    // As paying back or setting off its credit holds the payment.
    const refunding = hold(database, north.id, (tx) => lockedPayment(tx, payment.id))

    await refunding.open

    // The cancellation gives the tax of the late payment back with a booking
    // that names the payment.
    const cancelling = Promise.resolve(
      http().post(`/documents/${final.id}/cancellation`).set('x-test-identity', north.office),
    )
    const answer = await Promise.race([
      cancelling,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ])

    expect(answer?.status).toBe(201)

    refunding.release()
    await refunding.done
    await cancelling
  })
})

describe('a final invoice under accrual accounting', () => {
  it('books with the work the tax of a progress payment that came after it, and reverses that payment’s booking', async () => {
    const progress = await issued(north, 'progress_invoice')
    const { payment, allocations } = await paid(north, {
      amountCents: 50_000,
      receivedOn: '2026-10-05',
      shares: [{ documentId: progress.id, amountCents: 50_000 }],
    })
    const final = (
      await http()
        .post(`/documents/${progress.id}/successors`)
        .set('x-test-identity', north.office)
        .send({ kind: 'final_invoice' })
        .expect(201)
    ).body as DocumentRow

    await http()
      .patch(`/documents/${final.id}`)
      .set('x-test-identity', north.office)
      .send(period)
      .expect(200)
    await http()
      .post(`/documents/${final.id}/lines`)
      .set('x-test-identity', north.office)
      .send({
        designation: 'Messung',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await http()
      .post(`/documents/${final.id}/issue`)
      .set('x-test-identity', north.office)
      .send({ received: { [progress.number ?? '']: 50_000 } })
      .expect(201)

    const bookings = await bookingsOfPayment(payment.id)
    const reversal = bookings.find((entry) => entry.kind === 'reversal')

    expect(reversal).toMatchObject({ allocation_id: allocations[0]?.id })

    // The whole tax of the progress invoice falls due with the work, on the
    // day of the final invoice's booking, and the account for tax not due is
    // empty for it.
    const { rows } = await admin.query<{ amount_cents: number }>(
      `select l.amount_cents::int from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.document_id = $1 and l.account = '1766' and l.side = 'debit'`,
      [final.id],
    )

    expect(rows).toEqual([{ amount_cents: 33_193 }])

    // Taken off, the progress invoice is open no more, and the rest goes to the final invoice.
    const items = await openItemsOf(north)

    expect(items.invoices.some((item) => item.documentId === progress.id)).toBe(false)
    expect(items.invoices.some((item) => item.documentId === final.id)).toBe(true)

    // The card at the progress invoice says so too, and offers nothing.
    const card = (
      await http()
        .get(`/documents/${progress.id}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { takenOffBy: string | null }
    const { rows: named } = await admin.query<{ number: string }>(
      'select number from documents where id = $1',
      [final.id],
    )

    expect(card.takenOffBy).toBe(named[0]?.number)

    // The spread of the payment says which final invoice keeps it from its reversal.
    const atProgress = (
      await http()
        .get(`/documents/${progress.id}/payments`)
        .set('x-test-identity', north.office)
        .expect(200)
    ).body as { payments: { spread: { invoices: { takenOffBy: string | null }[] } }[] }

    expect(atProgress.payments[0]?.spread.invoices[0]?.takenOffBy).toBe(named[0]?.number)

    const refused = await pay(north, {
      amountCents: 1_000,
      shares: [{ documentId: progress.id, amountCents: 1_000 }],
    }).expect(422)

    expect((refused.body as { message: string }).message).toContain(
      'Die Zahlung geht deshalb an die Schlussrechnung.',
    )

    const { payment: credit } = await paid(north, { amountCents: 1_000, shares: [] })
    const setOff = await http()
      .post(`/payments/${credit.id}/set-offs`)
      .set('x-test-identity', north.office)
      .send({ documentId: progress.id, amountCents: 1_000, on: today })
      .expect(422)

    expect((setOff.body as { message: string }).message).toContain(
      'Das Guthaben geht deshalb an die Schlussrechnung.',
    )
  })
})

describe('a final invoice cancelled after it took a late payment', () => {
  /** The final invoice after a progress invoice, with the work of the progress invoice's period. */
  async function finalAfter(of: Business, progress: DocumentRow, received: number) {
    const final = (
      await http()
        .post(`/documents/${progress.id}/successors`)
        .set('x-test-identity', of.office)
        .send({ kind: 'final_invoice' })
        .expect(201)
    ).body as DocumentRow

    await http()
      .patch(`/documents/${final.id}`)
      .set('x-test-identity', of.office)
      .send(period)
      .expect(200)
    await http()
      .post(`/documents/${final.id}/lines`)
      .set('x-test-identity', of.office)
      .send({
        designation: 'Messung',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await http()
      .post(`/documents/${final.id}/issue`)
      .set('x-test-identity', of.office)
      .send({ received: { [progress.number ?? '']: received } })
      .expect(201)

    return final
  }

  it('gives the tax of that payment back to it, and a new final invoice moves it with the work again', async () => {
    const south = await business('Elektro Süd GmbH', { chart: 'skr03' })
    const progress = await issued(south, 'progress_invoice')

    const { allocations } = await paid(south, {
      amountCents: 50_000,
      receivedOn: '2026-10-05',
      shares: [{ documentId: progress.id, amountCents: 50_000 }],
    })

    const paidOnly = await balanceOf(south, '1766')

    expect(paidOnly).toBe(-33_193 + 7_983)

    const first = await finalAfter(south, progress, 50_000)

    expect(await balanceOf(south, '1766')).toBe(0)

    await http()
      .post(`/documents/${first.id}/cancellation`)
      .set('x-test-identity', south.office)
      .expect(201)

    expect(await balanceOf(south, '1766')).toBe(paidOnly)

    await finalAfter(south, progress, 50_000)

    expect(await balanceOf(south, '1766')).toBe(0)
    expect(await balanceOf(south, '1776')).toBe(-33_193 - 1_900)

    // What the payment booked is all reversed: the new final invoice has its
    // tax with the work, and none of it stays in the month of the cancellation.
    const { rows } = await admin.query<{ balance: string }>(
      `select coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end), 0) as balance
         from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.allocation_id = $1 and l.account = '1776'`,
      [allocations[0]?.id],
    )

    expect(Number(rows[0]?.balance)).toBe(0)
  })

  /**
   * Taxed on what is agreed, the final invoice moves the tax of a progress
   * invoice not paid by the work to tax due itself. That line on tax not due
   * makes it no invoice taxed on what is received (#1228): a payment on it
   * moves no tax, only the money.
   */
  it('moves no tax with a payment on a final invoice taxed on what is agreed', async () => {
    const agreed = await business('Elektro Bergstraße GmbH', { chart: 'skr03' })
    const progress = await issued(agreed, 'progress_invoice')
    const final = await finalAfter(agreed, progress, 0)
    const notDue = await balanceOf(agreed, '1766')
    const due = await balanceOf(agreed, '1776')

    await paid(agreed, {
      amountCents: 10_000,
      receivedOn: '2026-10-05',
      shares: [{ documentId: final.id, amountCents: 10_000 }],
    })

    expect(await balanceOf(agreed, '1766')).toBe(notDue)
    expect(await balanceOf(agreed, '1776')).toBe(due)
  })

  it('moves the tax of a payment from before not yet booked only once, with the start run', async () => {
    const river = await business('Elektro Rhein-Neckar GmbH', { chart: 'skr03' })
    const progress = await issued(river, 'progress_invoice')
    const legacy = newId<'payment'>()

    // As migration 0167 leaves one the start run has not booked yet.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ($1, $2, $3, 50000, '2026-10-05', 'pending')`,
      [legacy, river.id, river.customerId],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 50000, '2026-10-05')`,
      [river.id, legacy, progress.id],
    )
    // A later payment on the same invoice works out the part of the one from before.
    await paid(river, {
      amountCents: 10_000,
      receivedOn: '2026-10-06',
      shares: [{ documentId: progress.id, amountCents: 10_000 }],
    })
    await finalAfter(river, progress, 60_000)
    await database.forTenant({ tenantId: river.id }, (tx) => bookPendingPayments(tx, river.id))

    expect(await balanceOf(river, '1766')).toBe(0)
  })

  it('gives that tax back with the payment once it is reversed, to the cent', async () => {
    const middle = await business('Elektro Mitte GmbH', { chart: 'skr03' })
    const progress = await issued(middle, 'progress_invoice')
    const { payment } = await paid(middle, {
      amountCents: 50_000,
      receivedOn: '2026-10-05',
      shares: [{ documentId: progress.id, amountCents: 50_000 }],
    })
    const first = await finalAfter(middle, progress, 50_000)

    await http()
      .post(`/documents/${first.id}/cancellation`)
      .set('x-test-identity', middle.office)
      .expect(201)
    await http()
      .post(`/payments/${payment.id}/reversal`)
      .set('x-test-identity', middle.office)
      .expect(200)

    // As if the payment had never come: the whole tax of the progress invoice
    // is not due, and none of it is.
    expect(await balanceOf(middle, '1766')).toBe(-33_193)
    expect(await balanceOf(middle, '1776')).toBe(0)
  })
})

describe('a customer restricted on a request for deletion', () => {
  it('is in no list of open items with its invoices, and his credit stands marked (#1169)', async () => {
    const quiet = await business('Elektro Stille GmbH', { chart: 'skr03' })
    const invoice = await issued(quiet)
    const { payment } = await paid(quiet, { amountCents: 3_000, shares: [] })

    expect((await openItemsOf(quiet)).invoices.some((item) => item.documentId === invoice.id)).toBe(
      true,
    )

    await restricted(quiet)

    const items = await openItemsOf(quiet)

    expect(items.invoices.some((item) => item.documentId === invoice.id)).toBe(false)
    // The business owes him his credit: it stands, marked, to be paid back (#1169).
    expect(items.credits.filter((credit) => credit.paymentId === payment.id)).toEqual([
      expect.objectContaining({ restricted: true }),
    ])

    const open = (
      await http().get('/payments/open').set('x-test-identity', quiet.office).expect(200)
    ).body as { documentId: string }[]

    expect(open.some((item) => item.documentId === invoice.id)).toBe(false)

    // Nor does it get a new credit, which would only be paid back to him:
    // not at the card of an invoice, not on its own. What the invoice asks
    // for is paid.
    const beyond =
      'Ein Kunde, der nach einer Löschanfrage gesperrt ist, bekommt kein neues Guthaben.'
    const atCard = await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', quiet.office)
      .send({ amountCents: gross + 500, receivedOn: today })
      .expect(422)

    expect((atCard.body as { message: string }).message).toContain(beyond)

    const alone = await pay(quiet, { amountCents: 1_000, shares: [] }).expect(422)

    expect((alone.body as { message: string }).message).toContain(beyond)

    await http()
      .post(`/documents/${invoice.id}/payments`)
      .set('x-test-identity', quiet.office)
      .send({ amountCents: 1_000, receivedOn: today })
      .expect(201)
  })
})

describe('the deadline of an open invoice', () => {
  it('is due the day after the invoice is, and drops once it is paid', async () => {
    const invoice = await issued(north)
    const sources = () => database.forTenant({ tenantId: north.id }, (tx) => openReceivables(tx))
    const source = (await sources()).find((one) => one.sourceId === invoice.id)
    const { rows } = await admin.query<{ due: string }>(
      `select s.content -> 'paymentTerm' ->> 'dueOn' as due from document_snapshots s where s.document_id = $1`,
      [invoice.id],
    )

    expect(source).toMatchObject({
      sourceLabel: invoice.number,
      namedDueOn: addDays(rows[0]?.due as IsoDate, 1),
      // On the invoice and nothing of its customer, job or site: a task there
      // would travel to every device working on them.
      values: { documentId: invoice.id, customerId: null, siteId: null, jobId: null },
    })

    await paid(north, {
      amountCents: gross,
      shares: [{ documentId: invoice.id, amountCents: gross }],
    })

    expect((await sources()).some((one) => one.sourceId === invoice.id)).toBe(false)
  })

  it('is in the list of deadlines only for whoever may read payments', async () => {
    const watch = await business('Elektro Wacht GmbH', { chart: 'skr03' })

    await issued(watch)
    await runDeadlinesOf({ database }, watch.id, inTheMorningOf(today))

    const kinds = async (who: string) =>
      (
        (await http().get('/deadlines?status=all').set('x-test-identity', who).expect(200))
          .body as { rows: { kind: string }[] }
      ).rows.map((row) => row.kind)
    // Somebody who reads deadlines and documents, but not payments.
    const reader = JSON.stringify({
      userId: 'gerd',
      tenantId: watch.id,
      roles: ['office'],
      rights: ['deadline.read', 'document.read'],
    })

    expect(await kinds(watch.owner)).toContain('invoice.overdue')
    expect(await kinds(reader)).not.toContain('invoice.overdue')
  })
})

describe('every payment of a customer (#1165)', () => {
  it('lists settled and reversed ones too, newest first, and from there a paid-back one is reversed', async () => {
    const west = await business('Elektro West GmbH', { chart: 'skr03' })
    const invoice = await issued(west)
    const list = async (of: Business, customerId: string) =>
      (
        await http()
          .get(`/payments?customerId=${customerId}`)
          .set('x-test-identity', of.office)
          .expect(200)
      ).body as {
        paymentId: string
        creditCents: number
        reversedOn: string | null
        spread: { invoices: { number: string | null }[]; refundedCents: number }
      }[]

    // All credit, paid back in full: it stands in no open item any more.
    const { payment: back } = await paid(west, { amountCents: 8_000, shares: [] })

    await http()
      .post(`/payments/${back.id}/refunds`)
      .set('x-test-identity', west.office)
      .send({ amountCents: 8_000, on: today })
      .expect(201)

    // Paid on the invoice in full, and one reversed.
    const { payment: onInvoice } = await paid(west, {
      amountCents: gross,
      shares: [{ documentId: invoice.id, amountCents: gross }],
    })
    const { payment: wrong } = await paid(west, { amountCents: 500, shares: [] })

    await http()
      .post(`/payments/${wrong.id}/reversal`)
      .set('x-test-identity', west.office)
      .expect(200)
    // Of the other customer, not in the list.
    await paid(west, { amountCents: 700, shares: [], customerId: west.otherCustomerId })

    expect((await openItemsOf(west, west.customerId)).credits).toEqual([])

    const payments = await list(west, west.customerId)

    expect(payments.map((payment) => payment.paymentId)).toEqual([wrong.id, onInvoice.id, back.id])
    expect(payments[0]).toMatchObject({ creditCents: 0, reversedOn: today })
    expect(payments[1]).toMatchObject({ creditCents: 0, reversedOn: null })
    expect(payments[1]?.spread.invoices).toHaveLength(1)
    expect(JSON.stringify(payments)).toContain(String(invoice.number))
    expect(payments[2]).toMatchObject({
      creditCents: 0,
      reversedOn: null,
      spread: { invoices: [], refundedCents: 8_000 },
    })

    // The paid-back payment is reversed from here, its refund with it.
    await http()
      .post(`/payments/${back.id}/reversal`)
      .set('x-test-identity', west.office)
      .send({ creditCents: 0, releasedCents: 0 })
      .expect(200)
    expect((await list(west, west.customerId))[2]).toMatchObject({ reversedOn: today })

    // Every booking of it is reversed, the refund's as well.
    const bookings = await bookingsOfPayment(back.id)
    const regular = bookings.filter((entry) => entry.kind === 'regular')

    expect(regular.length).toBeGreaterThan(0)
    expect(
      bookings
        .filter((entry) => entry.kind === 'reversal')
        .map((entry) => entry.reverses_id)
        .sort(),
    ).toEqual(regular.map((entry) => entry.id).sort())

    // Restricted on a request for deletion, the customer's payments stay, the
    // numbers of his invoices do not (#1169).
    const office = await admin.connect()
    let broken: Error | undefined

    try {
      await office.query('begin')
      await office.query("select set_config('app.user_id', 'lena', true)")
      await office.query(
        `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         values ($1, $2, $3, 'letter', 'restricted', now(), $3, 'lena')`,
        [west.id, west.customerId, today],
      )
      await office.query('commit')
    } catch (error) {
      await office.query('rollback').catch((failed: unknown) => {
        broken = failed instanceof Error ? failed : new Error(String(failed))
      })
      throw error
    } finally {
      office.release(broken)
    }

    const hidden = await http()
      .get(`/payments?customerId=${west.customerId}`)
      .set('x-test-identity', west.office)
      .expect(200)

    expect((hidden.body as { paymentId: string }[]).map((payment) => payment.paymentId)).toEqual([
      wrong.id,
      onInvoice.id,
      back.id,
    ])
    expect((hidden.body as unknown[])[1]).toMatchObject({
      restricted: true,
      onInvoice: true,
      spread: { invoices: [] },
    })
    expect(JSON.stringify(hidden.body)).not.toContain(String(invoice.number))

    // Nobody else reads them: another business, nor a technician.
    const south = await business('Elektro Süd GmbH')

    expect(await list(south, west.customerId)).toEqual([])
    await http()
      .get(`/payments?customerId=${west.customerId}`)
      .set('x-test-identity', as(west.id, 'technician'))
      .expect(403)
    await http().get('/payments?customerId=nichts').set('x-test-identity', west.office).expect(404)
  })
})
