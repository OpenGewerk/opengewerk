import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { accountFor, type DocumentContent, shippedRules } from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { documents } from '../database/schema/index.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { contentOf } from '../documents/content.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The Rechnungskorrektur of #330, as far as its document goes: made as a
 * draft at an issued invoice, issued with the next number of the invoices
 * once it lessens what the invoice still asks for, named in its content, no
 * link of the chain, and a corrected invoice is cancelled no more.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let customerId: string

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

const office = () => as(north.id, 'office')

interface DocumentRow {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly predecessorDocumentId: string | null
  readonly customerId: string
  readonly taxTreatment: string
  readonly serviceFrom: string | null
  readonly serviceUntil: string | null
  readonly documentDate: string
}

function http() {
  return request(app.getHttpServer())
}

async function draft(kind: string, fields: Record<string, unknown> = {}) {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', office())
    .send({ customerId, kind, documentDate: '2026-09-18', ...fields })
    .expect(201)

  return created.body as DocumentRow
}

async function add(documentId: string, body: Record<string, unknown>) {
  await http()
    .post(`/documents/${documentId}/lines`)
    .set('x-test-identity', office())
    .send(body)
    .expect(201)
}

function issue(documentId: string) {
  return http().post(`/documents/${documentId}/issue`).set('x-test-identity', office())
}

function correct(documentId: string) {
  return http().post(`/documents/${documentId}/corrections`).set('x-test-identity', office())
}

async function snapshotOf(documentId: string) {
  const { rows } = await admin.query<{ content: DocumentContent }>(
    'select content from document_snapshots where document_id = $1',
    [documentId],
  )

  return rows[0]?.content
}

const period = { serviceFrom: '2026-09-01', serviceUntil: '2026-09-15' }

/** A final invoice of 1.000,00 € net, 1.190,00 € gross, issued. */
async function issuedInvoice(kind = 'final_invoice', fields: Record<string, unknown> = {}) {
  const invoice = await draft(kind, { ...period, ...fields })

  await add(invoice.id, {
    designation: 'Zählerschrank setzen',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: 100_000,
  })

  return (await issue(invoice.id).expect(201)).body as DocumentRow
}

/** A draft correction of the invoice with one line of this net amount, a minus for a lessening. */
async function correctionOf(invoiceId: string, netCents: number) {
  const correction = (await correct(invoiceId).expect(201)).body as DocumentRow

  await add(correction.id, {
    designation: 'Nachlass',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: netCents,
  })

  return correction
}

/** Pays this much on the invoice from the card at the invoice, today. */
async function pay(invoiceId: string, amountCents: number) {
  const answer = await http()
    .post(`/documents/${invoiceId}/payments`)
    .set('x-test-identity', office())
    .send({ amountCents, receivedOn: '2026-09-20' })
    .expect(201)

  return (answer.body as { payment: { id: string } }).payment.id
}

interface OpenItems {
  readonly invoices: { documentId: string; billedCents: number; openCents: number }[]
  readonly credits: { paymentId: string; creditCents: number }[]
}

async function openItems() {
  const answer = await http()
    .get(`/payments/open-items?customerId=${customerId}`)
    .set('x-test-identity', office())
    .expect(200)

  return answer.body as OpenItems
}

async function openOf(invoiceId: string) {
  return (
    (await openItems()).invoices.find((invoice) => invoice.documentId === invoiceId)?.openCents ?? 0
  )
}

async function creditOf(paymentId: string) {
  return (
    (await openItems()).credits.find((credit) => credit.paymentId === paymentId)?.creditCents ?? 0
  )
}

async function releasesOf(invoiceId: string) {
  const { rows } = await admin.query<{ payment_id: string; amount_cents: number }>(
    `select payment_id, amount_cents from payment_allocations
      where kind = 'release' and document_id = $1 order by created_at`,
    [invoiceId],
  )

  return rows
}

/** A business of its own with SKR03 chosen, under cash accounting when asked, and a customer. */
async function booking(name: string, cash = false) {
  const id = newId<'tenant'>()

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)
  await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [id, 'skr03'])

  if (cash) {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', as(id, 'owner'))
      .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
      .expect(201)
  }

  const customer = await http()
    .post('/customers')
    .set('x-test-identity', as(id, 'office'))
    .send({ kind: 'business', name: 'Bäckerei Hoffmann e.K.', ...invoiceable })
    .expect(201)

  return { id, customerId: (customer.body as { id: string }).id, office: as(id, 'office') }
}

async function balanceOf(tenantId: string, account: string): Promise<number> {
  const { rows } = await admin.query<{ balance: string }>(
    `select coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end), 0) as balance
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = $1 and l.account = $2`,
    [tenantId, account],
  )

  return Number(rows[0]?.balance ?? 0)
}

/** An issued invoice of 1.190,00 € in a business of its own. */
async function invoiceIn(of: Awaited<ReturnType<typeof booking>>) {
  const at = (path: string) => http().post(path).set('x-test-identity', of.office)
  const invoice = (
    await at('/documents')
      .send({
        customerId: of.customerId,
        kind: 'final_invoice',
        documentDate: '2026-09-18',
        ...period,
      })
      .expect(201)
  ).body as DocumentRow

  await at(`/documents/${invoice.id}/lines`)
    .send({
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    })
    .expect(201)
  await at(`/documents/${invoice.id}/issue`).expect(201)

  return invoice
}

/**
 * A corrected invoice of 1.190,00 €, 238,00 € taken back, in a business of
 * its own, with this much paid on it before.
 */
async function correctedIn(of: Awaited<ReturnType<typeof booking>>, paidCents = 0) {
  const at = (path: string) => http().post(path).set('x-test-identity', of.office)
  const invoice = await invoiceIn(of)
  const paymentId =
    paidCents === 0
      ? null
      : (
          (
            await at('/payments')
              .send({
                customerId: of.customerId,
                amountCents: paidCents,
                receivedOn: '2026-09-20',
                // What goes beyond the invoice stays a credit (#327).
                shares: [{ documentId: invoice.id, amountCents: Math.min(paidCents, 119_000) }],
              })
              .expect(201)
          ).body as { payment: { id: string } }
        ).payment.id
  const correction = (await at(`/documents/${invoice.id}/corrections`).expect(201))
    .body as DocumentRow

  await at(`/documents/${correction.id}/lines`)
    .send({
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -20_000,
    })
    .expect(201)
  await at(`/documents/${correction.id}/issue`).expect(201)

  return { invoice, correction, paymentId }
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])
  await readyToInvoice(admin, north.id)

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-korrektur-'))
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

  const customer = await http()
    .post('/customers')
    .set('x-test-identity', office())
    .send({ kind: 'business', name: 'Autohaus Brenner OHG', ...invoiceable })
    .expect(201)

  customerId = (customer.body as { id: string }).id
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('a Rechnungskorrektur (#330)', () => {
  it('is made as a draft at an issued invoice, with its customer, its tax and its time of work', async () => {
    const invoice = await issuedInvoice()
    const correction = (await correct(invoice.id).expect(201)).body as DocumentRow

    expect(correction).toMatchObject({
      kind: 'credit_note',
      status: 'draft',
      number: null,
      predecessorDocumentId: invoice.id,
      customerId,
      taxTreatment: invoice.taxTreatment,
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
    })

    const { rows } = await admin.query<{ n: number }>(
      'select count(*)::int as n from document_lines where document_id = $1',
      [correction.id],
    )

    expect(rows[0]?.n).toBe(0)
  })

  it('is made of an issued invoice only', async () => {
    const open = await draft('final_invoice', period)
    const quote = await draft('quote')

    expect(((await correct(open.id).expect(409)).body as { message: string }).message).toMatch(
      /Ein Entwurf wird geändert, nicht korrigiert/u,
    )
    expect(((await correct(quote.id).expect(400)).body as { message: string }).message).toMatch(
      /Korrigiert wird eine Rechnung/u,
    )

    const cancelled = await issuedInvoice()

    await http()
      .post(`/documents/${cancelled.id}/cancellation`)
      .set('x-test-identity', office())
      .expect(201)
    expect(((await correct(cancelled.id).expect(409)).body as { message: string }).message).toBe(
      'Eine stornierte Rechnung wird nicht mehr korrigiert.',
    )

    const { rows } = await admin.query<{ id: string }>(
      `select id from documents where kind = 'cancellation_invoice' and predecessor_document_id = $1`,
      [cancelled.id],
    )

    expect(
      ((await correct(rows[0]?.id ?? '').expect(400)).body as { message: string }).message,
    ).toMatch(/Korrigiert wird eine Rechnung/u)
  })

  it('is issued with the next number of the invoices, naming the invoice and lessening it', async () => {
    const invoice = await issuedInvoice()
    const correction = await correctionOf(invoice.id, -20_000)
    const issued = (await issue(correction.id).expect(201)).body as DocumentRow

    expect(issued.number?.slice(0, 3)).toBe(invoice.number?.slice(0, 3))
    expect(Number(issued.number?.slice(-4))).toBe(Number(invoice.number?.slice(-4)) + 1)

    const content = await snapshotOf(correction.id)

    expect(content?.corrects).toEqual({
      kind: 'final_invoice',
      number: invoice.number,
      documentDate: expect.any(String),
    })
    expect(content?.billed.grossCents).toBe(-23_800)
  })

  it('is refused when it does not lessen the invoice, or takes back more than it still asks for', async () => {
    const invoice = await issuedInvoice()
    const raising = await correctionOf(invoice.id, 20_000)

    expect(((await issue(raising.id).expect(422)).body as { message: string }).message).toMatch(
      /Ihr Gesamtbetrag ist kleiner als null/u,
    )

    // 1.190,00 € asked for: 714,00 € taken back first, then 476,00 € more is
    // all of it, and one cent more is too much.
    await issue((await correctionOf(invoice.id, -60_000)).id).expect(201)

    const tooMuch = await correctionOf(invoice.id, -40_001)

    expect(((await issue(tooMuch.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur nimmt 476,01\u00a0€ zurück, die Rechnung ${invoice.number ?? ''} fordert nach ihren Korrekturen aber nur noch 476,00\u00a0€.`,
    )
    await issue((await correctionOf(invoice.id, -40_000)).id).expect(201)
  })

  it('takes the treatment of the tax of the invoice', async () => {
    const invoice = await issuedInvoice()
    const correction = await correctionOf(invoice.id, -20_000)

    await http()
      .patch(`/documents/${correction.id}`)
      .set('x-test-identity', office())
      .send({ taxTreatment: 'small_business' })
      .expect(200)
    expect(((await issue(correction.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur rechnet die Umsatzsteuer wie die Rechnung ${invoice.number ?? ''}, die sie korrigiert.`,
    )
  })

  it('goes to the customer of the invoice and stays a Rechnungskorrektur', async () => {
    const invoice = await issuedInvoice()
    const other = (
      await http()
        .post('/customers')
        .set('x-test-identity', office())
        .send({ kind: 'business', name: 'Fremdfirma Probe GmbH', ...invoiceable })
        .expect(201)
    ).body as { id: string }
    const elsewhere = await correctionOf(invoice.id, -20_000)

    await http()
      .patch(`/documents/${elsewhere.id}`)
      .set('x-test-identity', office())
      .send({ customerId: other.id })
      .expect(200)
    expect(((await issue(elsewhere.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur geht an den Kunden der Rechnung ${invoice.number ?? ''}, die sie korrigiert.`,
    )

    // Made into an invoice of its own, it would be a second link behind the invoice.
    const turned = await correctionOf(invoice.id, 20_000)

    await http()
      .patch(`/documents/${turned.id}`)
      .set('x-test-identity', office())
      .send({ kind: 'final_invoice' })
      .expect(200)
    expect(((await issue(turned.id).expect(422)).body as { message: string }).message).toBe(
      'Aus einem Beleg der Art Rechnung entsteht keine Rechnung.',
    )
  })

  it('takes back no more than is left besides a cash discount granted', async () => {
    const invoice = await issuedInvoice('final_invoice', {
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })

    await http()
      .post('/payments')
      .set('x-test-identity', office())
      .send({
        customerId,
        amountCents: 116_620,
        receivedOn: '2026-09-20',
        shares: [{ documentId: invoice.id, amountCents: 116_620, discountCents: 2_380 }],
      })
      .expect(201)

    // 23,80 € of the 1.190,00 € were granted as a discount and stay granted.
    const tooMuch = await correctionOf(invoice.id, -99_000)

    expect(((await issue(tooMuch.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur nimmt 1.178,10\u00a0€ zurück, die Rechnung ${invoice.number ?? ''} fordert nach ` +
        'ihren Korrekturen und dem gewährten Skonto aber nur noch 1.166,20\u00a0€.',
    )
    // As much as is left goes through, and all of the money goes back.
    await issue((await correctionOf(invoice.id, -98_000)).id).expect(201)
    expect(await openOf(invoice.id)).toBe(0)
  })

  it('lessens each rate by no more than the invoice asks for at it', async () => {
    const invoice = await draft('final_invoice', period)

    await add(invoice.id, {
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    })
    await add(invoice.id, {
      designation: 'Fachbuch',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
      vatRate: 'reduced',
    })
    await issue(invoice.id).expect(201)

    // 1.785,00 € at 19 % is less than the 2.260,00 € asked for, and more than the 1.190,00 € at 19 %.
    const tooMuch = await correctionOf(invoice.id, -150_000)

    expect(((await issue(tooMuch.id).expect(422)).body as { message: string }).message).toMatch(
      /^Die Rechnungskorrektur mindert zu 19 % 1\.785,00.€, die Rechnung .* fordert zu diesem Satz nach ihren Korrekturen aber nur noch 1\.190,00.€\.$/,
    )
    await issue((await correctionOf(invoice.id, -100_000)).id).expect(201)
  })

  it('keeps the time of the work of the invoice, which decides the rate', async () => {
    const invoice = await issuedInvoice()
    const moved = await correctionOf(invoice.id, -20_000)

    await http()
      .patch(`/documents/${moved.id}`)
      .set('x-test-identity', office())
      .send({ serviceFrom: '2026-10-01', serviceUntil: '2026-10-02' })
      .expect(200)
    expect(((await issue(moved.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur hat den Leistungszeitraum der Rechnung ${invoice.number ?? ''}, die sie korrigiert.`,
    )
  })

  it('lessens a rate by no more than is left at it besides a cash discount granted', async () => {
    const invoice = await draft('final_invoice', {
      ...period,
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })

    await add(invoice.id, {
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    })
    await add(invoice.id, {
      designation: 'Fachbuch',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
      vatRate: 'reduced',
    })
    await issue(invoice.id).expect(201)
    // 2 % of 2.260,00 € granted: 23,80 € at 19 %, 21,40 € at 7 %.
    await http()
      .post('/payments')
      .set('x-test-identity', office())
      .send({
        customerId,
        amountCents: 221_480,
        receivedOn: '2026-09-20',
        shares: [{ documentId: invoice.id, amountCents: 221_480, discountCents: 4_520 }],
      })
      .expect(201)

    const tooMuch = await correctionOf(invoice.id, -100_000)

    expect(((await issue(tooMuch.id).expect(422)).body as { message: string }).message).toMatch(
      /^Die Rechnungskorrektur mindert zu 19 % 1\.190,00.€, die Rechnung .* nur noch 1\.166,20.€\.$/,
    )
  })

  it('offers the cash discount on what the invoice asks for after its corrections', async () => {
    const invoice = await issuedInvoice('final_invoice', {
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })

    await issue((await correctionOf(invoice.id, -50_000)).id).expect(201)

    // 2 % of 595,00 €, not of the 1.190,00 € printed.
    const card = (
      await http()
        .get(`/documents/${invoice.id}/payments`)
        .set('x-test-identity', office())
        .expect(200)
    ).body as { billedCents: number; cashDiscount: { amountCents: number } | null }

    expect(card.billedCents).toBe(59_500)
    expect(card.cashDiscount?.amountCents).toBe(1_190)

    const listed = (
      await http()
        .get(`/payments/open-items?customerId=${customerId}`)
        .set('x-test-identity', office())
        .expect(200)
    ).body as { invoices: { documentId: string; cashDiscount: { amountCents: number } | null }[] }

    expect(
      listed.invoices.find((each) => each.documentId === invoice.id)?.cashDiscount?.amountCents,
    ).toBe(1_190)

    const pay = (amountCents: number, discountCents: number) =>
      http()
        .post(`/documents/${invoice.id}/payments`)
        .set('x-test-identity', office())
        .send({ amountCents, receivedOn: '2026-09-20', discountCents })

    await pay(57_120, 2_380).expect(422)
    await pay(58_310, 1_190).expect(201)
    expect(await openOf(invoice.id)).toBe(0)
  })

  it('takes the day of the supply of an invoice without a period, which decides its rate', async () => {
    const progress = await draft('progress_invoice')

    await add(progress.id, {
      designation: 'Leistungsstand Rohinstallation',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 100_000,
    })

    const issued = (await issue(progress.id).expect(201)).body as DocumentRow
    const correction = (await correct(progress.id).expect(201)).body as DocumentRow

    expect(correction.serviceFrom).toBe(issued.documentDate)
    expect(correction.serviceUntil).toBeNull()
    await add(correction.id, {
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -10_000,
    })
    await issue(correction.id).expect(201)
  })

  it('lessens the tax at a rate by no more than the invoice charged, however the corrections round', async () => {
    const invoice = await draft('final_invoice', period)

    // 0,11 € net, 0,02 € tax, 0,13 € gross.
    await add(invoice.id, {
      designation: 'Kleinteil',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 11,
    })
    await issue(invoice.id).expect(201)

    // On its own each 0,03 € net rounds to 0,01 € tax, and three would take
    // back more than the 0,02 € charged. Reckoned against what is left
    // (#1250), each leaves the tax on the net left: 0,02 € on 0,08 €, 0,01 €
    // on 0,05 €, nothing on 0,02 €.
    const corrections = [
      await correctionOf(invoice.id, -3),
      await correctionOf(invoice.id, -3),
      await correctionOf(invoice.id, -3),
    ]
    const taken: (number | undefined)[] = []

    for (const correction of corrections) {
      await issue(correction.id).expect(201)
      taken.push((await snapshotOf(correction.id))?.totals.byRate[0]?.taxCents)
    }

    expect(taken).toEqual([0, -1, -1])

    // 0,02 € net is left and no tax: more than that is refused.
    const fourth = await correctionOf(invoice.id, -3)

    expect(((await issue(fourth.id).expect(422)).body as { message: string }).message).toMatch(
      /^Die Rechnungskorrektur nimmt .* zurück, die Rechnung .* fordert nach ihren Korrekturen aber nur noch 0,02.€\.$/,
    )
  })

  it('takes the day of the maintenance a recurring invoice names, even before its period', async () => {
    const recurring = await draft('recurring_invoice', {
      serviceFrom: '2026-08-01',
      serviceUntil: '2026-08-31',
    })

    await add(recurring.id, {
      designation: 'Wartungspauschale August',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 10_000,
    })
    // The last maintenance before the period, as a contract paid by the
    // visit names it; set as the deadline engine sets it.
    await admin.query('update documents set supply_on = $1 where id = $2', [
      '2026-03-10',
      recurring.id,
    ])
    await issue(recurring.id).expect(201)

    const correction = (await correct(recurring.id).expect(201)).body as DocumentRow

    expect([correction.serviceFrom, correction.serviceUntil]).toEqual(['2026-03-10', null])
    await add(correction.id, {
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -1_000,
    })
    await issue(correction.id).expect(201)
  })

  it('stays with the rates of the invoice, also for a line with a plus', async () => {
    const invoice = await issuedInvoice()
    const elsewhere = await correctionOf(invoice.id, -50_000)

    await add(elsewhere.id, {
      designation: 'Fachbuch',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 20_000,
      vatRate: 'reduced',
    })
    expect(((await issue(elsewhere.id).expect(422)).body as { message: string }).message).toBe(
      `Die Rechnungskorrektur rechnet Positionen zu 7 %, die Rechnung ${invoice.number ?? ''} hat zu diesem Satz keine. Eine Korrektur bleibt bei den Steuersätzen der Rechnung.`,
    )
  })

  it('gives back to the payment that paid last, not to one an earlier correction gave back to', async () => {
    const invoice = await issuedInvoice()
    const payOn = async (amountCents: number, receivedOn: string) =>
      (
        (
          await http()
            .post(`/documents/${invoice.id}/payments`)
            .set('x-test-identity', office())
            .send({ amountCents, receivedOn })
            .expect(201)
        ).body as { payment: { id: string } }
      ).payment.id
    const first = await payOn(60_000, '2026-09-20')
    const second = await payOn(59_000, '2026-09-21')

    await issue((await correctionOf(invoice.id, -20_000)).id).expect(201)
    await http()
      .post(`/payments/${first}/reversal`)
      .set('x-test-identity', office())
      .send({})
      .expect(200)

    const third = await payOn(60_000, '2026-10-01')

    await issue((await correctionOf(invoice.id, -10_000)).id).expect(201)
    // The second correction gives back from the payment of 01.10., the last.
    expect((await releasesOf(invoice.id)).map((release) => release.payment_id)).toEqual([
      second,
      third,
    ])
  })

  it('names at each part of a payment what went back of it', async () => {
    const invoice = await issuedInvoice()
    const paid = (
      (
        await http()
          .post('/payments')
          .set('x-test-identity', office())
          .send({
            customerId,
            amountCents: 129_000,
            receivedOn: '2026-09-20',
            shares: [{ documentId: invoice.id, amountCents: 60_000 }],
          })
          .expect(201)
      ).body as { payment: { id: string } }
    ).payment.id

    await http()
      .post(`/payments/${paid}/set-offs`)
      .set('x-test-identity', office())
      .send({ documentId: invoice.id, amountCents: 59_000, on: '2026-09-25' })
      .expect(201)
    await issue((await correctionOf(invoice.id, -80_000)).id).expect(201)

    const card = (
      await http()
        .get(`/documents/${invoice.id}/payments`)
        .set('x-test-identity', office())
        .expect(200)
    ).body as { payments: { amountCents: number; releasedCents: number }[] }

    // 952,00 € back: all of the 590,00 € set off last, 362,00 € of the 600,00 €.
    expect(card.payments.map((part) => [part.amountCents, part.releasedCents])).toEqual([
      [60_000, 36_200],
      [59_000, 59_000],
    ])
  })

  it('takes back what a recurring invoice bills after its contract ended, by the day (#1040)', async () => {
    const quoteId = newId<'document'>()

    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at, issued_by, subject)
       values ($1, $2, $3, 'quote', 'issued', $4, '2026-12-01', now(), 'britta', 'Wartung')`,
      [quoteId, north.id, customerId, `AN-${quoteId.slice(-6)}`],
    )

    const { rows: made } = await admin.query<{ id: string }>(
      `insert into maintenance_contracts (tenant_id, number, designation, customer_id, quote_id, starts_on,
         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind, flat_cents,
         payment_rhythm, cancelled_on, ends_on)
       values ($1, $2, 'Wartung Elektroanlage', $3, $4, '2026-01-01', '2026-06-01', 12, 12, 'indefinite', 1,
               'flat', 46800, 'yearly', '2027-02-15', '2027-03-31')
       returning id`,
      [north.id, `WV-${quoteId.slice(-6)}`, customerId, quoteId],
    )
    const contractId = made[0]?.id
    const recurring = await draft('recurring_invoice', {
      serviceFrom: '2027-01-01',
      serviceUntil: '2027-12-31',
    })

    await add(recurring.id, {
      designation: 'Wartung Elektroanlage',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 46_800,
    })
    await admin.query('update documents set maintenance_contract_id = $1 where id = $2', [
      contractId,
      recurring.id,
    ])
    await issue(recurring.id).expect(201)

    // The invoice names the end of its contract, what stays and what goes back.
    const checked = async () =>
      (
        (
          await http()
            .get(`/documents/${recurring.id}/recurring-check`)
            .set('x-test-identity', office())
            .expect(200)
        ).body as { afterEnd?: unknown }
      ).afterEnd

    const named = {
      endsOn: '2027-03-31',
      keptDays: 90,
      allDays: 365,
      keptCents: 11_540,
      backCents: 35_260,
      earlierCents: 0,
    }

    expect(await checked()).toEqual(named)

    // A correction about something else, a goodwill credit after the notice
    // came in, takes back nothing of the rest: the invoice still names it.
    const goodwill = await correctionOf(recurring.id, -1_000)

    await issue(goodwill.id).expect(201)
    // It is named beside the rest, not reckoned into it: whether it counts by
    // the day the office decides at the amount of the draft.
    expect(await checked()).toEqual({ ...named, earlierCents: 1_000 })

    const answer = await http()
      .post(`/documents/${recurring.id}/corrections`)
      .set('x-test-identity', office())
      .send({ afterEnd: true })
      .expect(201)
    const correction = answer.body as DocumentRow
    const { rows: lines } = await admin.query<{
      designation: string
      description: string
      unit_price_cents: number
      net_cents: number
      vat_rate: string
    }>(
      `select designation, description, unit_price_cents, net_cents, vat_rate
         from document_lines where document_id = $1 and deleted_at is null`,
      [correction.id],
    )

    // 468,00 € for 365 days, 90 of them up to 31.03.2027: 115,40 € stay, 352,60 € go back.
    expect(lines).toEqual([
      {
        designation: 'Wartung Elektroanlage, nach dem Vertragsende am 31.03.2027',
        description: 'Anteilig nach Tagen: 90 von 365 Tagen bleiben berechnet.',
        unit_price_cents: -35_260,
        net_cents: -35_260,
        vat_rate: 'standard',
      },
    ])
    // While its draft waits, no second one comes over the rest.
    const again = () =>
      http()
        .post(`/documents/${recurring.id}/corrections`)
        .set('x-test-identity', office())
        .send({ afterEnd: true })

    expect(String((await again().expect(409)).body.message)).toContain('schon den Entwurf')

    // The correction over the rest counts by the end its lines name: issued,
    // the invoice names nothing more, and none comes over the rest again.
    await issue(correction.id).expect(201)
    expect(await checked()).toBeNull()
    expect(String((await again().expect(409)).body.message)).toContain('festgeschriebene')

    // Ends the contract later afterwards, no correction comes over the rest:
    // an invoice bills the difference (#1239).
    await admin.query("update maintenance_contracts set ends_on = '2027-06-30' where id = $1", [
      contractId,
    ])
    expect(await checked()).toBeNull()
    expect(String((await again().expect(409)).body.message)).toContain(
      'Rechnung über den Unterschied',
    )
    await admin.query("update maintenance_contracts set ends_on = '2027-03-31' where id = $1", [
      contractId,
    ])

    // A line with a minus gives back its part after the end as well: of a
    // discount of 46,80 € over 01.02. to 31.07.2027, 59 of 181 days stay.
    const discounted = await draft('recurring_invoice', {
      serviceFrom: '2027-02-01',
      serviceUntil: '2027-07-31',
    })

    await add(discounted.id, {
      designation: 'Wartung Elektroanlage',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 46_800,
    })
    await add(discounted.id, {
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -4_680,
    })
    await admin.query('update documents set maintenance_contract_id = $1 where id = $2', [
      contractId,
      discounted.id,
    ])
    await issue(discounted.id).expect(201)

    const rest = (
      await http()
        .post(`/documents/${discounted.id}/corrections`)
        .set('x-test-identity', office())
        .send({ afterEnd: true })
        .expect(201)
    ).body as DocumentRow
    const { rows: restLines } = await admin.query<{ designation: string; net_cents: number }>(
      `select designation, net_cents from document_lines
        where document_id = $1 and deleted_at is null order by position`,
      [rest.id],
    )

    // 468,00 € x 59 / 181 = 152,55 € stay; -46,80 € x 59 / 181 = -15,26 € stay.
    expect(restLines).toEqual([
      {
        designation: 'Wartung Elektroanlage, nach dem Vertragsende am 31.03.2027',
        net_cents: -31_545,
      },
      { designation: 'Nachlass, nach dem Vertragsende am 31.03.2027', net_cents: 3_154 },
    ])
    await issue(rest.id).expect(201)

    // A long designation keeps the end within the 1000 characters a line may have.
    const long = await draft('recurring_invoice', {
      serviceFrom: '2027-08-01',
      serviceUntil: '2027-12-31',
    })

    await add(long.id, {
      designation: 'W'.repeat(990),
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 19_500,
    })
    await admin.query('update documents set maintenance_contract_id = $1 where id = $2', [
      contractId,
      long.id,
    ])
    await issue(long.id).expect(201)

    // It locks the invoice against a second one over the rest at the same
    // time: held for share elsewhere, which a plain correction passes, it waits.
    const holder = await admin.connect()
    let answered = false

    let pending: Promise<{ status: number; body: unknown }> | undefined

    try {
      await holder.query('begin')
      await holder.query('select id from documents where id = $1 for share', [long.id])
      pending = http()
        .post(`/documents/${long.id}/corrections`)
        .set('x-test-identity', office())
        .send({ afterEnd: true })
        .then((response) => {
          answered = true

          return response
        })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(answered).toBe(false)
    } finally {
      await holder.query('commit')
      holder.release()
    }

    const reply = await (pending ?? Promise.reject(new Error('The request was not sent.')))

    expect(reply.status).toBe(201)

    const shortened = reply.body as DocumentRow
    const { rows: longLines } = await admin.query<{ designation: string; net_cents: number }>(
      'select designation, net_cents from document_lines where document_id = $1 and deleted_at is null',
      [shortened.id],
    )

    const end = ', nach dem Vertragsende am 31.03.2027'

    expect(longLines).toEqual([
      { designation: `${'W'.repeat(1000 - end.length)}${end}`, net_cents: -19_500 },
    ])

    // Only for such an invoice: not once its contract runs on, nor for one that is no recurring invoice.
    await admin.query(
      'update maintenance_contracts set cancelled_on = null, ends_on = null where id = $1',
      [contractId],
    )
    await http()
      .post(`/documents/${recurring.id}/corrections`)
      .set('x-test-identity', office())
      .send({ afterEnd: true })
      .expect(409)

    const plain = await issuedInvoice()

    await http()
      .post(`/documents/${plain.id}/corrections`)
      .set('x-test-identity', office())
      .send({ afterEnd: true })
      .expect(409)
  })

  it('puts right the difference once the end of the contract moved after the correction over the rest (#1239)', async () => {
    const quoteId = newId<'document'>()

    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at, issued_by, subject)
       values ($1, $2, $3, 'quote', 'issued', $4, '2026-12-01', now(), 'britta', 'Wartung')`,
      [quoteId, north.id, customerId, `AN-${quoteId.slice(-6)}`],
    )

    const { rows: made } = await admin.query<{ id: string }>(
      `insert into maintenance_contracts (tenant_id, number, designation, customer_id, quote_id, starts_on,
         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind, flat_cents,
         payment_rhythm, cancelled_on, ends_on)
       values ($1, $2, 'Wartung Elektroanlage', $3, $4, '2026-01-01', '2026-06-01', 12, 12, 'indefinite', 1,
               'flat', 46800, 'yearly', '2027-02-15', '2027-03-31')
       returning id`,
      [north.id, `WV-${quoteId.slice(-6)}`, customerId, quoteId],
    )
    const contractId = made[0]?.id
    const endsOn = (day: string) =>
      admin.query(
        "update maintenance_contracts set cancelled_on = '2027-02-15', ends_on = $1 where id = $2",
        [day, contractId],
      )
    const recurring = await draft('recurring_invoice', {
      serviceFrom: '2027-01-01',
      serviceUntil: '2027-12-31',
      paymentTermDays: 21,
    })

    await add(recurring.id, {
      designation: 'Wartung Elektroanlage',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 46_800,
    })
    await admin.query('update documents set maintenance_contract_id = $1 where id = $2', [
      contractId,
      recurring.id,
    ])
    const recurringNumber = ((await issue(recurring.id).expect(201)).body as { number: string })
      .number

    const moved = async () =>
      (
        (
          await http()
            .get(`/documents/${recurring.id}/recurring-check`)
            .set('x-test-identity', office())
            .expect(200)
        ).body as { endMoved?: unknown }
      ).endMoved
    const corrected = () =>
      http()
        .post(`/documents/${recurring.id}/corrections`)
        .set('x-test-identity', office())
        .send({ afterEnd: true })
    const rebilled = () =>
      http().post(`/documents/${recurring.id}/rebill`).set('x-test-identity', office())
    const linesOf = async (id: string) =>
      (
        await admin.query<{
          designation: string
          description: string
          net_cents: number
          vat_rate: string
        }>(
          `select designation, description, net_cents, vat_rate from document_lines
            where document_id = $1 and deleted_at is null order by position`,
          [id],
        )
      ).rows

    // Before a correction over the rest nothing has moved, and nothing is billed again.
    expect(await moved()).toBeNull()
    expect(String((await rebilled().expect(409)).body.message)).toContain('nicht nachzuberechnen')

    // The office takes back 300,00 € instead of the 352,60 € by the day: that stays as it set it.
    const first = (await corrected().expect(201)).body as DocumentRow

    await admin.query(
      'update document_lines set unit_price_cents = -30000, net_cents = -30000 where document_id = $1',
      [first.id],
    )

    const firstNumber = ((await issue(first.id).expect(201)).body as { number: string }).number

    // The same end: nothing to put right.
    expect(await moved()).toBeNull()
    expect(String((await corrected().expect(409)).body.message)).toContain('dasselbe')
    expect(String((await rebilled().expect(409)).body.message)).toContain('nicht nachzuberechnen')

    // Later, on 30.04.2027: 120 of 365 days stay, 153,86 € instead of 115,40 €,
    // and an invoice bills the 38,46 € of April again.
    await endsOn('2027-04-30')
    expect(await moved()).toEqual({
      kind: 'invoice',
      settledEnd: '2027-03-31',
      settledBy: firstNumber,
      settledKind: 'correction',
      endsOn: '2027-04-30',
      takenCents: 30_000,
      dueCents: 31_414,
      differenceCents: 3_846,
      from: '2027-04-01',
      until: '2027-04-30',
      target: expect.objectContaining({ id: recurring.id }) as unknown,
      earlierCents: 0,
      restAfter: false,
    })
    expect(String((await corrected().expect(409)).body.message)).toContain(
      'Rechnung über den Unterschied',
    )

    const bill = (await rebilled().expect(201)).body as DocumentRow & {
      kind: string
      rebilledInvoiceId: string
      serviceFrom: string
      serviceUntil: string
      paymentTermDays: number
    }

    expect([
      bill.kind,
      bill.rebilledInvoiceId,
      bill.serviceFrom,
      bill.serviceUntil,
      bill.paymentTermDays,
    ]).toEqual(['final_invoice', recurring.id, '2027-04-01', '2027-04-30', 21])
    expect(await linesOf(bill.id)).toEqual([
      {
        designation: 'Wartung Elektroanlage, 01.04.2027 bis 30.04.2027',
        description: `Zur Dauerrechnung ${recurringNumber}: 30 von 365 Tagen werden anteilig wieder berechnet.`,
        net_cents: 3_846,
        vat_rate: 'standard',
      },
    ])
    // While its draft waits, neither a second one nor a correction comes.
    expect(String((await rebilled().expect(409)).body.message)).toContain(
      'schon den Entwurf einer Rechnung',
    )
    expect(String((await corrected().expect(409)).body.message)).toContain(
      'schon den Entwurf einer Rechnung',
    )

    const billNumber = ((await issue(bill.id).expect(201)).body as { number: string }).number

    // Issued, its period is the end that stands.
    expect(await moved()).toBeNull()

    // The invoices that billed it again are read locked (#1246): one held
    // for update, as a cancellation holds it, makes the route wait.
    await endsOn('2027-05-31')

    const blocker = await admin.connect()
    let waitedFor = false
    let held: Promise<{ status: number; body: unknown }> | undefined

    try {
      await blocker.query('begin')
      await blocker.query('select id from documents where id = $1 for update', [bill.id])
      held = rebilled().then((response) => {
        waitedFor = true

        return response
      })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(waitedFor).toBe(false)
    } finally {
      await blocker.query('commit')
      blocker.release()
    }

    const may = await (held ?? Promise.reject(new Error('The request was not sent.')))

    expect(may.status).toBe(201)
    await admin.query('update documents set deleted_at = now() where id = $1', [
      (may.body as DocumentRow).id,
    ])

    // Earlier, on 28.02.2027: 59 days stay, 75,65 €. April goes back at the
    // invoice that billed it again (#1244), then March at the recurring one.
    await endsOn('2027-02-28')
    expect(await moved()).toEqual({
      kind: 'correction',
      settledEnd: '2027-04-30',
      settledBy: billNumber,
      settledKind: 'invoice',
      endsOn: '2027-02-28',
      takenCents: 26_154,
      dueCents: 39_235,
      differenceCents: 3_846,
      from: '2027-04-01',
      until: '2027-04-30',
      target: { id: bill.id, number: billNumber },
      earlierCents: 0,
      // Then March at the recurring invoice.
      restAfter: true,
    })
    expect(String((await rebilled().expect(409)).body.message)).toContain('nicht nachzuberechnen')

    const april = (await corrected().expect(201)).body as DocumentRow & {
      predecessorDocumentId: string
    }

    expect(april.predecessorDocumentId).toBe(bill.id)
    expect(await linesOf(april.id)).toEqual([
      {
        designation:
          'Wartung Elektroanlage, 01.04.2027 bis 30.04.2027, nach dem Vertragsende am 31.03.2027',
        description:
          'Anteilig nach Tagen: 0 statt 30 von 30 Tagen dieser Rechnung bleiben berechnet.',
        net_cents: -3_846,
        vat_rate: 'standard',
      },
    ])
    await issue(april.id).expect(201)
    expect(await moved()).toMatchObject({
      kind: 'correction',
      settledEnd: '2027-03-31',
      settledKind: 'correction',
      takenCents: 30_000,
      differenceCents: 3_975,
      from: '2027-03-01',
      until: '2027-03-31',
      target: { id: recurring.id },
    })

    const more = (await corrected().expect(201)).body as DocumentRow

    expect(await linesOf(more.id)).toEqual([
      {
        designation: 'Wartung Elektroanlage, nach dem Vertragsende am 28.02.2027',
        description: 'Anteilig nach Tagen: 59 statt 90 von 365 Tagen bleiben berechnet.',
        net_cents: -3_975,
        vat_rate: 'standard',
      },
    ])
    await issue(more.id).expect(201)
    expect(await moved()).toBeNull()

    // The notice withdrawn, the contract runs on: an invoice bills all that
    // was taken back by the day again, from 01.03. to the end of the period.
    await admin.query(
      'update maintenance_contracts set cancelled_on = null, ends_on = null where id = $1',
      [contractId],
    )
    expect(await moved()).toMatchObject({
      kind: 'invoice',
      settledEnd: '2027-02-28',
      endsOn: null,
      takenCents: 33_975,
      dueCents: 0,
      differenceCents: 39_235,
      from: '2027-03-01',
      until: '2027-12-31',
    })

    const all = (await rebilled().expect(201)).body as DocumentRow

    expect((await linesOf(all.id)).map((line) => [line.designation, line.net_cents])).toEqual([
      ['Wartung Elektroanlage, 01.03.2027 bis 31.12.2027', 39_235],
    ])

    // A cancelled invoice over the difference bills nothing: the notice asks again.
    await issue(all.id).expect(201)
    expect(await moved()).toBeNull()
    await http()
      .post(`/documents/${all.id}/cancellation`)
      .set('x-test-identity', office())
      .send({})
      .expect(201)
    expect(await moved()).toMatchObject({ kind: 'invoice', settledEnd: '2027-02-28' })

    // Written by those who may write documents, in their own business only.
    await http()
      .post(`/documents/${recurring.id}/rebill`)
      .set('x-test-identity', as(north.id))
      .expect(403)
    await http()
      .post(`/documents/${recurring.id}/rebill`)
      .set('x-test-identity', as(newId<'tenant'>(), 'office'))
      .expect(404)

    // It locks the invoice as a correction over the rest does: held for
    // share elsewhere, it waits.
    const holder = await admin.connect()
    let answered = false
    let pending: Promise<{ status: number; body: unknown }> | undefined

    try {
      await holder.query('begin')
      await holder.query('select id from documents where id = $1 for share', [recurring.id])
      pending = rebilled().then((response) => {
        answered = true

        return response
      })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(answered).toBe(false)
    } finally {
      await holder.query('commit')
      holder.release()
    }

    const waited = await (pending ?? Promise.reject(new Error('The request was not sent.')))

    expect(waited.status).toBe(201)

    // Issued, it bills March to December again (#1244 from here on).
    const again = (waited.body as DocumentRow).id

    await issue(again).expect(201)
    expect(await moved()).toBeNull()

    // Earlier again, on 30.06.2027: the days go back to the invoice that
    // billed them again, and its correction can be issued.
    await endsOn('2027-06-30')
    expect(await moved()).toMatchObject({
      kind: 'correction',
      settledEnd: '2027-12-31',
      settledKind: 'invoice',
      from: '2027-07-01',
      until: '2027-12-31',
      differenceCents: 23_592,
      target: { id: again },
      restAfter: false,
    })

    const ofAgain = (await corrected().expect(201)).body as DocumentRow & {
      predecessorDocumentId: string
    }

    expect(ofAgain.predecessorDocumentId).toBe(again)
    expect(await linesOf(ofAgain.id)).toEqual([
      {
        designation:
          'Wartung Elektroanlage, 01.03.2027 bis 31.12.2027, nach dem Vertragsende am 30.06.2027',
        description:
          'Anteilig nach Tagen: 122 statt 306 von 306 Tagen dieser Rechnung bleiben berechnet.',
        net_cents: -23_592,
        vat_rate: 'standard',
      },
    ])
    await issue(ofAgain.id).expect(201)
    expect(await moved()).toBeNull()

    // Earlier than the invoice that billed them again begins, on 31.01.2027:
    // first its own days go back, then the rest at the recurring invoice.
    await endsOn('2027-01-31')
    expect(await moved()).toMatchObject({
      kind: 'correction',
      settledEnd: '2027-06-30',
      from: '2027-03-01',
      until: '2027-06-30',
      differenceCents: 15_643,
      target: { id: again },
      // Then February at the recurring invoice.
      restAfter: true,
    })

    const stepOne = (await corrected().expect(201)).body as DocumentRow & {
      predecessorDocumentId: string
    }

    expect(stepOne.predecessorDocumentId).toBe(again)
    await issue(stepOne.id).expect(201)
    expect(await moved()).toMatchObject({
      kind: 'correction',
      settledEnd: '2027-02-28',
      from: '2027-02-01',
      until: '2027-02-28',
      differenceCents: 3_590,
      target: { id: recurring.id },
    })

    const stepTwo = (await corrected().expect(201)).body as DocumentRow & {
      predecessorDocumentId: string
    }

    expect(stepTwo.predecessorDocumentId).toBe(recurring.id)
    expect(String((await corrected().expect(409)).body.message)).toContain('schon den Entwurf')
    await issue(stepTwo.id).expect(201)
    expect(await moved()).toBeNull()

    // A draft correction of an invoice that billed it again holds both ways.
    await endsOn('2027-03-31')
    await correctionOf(again, -100)
    expect(String((await rebilled().expect(409)).body.message)).toContain('schon den Entwurf')

    // Only an invoice bills another again, and none is made one afterwards.
    await expect(
      admin.query(
        `insert into documents (tenant_id, customer_id, kind, document_date, rebilled_invoice_id)
         values ($1, $2, 'quote', '2026-12-09', $3)`,
        [north.id, customerId, recurring.id],
      ),
    ).rejects.toThrow(/documents_rebilled_by_an_invoice/)

    const quote = await draft('quote')

    await expect(
      admin.query('update documents set rebilled_invoice_id = $1 where id = $2', [
        recurring.id,
        quote.id,
      ]),
    ).rejects.toThrow(/legt OpenGewerk fest/)
  })

  /** A recurring invoice for 2027 at 468,00 € whose contract ends on a day, with its correction over the rest issued. */
  async function putRightUntil(endsOn: string, noticeOn: string, cents = 46_800) {
    const quoteId = newId<'document'>()

    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at, issued_by, subject)
       values ($1, $2, $3, 'quote', 'issued', $4, '2026-12-01', now(), 'britta', 'Wartung')`,
      [quoteId, north.id, customerId, `AN-${quoteId.slice(-6)}`],
    )

    const { rows: made } = await admin.query<{ id: string }>(
      `insert into maintenance_contracts (tenant_id, number, designation, customer_id, quote_id, starts_on,
         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind, flat_cents,
         payment_rhythm, cancelled_on, ends_on)
       values ($1, $2, 'Wartung Elektroanlage', $3, $4, '2026-01-01', '2026-06-01', 12, 12, 'indefinite', 1,
               'flat', 46800, 'yearly', $5, $6)
       returning id`,
      [north.id, `WV-${quoteId.slice(-6)}`, customerId, quoteId, noticeOn, endsOn],
    )
    const recurring = await draft('recurring_invoice', {
      serviceFrom: '2027-01-01',
      serviceUntil: '2027-12-31',
    })

    await add(recurring.id, {
      designation: 'Wartung Elektroanlage',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: cents,
    })
    await admin.query('update documents set maintenance_contract_id = $1 where id = $2', [
      made[0]?.id,
      recurring.id,
    ])
    await issue(recurring.id).expect(201)

    const rest = await http()
      .post(`/documents/${recurring.id}/corrections`)
      .set('x-test-identity', office())
      .send({ afterEnd: true })
      .expect(201)

    await issue((rest.body as DocumentRow).id).expect(201)

    return { recurring, contractId: made[0]?.id }
  }

  it('bills again from the first day of the period at the earliest (#1247)', async () => {
    // Ended before the period, the correction took all of it back; the
    // notice withdrawn, the invoice bills the period, not the days before it.
    const { recurring, contractId } = await putRightUntil('2026-12-10', '2026-11-01')

    await admin.query(
      'update maintenance_contracts set cancelled_on = null, ends_on = null where id = $1',
      [contractId],
    )

    const bill = (
      await http()
        .post(`/documents/${recurring.id}/rebill`)
        .set('x-test-identity', office())
        .expect(201)
    ).body as DocumentRow & { serviceFrom: string; serviceUntil: string | null }

    expect([bill.serviceFrom, bill.serviceUntil]).toEqual(['2027-01-01', '2027-12-31'])

    const { rows } = await admin.query<{ designation: string; net_cents: number }>(
      'select designation, net_cents from document_lines where document_id = $1 and deleted_at is null',
      [bill.id],
    )

    expect(rows).toEqual([
      { designation: 'Wartung Elektroanlage, 01.01.2027 bis 31.12.2027', net_cents: 46_800 },
    ])
  })

  it('reads the end of an invoice over the difference of a single day from its first day (#1245)', async () => {
    const { recurring, contractId } = await putRightUntil('2027-03-31', '2027-02-15')

    await admin.query("update maintenance_contracts set ends_on = '2027-04-01' where id = $1", [
      contractId,
    ])

    const day = (
      await http()
        .post(`/documents/${recurring.id}/rebill`)
        .set('x-test-identity', office())
        .expect(201)
    ).body as DocumentRow & { serviceFrom: string; serviceUntil: string | null }

    expect([day.serviceFrom, day.serviceUntil]).toEqual(['2027-04-01', null])
    await issue(day.id).expect(201)

    // Its one day is the end that stands: nothing more to put right.
    const checked = await http()
      .get(`/documents/${recurring.id}/recurring-check`)
      .set('x-test-identity', office())
      .expect(200)

    expect((checked.body as { endMoved?: unknown }).endMoved).toBeNull()
  })

  it('cancels an invoice over the difference only after the later ones (#1248)', async () => {
    const { recurring, contractId } = await putRightUntil('2027-03-31', '2027-02-15')
    const endsOn = (day: string) =>
      admin.query('update maintenance_contracts set ends_on = $1 where id = $2', [day, contractId])
    const rebill = async () =>
      (
        await http()
          .post(`/documents/${recurring.id}/rebill`)
          .set('x-test-identity', office())
          .expect(201)
      ).body as DocumentRow
    const cancel = (id: string) =>
      http().post(`/documents/${id}/cancellation`).set('x-test-identity', office()).send({})

    await endsOn('2027-04-30')

    const april = await rebill()

    await issue(april.id).expect(201)
    await endsOn('2027-05-31')

    const may = await rebill()

    // Its period is the server's: neither the office nor anybody else moves it (#1249).
    await expect(
      admin.query("update documents set service_from = '2027-04-30' where id = $1", [may.id]),
    ).rejects.toThrow(/legt OpenGewerk fest/)

    const moved = await http()
      .patch(`/documents/${may.id}`)
      .set('x-test-identity', office())
      .send({ serviceFrom: '2027-04-30' })

    expect(moved.status).toBeGreaterThanOrEqual(400)
    expect(String((moved.body as { message?: unknown }).message)).toContain('legt OpenGewerk fest')

    // The head saved with the period as it is goes through: only a change is refused.
    const { rows: period } = await admin.query<{ service_from: string; service_until: string }>(
      "select to_char(service_from, 'YYYY-MM-DD') as service_from, to_char(service_until, 'YYYY-MM-DD') as service_until from documents where id = $1",
      [may.id],
    )

    await http()
      .patch(`/documents/${may.id}`)
      .set('x-test-identity', office())
      .send({
        subject: 'Wartung Mai',
        serviceFrom: period[0]?.service_from,
        serviceUntil: period[0]?.service_until,
      })
      .expect(200)

    // Neither while the later one waits as a draft nor once it is issued.
    expect(String((await cancel(april.id).expect(409)).body.message)).toContain(
      'Erst jene stornieren',
    )
    await issue(may.id).expect(201)
    expect(String((await cancel(april.id).expect(409)).body.message)).toContain(
      'Erst jene stornieren',
    )

    // The later one first, then this one: the notice bills April and May again.
    await cancel(may.id).expect(201)
    await cancel(april.id).expect(201)

    const checked = await http()
      .get(`/documents/${recurring.id}/recurring-check`)
      .set('x-test-identity', office())
      .expect(200)

    expect((checked.body as { endMoved?: unknown }).endMoved).toMatchObject({
      kind: 'invoice',
      settledEnd: '2027-03-31',
      from: '2027-04-01',
      until: '2027-05-31',
    })
  })

  it('corrects an invoice over the difference by what it billed as issued (#1249)', async () => {
    const { recurring, contractId } = await putRightUntil('2027-03-31', '2027-02-15')
    const endsOn = (day: string) =>
      admin.query('update maintenance_contracts set ends_on = $1 where id = $2', [day, contractId])
    const at = (path: string) => http().post(path).set('x-test-identity', office())

    await endsOn('2027-04-30')

    // The office bills April at 30,00 € instead of 38,46 €.
    const april = (await at(`/documents/${recurring.id}/rebill`).expect(201)).body as DocumentRow

    await admin.query(
      'update document_lines set unit_price_cents = 3000, net_cents = 3000 where document_id = $1',
      [april.id],
    )
    await issue(april.id).expect(201)

    // A goodwill credit of 10,00 € on it, about something else.
    await issue((await correctionOf(april.id, -1_000)).id).expect(201)

    // April goes back again: the correction takes back the 30,00 € it billed,
    // and the notice names the goodwill credit beside it, as for #1040.
    await endsOn('2027-03-31')

    const checked = await http()
      .get(`/documents/${recurring.id}/recurring-check`)
      .set('x-test-identity', office())
      .expect(200)

    expect((checked.body as { endMoved?: unknown }).endMoved).toMatchObject({
      kind: 'correction',
      target: { id: april.id },
      differenceCents: 3_000,
      earlierCents: 1_000,
    })

    const back = (
      await at(`/documents/${recurring.id}/corrections`).send({ afterEnd: true }).expect(201)
    ).body as DocumentRow

    const { rows } = await admin.query<{ net_cents: number }>(
      'select net_cents from document_lines where document_id = $1 and deleted_at is null',
      [back.id],
    )

    expect(rows.map((row) => row.net_cents)).toEqual([-3_000])
    // More than April still asks for: the office sets the amount.
    await issue(back.id).expect(422)
    await admin.query(
      'update document_lines set unit_price_cents = -2000, net_cents = -2000 where document_id = $1',
      [back.id],
    )
    await issue(back.id).expect(201)

    // The draft of a correction of a cancelled invoice over the difference
    // holds nothing: it can no longer be issued.
    await endsOn('2027-05-31')

    const may = (await at(`/documents/${recurring.id}/rebill`).expect(201)).body as DocumentRow

    await issue(may.id).expect(201)
    await correctionOf(may.id, -100)
    await at(`/documents/${may.id}/cancellation`).send({}).expect(201)
    await at(`/documents/${recurring.id}/rebill`).expect(201)
  })

  it('goes on before an invoice over the difference where its own step comes to nought (#1249)', async () => {
    // 1,00 € for 2027: up to 03.01. one cent stays, up to 06.01. two.
    const { recurring, contractId } = await putRightUntil('2027-01-03', '2026-12-01', 100)
    const endsOn = (day: string) =>
      admin.query('update maintenance_contracts set ends_on = $1 where id = $2', [day, contractId])
    const at = (path: string) => http().post(path).set('x-test-identity', office())
    const moved = async () =>
      (
        (
          await http()
            .get(`/documents/${recurring.id}/recurring-check`)
            .set('x-test-identity', office())
            .expect(200)
        ).body as { endMoved?: unknown }
      ).endMoved

    // 04. to 06.01. billed again, one cent; then back to the 04.01., which
    // takes that cent back at it and leaves the 04.01. inside it.
    await endsOn('2027-01-06')

    const bill = (await at(`/documents/${recurring.id}/rebill`).expect(201)).body as DocumentRow

    await issue(bill.id).expect(201)
    await endsOn('2027-01-04')
    await issue(
      (
        (await at(`/documents/${recurring.id}/corrections`).send({ afterEnd: true }).expect(201))
          .body as DocumentRow
      ).id,
    ).expect(201)

    // Now 01.01.: at it nothing is left, but the cent of 02. and 03.01. at
    // the recurring invoice is.
    await endsOn('2027-01-01')
    expect(await moved()).toMatchObject({
      kind: 'correction',
      from: '2027-01-02',
      until: '2027-01-03',
      differenceCents: 1,
      target: { id: recurring.id },
    })
  })

  it('takes the end of a first term that does not renew once the notice is taken back (#1249)', async () => {
    const { recurring, contractId } = await putRightUntil('2027-03-31', '2027-02-15')

    // The notice taken back, but the contract does not renew: it ended with
    // its first term on 31.12.2026, before the period. Nothing is billed
    // again; what the correction left of the period goes back too.
    await admin.query(
      `update maintenance_contracts
          set cancelled_on = null, ends_on = null, renewal = 'none', renewal_months = null
        where id = $1`,
      [contractId],
    )

    const checked = await http()
      .get(`/documents/${recurring.id}/recurring-check`)
      .set('x-test-identity', office())
      .expect(200)

    expect((checked.body as { endMoved?: unknown }).endMoved).toMatchObject({
      kind: 'correction',
      endsOn: '2026-12-31',
      from: '2027-01-01',
      until: '2027-03-31',
      differenceCents: 11_540,
    })
    await http()
      .post(`/documents/${recurring.id}/rebill`)
      .set('x-test-identity', office())
      .expect(409)
  })

  it('takes back what is left of the tax, so that two halves take back all of it (#1250)', async () => {
    // 6,18 € at 19 per cent: 1,17 € tax. Each half on its own rounds to 0,59 €.
    const invoice = await draft('final_invoice', period)

    await add(invoice.id, {
      designation: 'Kleinmaterial',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 618,
    })
    await issue(invoice.id).expect(201)

    const first = await correctionOf(invoice.id, -309)

    await issue(first.id).expect(201)

    const second = await correctionOf(invoice.id, -309)

    // Issued, which refused it before: it would have taken back 0,59 € of 0,58 €.
    await issue(second.id).expect(201)

    const taken = [await snapshotOf(first.id), await snapshotOf(second.id)].map(
      (content) => content?.totals.byRate[0]?.taxCents,
    )

    expect(taken).toEqual([-58, -59])

    // Nothing is left to take back, and no more than was charged went back.
    const third = await correctionOf(invoice.id, -1)

    expect(String((await issue(third.id).expect(422)).body.message)).toContain('nur noch')
  })

  it('says nothing about a cash discount in the draft of a correction (#1251)', async () => {
    // Two invoices of 100,03 € net, a discount of 2,38 € granted on one.
    const plain = await draft('final_invoice', period)
    const discounted = await draft('final_invoice', {
      ...period,
      cashDiscountHundredths: 200,
      cashDiscountDays: 10,
    })

    for (const invoice of [plain, discounted]) {
      await add(invoice.id, {
        designation: 'Zählerschrank setzen',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_003,
      })
      await issue(invoice.id).expect(201)
    }

    await http()
      .post('/payments')
      .set('x-test-identity', office())
      .send({
        customerId,
        amountCents: 11_666,
        receivedOn: '2026-09-20',
        shares: [{ documentId: discounted.id, amountCents: 11_666, discountCents: 238 }],
      })
      .expect(201)

    const ofPlain = await correctionOf(plain.id, -9_997)
    const ofDiscounted = await correctionOf(discounted.id, -9_997)
    const taxOf = (id: string) =>
      database.forTenant({ tenantId: north.id } as never, async (tx) => {
        const [row] = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, id as never))

        return row ? (await contentOf(tx, row, shippedRules)).totals.taxCents : undefined
      })

    // A draft, which anyone who writes documents may print, reckons without
    // the payment: both say the same, -19,00 €. With the discount the second
    // would say -18,99 €.
    expect([await taxOf(ofPlain.id), await taxOf(ofDiscounted.id)]).toEqual([-1_900, -1_900])
    // Issuing, by one who may issue, reckons with it: more than is left besides it is refused.
    expect(String((await issue(ofDiscounted.id).expect(422)).body.message)).toContain(
      'gewährten Skonto',
    )
  })

  it('reckons the tax of an issued correction against the cash discount granted (#1251)', async () => {
    // 4,35 € net, 0,83 € tax; 5,02 € paid with 0,16 € discount granted.
    const invoice = await draft('final_invoice', {
      ...period,
      cashDiscountHundredths: 300,
      cashDiscountDays: 10,
    })

    await add(invoice.id, {
      designation: 'Kleinmaterial',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 435,
    })
    await issue(invoice.id).expect(201)
    await http()
      .post('/payments')
      .set('x-test-identity', office())
      .send({
        customerId,
        amountCents: 502,
        receivedOn: '2026-09-20',
        shares: [{ documentId: invoice.id, amountCents: 502, discountCents: 16 }],
      })
      .expect(201)

    // All the net left besides the discount: its tax is what is left of the
    // tax there, 0,80 €, not 0,81 € by its own rounding, which would take
    // back more than is left.
    const correction = await correctionOf(invoice.id, -422)

    await issue(correction.id).expect(201)
    expect((await snapshotOf(correction.id))?.totals.byRate[0]?.taxCents).toBe(-80)
  })

  it('is no link of the chain, and an invoice may have more than one', async () => {
    const progress = await issuedInvoice('progress_invoice')

    await issue((await correctionOf(progress.id, -10_000)).id).expect(201)
    await issue((await correctionOf(progress.id, -10_000)).id).expect(201)

    // The chain goes on behind the invoice.
    await http()
      .post(`/documents/${progress.id}/successors`)
      .set('x-test-identity', office())
      .send({ kind: 'final_invoice', documentDate: '2026-09-18' })
      .expect(201)
  })

  it('takes a corrected progress invoice off a final invoice by what it asks for after its corrections', async () => {
    const accrual = await booking('Soll-Betrieb mit Abschlag')
    const at = (path: string) => http().post(path).set('x-test-identity', accrual.office)
    const line = (unitPriceCents: number) => ({
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents,
    })
    const progress = (
      await at('/documents')
        .send({
          customerId: accrual.customerId,
          kind: 'progress_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${progress.id}/lines`).send(line(100_000)).expect(201)

    const issued = (await at(`/documents/${progress.id}/issue`).expect(201)).body as DocumentRow
    const correction = (await at(`/documents/${progress.id}/corrections`).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`).send(line(-20_000)).expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)
    // A progress invoice owes its tax with the payment: it comes off the tax not due.
    expect(await balanceOf(accrual.id, '1766')).toBe(-19_000 + 3_800)
    expect(await balanceOf(accrual.id, '1776')).toBe(0)

    // A second correction, drafted before the final invoice and issued after it.
    const late = (await at(`/documents/${progress.id}/corrections`).expect(201)).body as DocumentRow

    await at(`/documents/${late.id}/lines`).send(line(-10_000)).expect(201)

    const final = (
      await at(`/documents/${progress.id}/successors`)
        .send({ kind: 'final_invoice', documentDate: '2026-09-18' })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${final.id}/issue`)
      .send({ received: { [issued.number ?? '']: 0 } })
      .expect(201)
    // The final invoice, with the lines of the progress invoice, books the
    // whole work and takes off what the progress invoice booked after its
    // correction, nothing more.
    expect(await balanceOf(accrual.id, '8400')).toBe(-100_000)
    expect(await balanceOf(accrual.id, '1776')).toBe(-19_000)
    expect(await balanceOf(accrual.id, '1766')).toBe(0)

    // Taken off, the progress invoice is corrected no more.
    const { rows } = await admin.query<{ number: string }>(
      'select number from documents where id = $1',
      [final.id],
    )
    const number = rows[0]?.number ?? ''
    const sentence =
      `Die Schlussrechnung ${number} zieht die Abschlagsrechnung ${issued.number ?? ''} ` +
      `schon ab. Was nicht mehr stimmt, korrigiert deshalb eine Rechnungskorrektur der Schlussrechnung ${number}.`

    expect(
      ((await at(`/documents/${progress.id}/corrections`).expect(409)).body as { message: string })
        .message,
    ).toBe(sentence)
    expect(
      ((await at(`/documents/${late.id}/issue`).expect(409)).body as { message: string }).message,
    ).toBe(sentence)
  })

  it('moves the tax back with money going back, also once a final invoice booked the whole work (#1255)', async () => {
    const accrual = await booking('Soll-Betrieb mit bezahltem Abschlag')
    const at = (path: string) => http().post(path).set('x-test-identity', accrual.office)
    const line = (unitPriceCents: number) => ({
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents,
    })
    const progress = (
      await at('/documents')
        .send({
          customerId: accrual.customerId,
          kind: 'progress_invoice',
          documentDate: '2026-09-18',
          serviceFrom: '2026-09-01',
          serviceUntil: '2026-09-30',
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${progress.id}/lines`).send(line(100_000)).expect(201)

    const issued = (await at(`/documents/${progress.id}/issue`).expect(201)).body as DocumentRow
    // Paid in full before the work was done, a payment in advance.
    const paid = (
      await at('/payments')
        .send({
          customerId: accrual.customerId,
          amountCents: 119_000,
          receivedOn: '2026-09-20',
          shares: [{ documentId: progress.id, amountCents: 119_000 }],
        })
        .expect(201)
    ).body as { payment: { id: string } }
    const correction = (await at(`/documents/${progress.id}/corrections`).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`).send(line(-20_000)).expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    // Before the final invoice, a payment in advance paid back takes its tax back.
    const before = await balanceOf(accrual.id, '1776')

    await at(`/payments/${paid.payment.id}/refunds`)
      .send({ amountCents: 11_900, on: '2026-10-01' })
      .expect(201)
    expect(await balanceOf(accrual.id, '1776')).toBe(before + 1_900)

    const final = (
      await at(`/documents/${progress.id}/successors`)
        .send({ kind: 'final_invoice', documentDate: '2026-10-05' })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${final.id}/issue`)
      .send({ received: { [issued.number ?? '']: 95_200 } })
      .expect(201)

    // What came in by then came on 20.09.: the correction brought no money.
    const { rows: frozen } = await admin.query<{
      content: { deductions: { receivedOn: string | null }[] }
    }>('select content from document_snapshots where document_id = $1', [final.id])

    expect(frozen[0]?.content.deductions[0]?.receivedOn).toBe('2026-09-20')

    // After it, the tax of the 119,00 € the customer still has as credit is
    // still due, as the payment made it, and goes back with the money (#1255).
    // Before, money going back after a final invoice moved none of it, and the
    // 19,00 € stayed due and missing from the tax not due for good.
    const due = await balanceOf(accrual.id, '1776')

    await at(`/payments/${paid.payment.id}/refunds`)
      .send({ amountCents: 11_900, on: '2026-10-06' })
      .expect(201)
    expect(await balanceOf(accrual.id, '1776')).toBe(due + 1_900)
    expect(await balanceOf(accrual.id, '1766')).toBe(0)
  })

  it('leaves the tax of a late payment where it is once a correction gave money of it back', async () => {
    const accrual = await booking('Soll-Betrieb mit spätem Abschlag')
    const at = (path: string) => http().post(path).set('x-test-identity', accrual.office)
    const line = (unitPriceCents: number) => ({
      designation: 'Zählerschrank setzen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents,
    })
    const progress = (
      await at('/documents')
        .send({
          customerId: accrual.customerId,
          kind: 'progress_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${progress.id}/lines`).send(line(100_000)).expect(201)

    const issued = (await at(`/documents/${progress.id}/issue`).expect(201)).body as DocumentRow
    // Paid after the day of the work.
    const paid = (
      await at('/payments')
        .send({
          customerId: accrual.customerId,
          amountCents: 119_000,
          receivedOn: '2026-09-20',
          shares: [{ documentId: progress.id, amountCents: 119_000 }],
        })
        .expect(201)
    ).body as { payment: { id: string } }
    const correction = (await at(`/documents/${progress.id}/corrections`).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`).send(line(-20_000)).expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const final = (
      await at(`/documents/${progress.id}/successors`)
        .send({ kind: 'final_invoice', documentDate: '2026-10-05' })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${final.id}/issue`)
      .send({ received: { [issued.number ?? '']: 95_200 } })
      .expect(201)

    const { rows } = await admin.query<{ reversed: string }>(
      `select count(*) as reversed from journal_entries r
         join journal_entries e on e.id = r.reverses_id
        where e.payment_id = $1`,
      [paid.payment.id],
    )

    expect(Number(rows[0]?.reversed)).toBe(0)
  })

  it('lessens what is open on an invoice nothing or a part came in on', async () => {
    const unpaid = await issuedInvoice()

    await issue((await correctionOf(unpaid.id, -20_000)).id).expect(201)
    expect(await openOf(unpaid.id)).toBe(119_000 - 23_800)

    const part = await issuedInvoice()

    await pay(part.id, 50_000)
    await issue((await correctionOf(part.id, -20_000)).id).expect(201)
    expect(await openOf(part.id)).toBe(119_000 - 50_000 - 23_800)
    // Less than was open: nothing goes back.
    expect(await releasesOf(part.id)).toEqual([])
  })

  it('gives back what goes beyond what is open as the credit of the payment that came last', async () => {
    const invoice = await issuedInvoice()
    const first = await pay(invoice.id, 100_000)
    const last = await pay(invoice.id, 19_000)

    // 238,00 € taken back of an invoice paid in full: 190,00 € from the last
    // payment, which paid that much, 48,00 € from the one before.
    await issue((await correctionOf(invoice.id, -20_000)).id).expect(201)
    expect(await releasesOf(invoice.id)).toEqual([
      { payment_id: last, amount_cents: 19_000 },
      { payment_id: first, amount_cents: 4_800 },
    ])
    expect(await openOf(invoice.id)).toBe(0)
    expect(await creditOf(last)).toBe(19_000)
    expect(await creditOf(first)).toBe(4_800)

    // A second correction gives back further, from what is still paid.
    await issue((await correctionOf(invoice.id, -10_000)).id).expect(201)
    expect(await creditOf(first)).toBe(4_800 + 11_900)
  })

  it('opens the invoice again for what it asks for after its corrections when a payment is reversed', async () => {
    const invoice = await issuedInvoice()
    const paid = await pay(invoice.id, 119_000)

    await issue((await correctionOf(invoice.id, -20_000)).id).expect(201)
    expect(await creditOf(paid)).toBe(23_800)

    // What the dialog of the reversal names: what the payment still pays on
    // the invoice, and the credit, together the payment.
    const card = (
      await http()
        .get(`/documents/${invoice.id}/payments`)
        .set('x-test-identity', office())
        .expect(200)
    ).body as {
      payments: {
        releasedCents: number
        spread: { invoices: { amountCents: number }[]; creditCents: number }
      }[]
    }

    // The card at the invoice names what went back as credit.
    expect(card.payments[0]?.releasedCents).toBe(23_800)

    expect(card.payments[0]?.spread.invoices.map((part) => part.amountCents)).toEqual([95_200])
    expect(card.payments[0]?.spread.creditCents).toBe(23_800)

    // Confirmed against a credit that came another way, the reversal waits:
    // what was released says it (#330).
    await http()
      .post(`/payments/${paid}/reversal`)
      .set('x-test-identity', office())
      .send({ creditCents: 23_800, releasedCents: 0 })
      .expect(422)
    // What was released alone is checked as well.
    await http()
      .post(`/payments/${paid}/reversal`)
      .set('x-test-identity', office())
      .send({ releasedCents: 0 })
      .expect(422)
    await http()
      .post(`/payments/${paid}/reversal`)
      .set('x-test-identity', office())
      .send({ creditCents: 23_800, releasedCents: 23_800 })
      .expect(200)
    expect(await openOf(invoice.id)).toBe(119_000 - 23_800)
    expect(await creditOf(paid)).toBe(0)
  })

  it('books the lessening of revenue and tax against receivables, as the invoice was taxed', async () => {
    const accrual = await booking('Betrieb unter Soll-Versteuerung')

    await correctedIn(accrual)
    // 1.190,00 € booked, 238,00 € taken back: on receivables, revenue and the tax due.
    expect(await balanceOf(accrual.id, '1400')).toBe(119_000 - 23_800)
    expect(await balanceOf(accrual.id, '8400')).toBe(-100_000 + 20_000)
    expect(await balanceOf(accrual.id, '1776')).toBe(-19_000 + 3_800)

    const cash = await booking('Betrieb unter Ist-Versteuerung', true)

    await correctedIn(cash)
    // Under cash accounting the tax comes off the tax not due.
    expect(await balanceOf(cash.id, '1766')).toBe(-19_000 + 3_800)
    expect(await balanceOf(cash.id, '1776')).toBe(0)
  })

  it('moves the tax of a part paid back with the money under cash accounting', async () => {
    const cash = await booking('Ist-Betrieb mit Rückzahlung', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)
    const { paymentId } = await correctedIn(cash, 119_000)

    // Paid in full, the tax was due; the correction took its part off the tax not due.
    expect(await balanceOf(cash.id, '1776')).toBe(-19_000)
    expect(await balanceOf(cash.id, '1766')).toBe(3_800)

    // Half of the credit paid back: half of the tax of the correction comes off.
    await at(`/payments/${paymentId}/refunds`)
      .send({ amountCents: 11_900, on: '2026-10-01' })
      .expect(201)
    expect(await balanceOf(cash.id, '1776')).toBe(-19_000 + 1_900)
    expect(await balanceOf(cash.id, '1766')).toBe(1_900)

    // The other half set off against a second invoice: its own tax falls due,
    // the tax of the correction comes off.
    const second = await invoiceIn(cash)

    await at(`/payments/${paymentId}/set-offs`)
      .send({ documentId: second.id, amountCents: 11_900, on: '2026-10-01' })
      .expect(201)
    // Due: 152,00 € of the first, 19,00 € of the second; not due the rest of the second.
    expect(await balanceOf(cash.id, '1776')).toBe(-17_100)
    expect(await balanceOf(cash.id, '1766')).toBe(-17_100)
  })

  it('gives back the tax of releases before what was paid beyond an invoice', async () => {
    const cash = await booking('Ist-Betrieb mit Überzahlung', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)
    // 100,00 € paid beyond the invoice, 238,00 € released by the correction.
    const { paymentId } = await correctedIn(cash, 129_000)

    await at(`/payments/${paymentId}/refunds`)
      .send({ amountCents: 23_800, on: '2026-10-01' })
      .expect(201)
    expect(await balanceOf(cash.id, '1776')).toBe(-19_000 + 3_800)

    // The overpayment paid back carries no tax.
    await at(`/payments/${paymentId}/refunds`)
      .send({ amountCents: 10_000, on: '2026-10-01' })
      .expect(201)
    expect(await balanceOf(cash.id, '1776')).toBe(-19_000 + 3_800)
    expect(await balanceOf(cash.id, '1766')).toBe(0)
  })

  it('moves no tax with the money where the tax went with the work', async () => {
    const accrual = await booking('Soll-Betrieb mit Rückzahlung')
    const { paymentId } = await correctedIn(accrual, 119_000)

    expect(await balanceOf(accrual.id, '1776')).toBe(-19_000 + 3_800)
    await http()
      .post(`/payments/${paymentId}/refunds`)
      .set('x-test-identity', accrual.office)
      .send({ amountCents: 23_800, on: '2026-10-01' })
      .expect(201)
    expect(await balanceOf(accrual.id, '1776')).toBe(-19_000 + 3_800)
    expect(await balanceOf(accrual.id, '1766')).toBe(0)
  })

  it('keeps the corrected invoice from being cancelled, and a draft correction of a cancelled one from being issued', async () => {
    const invoice = await issuedInvoice()
    const correction = await correctionOf(invoice.id, -20_000)
    const issued = (await issue(correction.id).expect(201)).body as DocumentRow

    expect(
      (
        (
          await http()
            .post(`/documents/${invoice.id}/cancellation`)
            .set('x-test-identity', office())
            .expect(409)
        ).body as { message: string }
      ).message,
    ).toBe(
      `Zu dieser Rechnung gibt es die Rechnungskorrektur ${issued.number ?? ''}. Eine korrigierte Rechnung wird nicht storniert: Was noch nicht stimmt, korrigiert eine weitere Rechnungskorrektur.`,
    )

    const other = await issuedInvoice()
    const waiting = await correctionOf(other.id, -20_000)

    await http()
      .post(`/documents/${other.id}/cancellation`)
      .set('x-test-identity', office())
      .expect(201)
    expect(((await issue(waiting.id).expect(409)).body as { message: string }).message).toBe(
      `Die Rechnung ${other.number ?? ''} ist storniert. Eine stornierte Rechnung wird nicht mehr korrigiert.`,
    )
  })
})

describe('the parts of a payment after a correction (#1236)', () => {
  it('lie over the rates as the invoice asks after it, and the tax due moves between them under cash accounting', async () => {
    const cash = await booking('Ist-Betrieb mit zwei Sätzen', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)
    const due = (rate: 'standard' | 'reduced') =>
      accountFor('skr03', `output_vat_${rate}`, '2026-09-20').number
    const notDue = (rate: 'standard' | 'reduced') =>
      accountFor('skr03', `output_vat_not_due_${rate}`, '2026-09-20').number
    const invoice = (
      await at('/documents')
        .send({
          customerId: cash.customerId,
          kind: 'final_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    // 119,00 € at 19 % and 107,00 € at 7 %.
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
        vatRate: 'reduced',
      })
      .expect(201)
    await at(`/documents/${invoice.id}/issue`).expect(201)

    // 113,00 € paid: half the invoice, 59,50 € at 19 % and 53,50 € at 7 %.
    const paid = (
      await at(`/documents/${invoice.id}/payments`)
        .send({ amountCents: 11_300, receivedOn: '2026-09-20' })
        .expect(201)
    ).body as { payment: { id: string } }

    // The correction strikes what was billed at 19 %.
    const correction = (await at(`/documents/${invoice.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -10_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const { rows } = await admin.query<{
      kind: string
      amount_cents: number
      split: { byRate: { rate: string; grossCents: number; netCents: number; taxCents: number }[] }
    }>(
      `select kind, amount_cents, split from payment_allocations
        where payment_id = $1 and kind in ('release', 'reshare') order by created_at`,
      [paid.payment.id],
    )

    // 6,00 € go back at 19 %; of what stays paid, 107,00 €, all is at 7 % now.
    // Written in one transaction, both have the same moment: told by their kind.
    const of = (kind: string) => rows.filter((row) => row.kind === kind)

    expect(of('release').map((row) => row.amount_cents)).toEqual([600])
    expect(of('reshare').map((row) => row.amount_cents)).toEqual([0])

    const moved = new Map(of('reshare')[0]?.split.byRate.map((entry) => [entry.rate, entry]))

    expect(moved.get('standard')).toMatchObject({
      grossCents: -5_350,
      netCents: -4_496,
      taxCents: -854,
    })
    expect(moved.get('reduced')).toMatchObject({
      grossCents: 5_350,
      netCents: 5_000,
      taxCents: 350,
    })

    // The tax due follows: 7,00 € at 7 % for the 107,00 € paid, and at 19 %
    // only what the released 6,00 € still carry until they go back.
    expect(await balanceOf(cash.id, due('reduced'))).toBe(-700)
    expect(await balanceOf(cash.id, notDue('reduced'))).toBe(0)
    expect(await balanceOf(cash.id, due('standard'))).toBe(-96)
    expect(await balanceOf(cash.id, notDue('standard'))).toBe(96)

    // A reshare brings no money: one with an amount is refused.
    await expect(
      admin.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, document_id, correction_id, amount_cents, allocated_on, split)
         values ($1, $2, 'reshare', $3, $4, 1, '2026-09-20', $5)`,
        [
          cash.id,
          paid.payment.id,
          invoice.id,
          correction.id,
          JSON.stringify(of('reshare')[0]?.split),
        ],
      ),
    ).rejects.toThrow(/payment_allocations_amount_positive/)

    // Reversed, the payment takes the move back with it.
    await at(`/payments/${paid.payment.id}/reversal`).send({}).expect(200)
    expect(await balanceOf(cash.id, due('reduced'))).toBe(0)
    expect(await balanceOf(cash.id, due('standard'))).toBe(0)
  })

  it('leaves the booking of a progress invoice whose parts moved where it is when the final invoice comes', async () => {
    const accrual = await booking('Soll-Betrieb mit zwei Sätzen im Abschlag')
    const at = (path: string) => http().post(path).set('x-test-identity', accrual.office)
    const progress = (
      await at('/documents')
        .send({
          customerId: accrual.customerId,
          kind: 'progress_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${progress.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await at(`/documents/${progress.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
        vatRate: 'reduced',
      })
      .expect(201)

    const issued = (await at(`/documents/${progress.id}/issue`).expect(201)).body as DocumentRow
    // Paid after the work: 100,00 € of 226,00 €.
    const paid = (
      await at(`/documents/${progress.id}/payments`)
        .send({ amountCents: 10_000, receivedOn: '2026-09-20' })
        .expect(201)
    ).body as { payment: { id: string } }
    // The correction strikes the 19 %: 107,00 € are left, more than was paid,
    // so nothing goes back, and the 100,00 € move to 7 %.
    const correction = (await at(`/documents/${progress.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -10_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const kinds = await admin.query<{ kind: string }>(
      `select kind from payment_allocations where payment_id = $1 order by created_at`,
      [paid.payment.id],
    )

    expect(kinds.rows.map((row) => row.kind)).toEqual(['invoice', 'reshare'])

    const final = (
      await at(`/documents/${progress.id}/successors`)
        .send({ kind: 'final_invoice', documentDate: '2026-09-25' })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${final.id}/issue`)
      .send({ received: { [issued.number ?? '']: 10_000 } })
      .expect(201)

    // Its parts are no longer one allocation: the booking of the payment
    // stays on the day it came, as with a release, and is not reversed.
    const reversed = await admin.query<{ count: string }>(
      `select count(*) as count from journal_entries
        where payment_id = $1 and kind = 'reversal'`,
      [paid.payment.id],
    )

    expect(Number(reversed.rows[0]?.count)).toBe(0)

    // The final invoice makes the tax of the whole work due: nothing is left
    // as not due at either rate.
    for (const rate of ['standard', 'reduced'] as const) {
      expect(
        await balanceOf(
          accrual.id,
          accountFor('skr03', `output_vat_not_due_${rate}`, '2026-09-25').number,
        ),
      ).toBe(0)
    }
  })

  it('leaves a cash discount granted on its rates and lays the money over the rest', async () => {
    const cash = await booking('Ist-Betrieb mit Skonto auf zwei Sätzen', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)
    const invoice = (
      await at('/documents')
        .send({
          customerId: cash.customerId,
          kind: 'final_invoice',
          documentDate: '2026-09-18',
          cashDiscountHundredths: 200,
          cashDiscountDays: 10,
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    // 1.190,00 € at 19 % and 1.070,00 € at 7 %.
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 100_000,
      })
      .expect(201)
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 100_000,
        vatRate: 'reduced',
      })
      .expect(201)
    await at(`/documents/${invoice.id}/issue`).expect(201)

    // Paid in full less 2 % discount: 2.214,80 € and 45,20 €.
    const paid = (
      await at('/payments')
        .send({
          customerId: cash.customerId,
          amountCents: 221_480,
          receivedOn: '2026-09-20',
          shares: [{ documentId: invoice.id, amountCents: 221_480, discountCents: 4_520 }],
        })
        .expect(201)
    ).body as { payment: { id: string } }
    // 500,00 € net taken off at 19 %; 595,00 € go back as credit and are paid back.
    const correction = (await at(`/documents/${invoice.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -50_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)
    await at(`/payments/${paid.payment.id}/refunds`)
      .send({ amountCents: 59_500, on: '2026-09-25' })
      .expect(201)

    // Money and discount together are at each rate what the invoice asks for:
    // 595,00 € at 19 % and 1.070,00 € at 7 %.
    const { rows } = await admin.query<{
      kind: string
      split: { byRate: { rate: string; grossCents: number }[] } | null
      discount_split: { byRate: { rate: string; grossCents: number }[] } | null
    }>(
      `select kind, split, discount_split from payment_allocations
        where payment_id = $1 and document_id = $2`,
      [paid.payment.id, invoice.id],
    )
    const byRate = new Map<string, number>()

    for (const row of rows) {
      const sign = row.kind === 'release' ? -1 : 1

      for (const entry of row.split?.byRate ?? []) {
        byRate.set(entry.rate, (byRate.get(entry.rate) ?? 0) + sign * entry.grossCents)
      }

      for (const entry of row.discount_split?.byRate ?? []) {
        byRate.set(entry.rate, (byRate.get(entry.rate) ?? 0) + entry.grossCents)
      }
    }

    expect(Object.fromEntries(byRate)).toEqual({ standard: 59_500, reduced: 107_000 })

    // Paid in full and the credit paid back, no tax is left as not due.
    for (const rate of ['standard', 'reduced'] as const) {
      expect(
        await balanceOf(
          cash.id,
          accountFor('skr03', `output_vat_not_due_${rate}`, '2026-09-25').number,
        ),
      ).toBe(0)
    }
  })

  it('books the move of a payment from before the chart as a change in the period of the correction', async () => {
    const cash = await booking('Ist-Betrieb, Zahlung vor dem Kontenrahmen', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)

    // Before the chart is chosen: invoice and payment book nothing.
    await admin.query('delete from chart_choices where tenant_id = $1', [cash.id])

    const invoice = (
      await at('/documents')
        .send({
          customerId: cash.customerId,
          kind: 'final_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
        vatRate: 'reduced',
      })
      .expect(201)
    await at(`/documents/${invoice.id}/issue`).expect(201)

    const paid = (
      await at(`/documents/${invoice.id}/payments`)
        .send({ amountCents: 10_000, receivedOn: '2026-09-20' })
        .expect(201)
    ).body as { payment: { id: string } }

    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      cash.id,
      'skr03',
    ])

    const correction = (await at(`/documents/${invoice.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -10_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const { rows } = await admin.query<{ id: string; booked: string }>(
      `select a.id, (select count(*) from journal_entries e where e.allocation_id = a.id) as booked
         from payment_allocations a where a.payment_id = $1 and a.kind = 'reshare'`,
      [paid.payment.id],
    )

    // Its tax was declared before the chart; the change is declared now, as
    // giving back a release of it is (section 17 (1) UStG).
    expect(rows).toHaveLength(1)
    expect(Number(rows[0]?.booked)).toBe(1)
  })

  it('books the move of a part set off from a credit after the chart was chosen', async () => {
    const cash = await booking('Ist-Betrieb, Guthaben vor dem Kontenrahmen', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)

    await admin.query('delete from chart_choices where tenant_id = $1', [cash.id])

    // Paid without an invoice before the chart: all of it is credit, outside the journal.
    const credit = (
      await at('/payments')
        .send({
          customerId: cash.customerId,
          amountCents: 10_000,
          receivedOn: '2026-09-17',
          shares: [],
        })
        .expect(201)
    ).body as { payment: { id: string } }

    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      cash.id,
      'skr03',
    ])

    const invoice = (
      await at('/documents')
        .send({
          customerId: cash.customerId,
          kind: 'final_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
        vatRate: 'reduced',
      })
      .expect(201)
    await at(`/documents/${invoice.id}/issue`).expect(201)
    // Set off after the chart: this part is booked.
    await at(`/payments/${credit.payment.id}/set-offs`)
      .send({ documentId: invoice.id, amountCents: 10_000, on: '2026-09-20' })
      .expect(201)

    const correction = (await at(`/documents/${invoice.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -10_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const { rows } = await admin.query<{ booked: string }>(
      `select (select count(*) from journal_entries e where e.allocation_id = a.id) as booked
         from payment_allocations a where a.payment_id = $1 and a.kind = 'reshare'`,
      [credit.payment.id],
    )

    // The payment is outside the journal, the part it moves is not: booked.
    expect(rows.map((row) => Number(row.booked))).toEqual([1])
  })

  it('books the whole move of a payment paid on the invoice before and after the chart', async () => {
    const cash = await booking('Ist-Betrieb, eine Zahlung vor und nach dem Kontenrahmen', true)
    const at = (path: string) => http().post(path).set('x-test-identity', cash.office)

    await admin.query('delete from chart_choices where tenant_id = $1', [cash.id])

    const invoice = (
      await at('/documents')
        .send({
          customerId: cash.customerId,
          kind: 'final_invoice',
          documentDate: '2026-09-18',
          ...period,
        })
        .expect(201)
    ).body as DocumentRow

    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Leuchten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
      })
      .expect(201)
    await at(`/documents/${invoice.id}/lines`)
      .send({
        designation: 'Fachbuch',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 10_000,
        vatRate: 'reduced',
      })
      .expect(201)
    await at(`/documents/${invoice.id}/issue`).expect(201)

    // 200,00 € before the chart: 100,00 € on the invoice, outside the journal, 100,00 € credit.
    const paid = (
      await at('/payments')
        .send({
          customerId: cash.customerId,
          amountCents: 20_000,
          receivedOn: '2026-09-19',
          shares: [{ documentId: invoice.id, amountCents: 10_000 }],
        })
        .expect(201)
    ).body as { payment: { id: string } }

    await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
      cash.id,
      'skr03',
    ])
    // The credit set off after the chart: this half is booked.
    await at(`/payments/${paid.payment.id}/set-offs`)
      .send({ documentId: invoice.id, amountCents: 10_000, on: '2026-09-20' })
      .expect(201)

    const correction = (await at(`/documents/${invoice.id}/corrections`).send({}).expect(201))
      .body as DocumentRow

    await at(`/documents/${correction.id}/lines`)
      .send({
        designation: 'Leuchten zurück',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: -10_000,
      })
      .expect(201)
    await at(`/documents/${correction.id}/issue`).expect(201)

    const { rows } = await admin.query<{
      id: string
      split: { byRate: { rate: string; taxCents: number }[] }
    }>(`select id, split from payment_allocations where payment_id = $1 and kind = 'reshare'`, [
      paid.payment.id,
    ])
    const moved = rows[0]
    const standardTax =
      moved?.split.byRate.find((entry) => entry.rate === 'standard')?.taxCents ?? 0
    const lines = await admin.query<{ account: string; side: string; amount_cents: number }>(
      `select l.account, l.side, l.amount_cents from journal_lines l
         join journal_entries e on e.id = l.entry_id where e.allocation_id = $1`,
      [moved?.id],
    )
    const due = accountFor('skr03', 'output_vat_standard', '2026-09-20').number

    // Before or after the chart, the change is booked in full.
    expect(standardTax).not.toBe(0)
    expect(
      lines.rows
        .filter((line) => line.account === due)
        .reduce(
          (sum, line) =>
            sum + (line.side === 'debit' ? Number(line.amount_cents) : -Number(line.amount_cents)),
          0,
        ),
    ).toBe(-standardTax)
  })
})
