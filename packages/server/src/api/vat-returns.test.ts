import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { IsoDate, TenantId } from '@opengewerk/domain'
import { invoiceParticulars } from '@opengewerk/domain/incoming-invoice'
import { Database, newId } from '@opengewerk/platform-server'
import { asSomebodyElse } from '@opengewerk/platform-server/testing'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closePeriod } from '../database/journal.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { untilWaiting } from '../database/test-locks.js'
import { refundCredit } from '../payments/payments.js'
import { splitsPending } from '../payments/pending.js'
import { untaxedPaymentsOf } from '../vat-return/due.js'
import { ApiModule } from './api.module.js'
import { waitingFor } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The VAT return (#342) through HTTP: every tax group of the documents in its
 * field, by the taxation of the business, the special prepayment in December,
 * and the return handed in, which closes its months and keeps its figures.
 */

let admin: Pool
let database: Database
let app: INestApplication

type Body = Record<string, unknown>

interface Business {
  readonly id: TenantId
  readonly office: string
  readonly owner: string
  readonly customer: string
  readonly builder: string
}

async function call(
  method: 'get' | 'post' | 'patch',
  path: string,
  who: string,
  status: number,
  body: Body = {},
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, answer.body]).toEqual([status, expect.anything()])

  return answer.body as Body
}

const said = (body: Body) => String(body['message'])

async function set(of: Business, key: string, value: number, from = '2026-01-01') {
  await call('post', '/settings/parameters', of.owner, 201, { key, from, value })
}

/** What enters an invoice of a supplier, and approves it unless it is told not to. */
async function billsOf(of: Business) {
  const supplier = String(
    (
      await admin.query<{ id: string }>(
        "insert into suppliers (tenant_id, name) values ($1, 'Grossiste') returning id",
        [of.id],
      )
    ).rows[0]?.id,
  )
  const bill = async (number: string, body: Body, { approved = true } = {}) => {
    const { id } = await call('post', '/incoming-invoices', of.office, 201, {
      supplierId: supplier,
      number,
      creditNote: false,
      dueOn: null,
      discounts: [],
      particulars: [...invoiceParticulars],
      ...body,
    })

    if (approved) {
      await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })
    }

    return String(id)
  }

  return bill
}

/** What stands on an invoice of a supplier. */
const bought = (account: string, tax: string, netCents: number) => ({
  account,
  tax,
  netCents,
  taxCents: 0,
  jobId: null,
})

/** The days from which something was entered for the extension, the oldest first. */
async function begun(of: Business): Promise<string[]> {
  const { rows } = await admin.query<{ from: string }>(
    `select valid_from::text as from from tenant_parameters
      where tenant_id = $1 and key = 'vat_return.extension' order by valid_from`,
    [of.id],
  )

  return rows.map(({ from }) => from)
}

async function business(
  name: string,
  setup: { readonly months?: 1 | 3; readonly cash?: boolean; readonly chart?: boolean } = {},
): Promise<Business> {
  const id = newId<'tenant'>() as TenantId
  const office = as(id, 'office')
  const owner = as(id, 'owner')

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)

  if (setup.chart !== false) {
    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [id])
  }

  const customer = async (body: Body) =>
    String((await call('post', '/customers', office, 201, { ...invoiceable, ...body }))['id'])
  const of = {
    id,
    office,
    owner,
    customer: await customer({ kind: 'private', name: 'Familie Berg' }),
    builder: await customer({ kind: 'business', name: 'Bau Nord GmbH', vatId: 'DE136695976' }),
  }

  await set(of, 'vat_return.months', setup.months ?? 1)

  if (setup.cash) {
    await set(of, 'cash_accounting.permitted', 1)
  }

  return of
}

const september = {
  documentDate: '2026-09-18',
  serviceFrom: '2026-09-01',
  serviceUntil: '2026-09-15',
}

/** Issues an invoice with a line per amount, and returns it. */
async function invoice(
  of: Business,
  lines: readonly { readonly cents: number; readonly vatRate?: string }[],
  fields: Body = {},
): Promise<{ readonly id: string; readonly number: string }> {
  const { id } = (await call('post', '/documents', of.office, 201, {
    customerId: of.customer,
    kind: 'final_invoice',
    ...september,
    ...fields,
  })) as { id: string }

  for (const { cents, ...line } of lines) {
    await call('post', `/documents/${id}/lines`, of.office, 201, {
      designation: 'Arbeiten am Zählerschrank',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: cents,
      ...line,
    })
  }

  return (await call('post', `/documents/${id}/issue`, of.office, 201)) as {
    id: string
    number: string
  }
}

const paid = (of: Business, documentId: string, amountCents: number, receivedOn: string) =>
  call('post', '/payments', of.office, 201, {
    customerId: of.customer,
    receivedOn,
    amountCents,
    shares: [{ documentId, amountCents }],
  })

/** The figures as the screen shows them, which somebody carries over. */
const readOff = async (of: Business, period: string) =>
  (await call('get', `/vat-returns/${period}`, of.owner, 200))['figures'] as Body

/** The fields of a return with something in them, by their number. */
async function fields(of: Business, period: string): Promise<Record<string, number>> {
  const { figures } = (await call('get', `/vat-returns/${period}`, of.owner, 200)) as {
    figures: {
      lines: {
        baseField: string | null
        baseEuros: number | null
        taxField: string | null
        taxCents: number | null
      }[]
      payableCents: number
    }
  }

  return Object.fromEntries([
    ...figures.lines.flatMap((line) => [
      ...(line.baseField === null ? [] : [[line.baseField, line.baseEuros]]),
      ...(line.taxField === null ? [] : [[line.taxField, line.taxCents]]),
    ]),
    ['83', figures.payableCents],
  ]) as Record<string, number>
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the fields of a VAT return', () => {
  it('take every tax group of the documents, each its own', async () => {
    const of = await business('Elektro Nord GmbH')

    // 1.000 € at 19 %, 500 € at 7 %, 9.000 € at 0 % for photovoltaics.
    const { id } = await invoice(of, [
      { cents: 100_000 },
      { cents: 50_000, vatRate: 'reduced' },
      { cents: 900_000, vatRate: 'zero' },
    ])
    expect(await fields(of, '2026-09')).toEqual({
      81: 1_000,
      86: 500,
      87: 9_000,
      83: 19_000 + 3_500,
    })

    // Work for another builder under section 13b: no tax, and a field of its own.
    await invoice(of, [{ cents: 200_000 }], {
      customerId: of.builder,
      taxTreatment: 'reverse_charge',
    })
    expect(await fields(of, '2026-09')).toMatchObject({ 60: 2_000, 83: 22_500 })

    // Paid in October, it was returned with the work: nothing of it counts twice,
    // at 0 % neither, where no tax would show it.
    await paid(of, id, 1_072_500, '2026-10-05')
    expect(await fields(of, '2026-10')).toEqual({ 83: 0 })

    // A month nothing happened in asks for nothing.
    expect(await fields(of, '2026-08')).toEqual({ 83: 0 })
  })

  it('take what suppliers bill: the input tax, and what the business owes itself', async () => {
    const of = await business('Elektro Einkauf GmbH')
    const supplier = String(
      (
        await admin.query<{ id: string }>(
          "insert into suppliers (tenant_id, name) values ($1, 'Großhandel') returning id",
          [of.id],
        )
      ).rows[0]?.id,
    )
    const bill = async (number: string, body: Body) => {
      const { id } = await call('post', '/incoming-invoices', of.office, 201, {
        supplierId: supplier,
        number,
        creditNote: false,
        issuedOn: '2026-08-28',
        suppliedOn: '2026-08-25',
        receivedOn: '2026-09-02',
        dueOn: null,
        discounts: [{ until: '2026-09-11', hundredths: 200 }],
        particulars: [...invoiceParticulars],
        ...body,
      })

      await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })

      return String(id)
    }
    const goods = await bill('M-1', {
      positions: [
        { account: '3400', tax: 'standard', netCents: 100_000, taxCents: 19_000, jobId: null },
      ],
    })

    await bill('S-1', {
      discounts: [],
      positions: [
        { account: '3120', tax: 'reverse_charge', netCents: 50_050, taxCents: 0, jobId: null },
      ],
    })

    // The tax under section 13b arises with the invoice, the rest with its arrival.
    expect(await fields(of, '2026-08')).toEqual({ 84: 500, 85: 9_510, 67: 9_510, 83: 0 })
    expect(await fields(of, '2026-09')).toEqual({ 66: 19_000, 83: -19_000 })

    // From outside the EU (#1473): what the customs office asks for, duty and tax.
    await bill('Z-1', {
      discounts: [],
      particulars: [],
      issuedOn: '2026-07-10',
      suppliedOn: null,
      receivedOn: '2026-07-10',
      positions: [
        { account: '3100', tax: 'none', netCents: 4_000, taxCents: 0, jobId: null },
        { account: '3100', tax: 'import', netCents: 0, taxCents: 20_000, jobId: null },
      ],
    })
    expect(await fields(of, '2026-07')).toEqual({ 62: 20_000, 83: -20_000 })
    await bill('Z-2', {
      creditNote: true,
      discounts: [],
      particulars: [],
      issuedOn: '2026-07-20',
      suppliedOn: null,
      receivedOn: '2026-07-20',
      positions: [{ account: '3100', tax: 'import', netCents: 0, taxCents: 20_000, jobId: null }],
    })
    expect(await fields(of, '2026-07')).toEqual({ 83: 0 })

    // From the EU (#1325): goods with the invoice, a service with the month it was for.
    await bill('EU-1', {
      discounts: [],
      positions: [
        { account: '3425', tax: 'eu_standard', netCents: 20_000, taxCents: 0, jobId: null },
        { account: '3420', tax: 'eu_reduced', netCents: 10_000, taxCents: 0, jobId: null },
        // Modules for a system the business runs itself (#1347): no tax, the base in field 90.
        { account: '3100', tax: 'eu_zero', netCents: 30_000, taxCents: 0, jobId: null },
      ],
    })
    await bill('EU-2', {
      discounts: [],
      suppliedOn: '2026-07-31',
      positions: [
        { account: '3123', tax: 'eu_service', netCents: 5_900, taxCents: 0, jobId: null },
      ],
    })
    expect(await fields(of, '2026-07')).toEqual({ 46: 59, 47: 1_121, 67: 1_121, 83: 0 })
    // A credit note lessens the tax in the month it comes, not in the one of the service.
    await bill('EU-3', {
      creditNote: true,
      discounts: [],
      issuedOn: '2026-09-05',
      receivedOn: '2026-09-05',
      dueOn: null,
      suppliedOn: '2026-07-31',
      positions: [
        { account: '3123', tax: 'eu_service', netCents: 1_000, taxCents: 0, jobId: null },
      ],
    })
    expect(await fields(of, '2026-07')).toEqual({ 46: 59, 47: 1_121, 67: 1_121, 83: 0 })
    expect(await fields(of, '2026-09')).toEqual({
      46: -10,
      47: -190,
      66: 19_000,
      67: -190,
      83: -19_000,
    })
    expect(await fields(of, '2026-08')).toEqual({
      84: 500,
      85: 9_510,
      89: 200,
      93: 100,
      90: 300,
      61: 4_500,
      67: 9_510,
      83: 0,
    })

    // A discount taken lessens the input tax.
    await call('post', `/incoming-invoices/${goods}/payments`, of.owner, 201, {
      version: 2,
      paidOn: '2026-09-10',
      amountCents: 116_620,
      discountCents: 2_380,
    })
    expect(await fields(of, '2026-09')).toEqual({
      46: -10,
      47: -190,
      66: 18_620,
      67: -190,
      83: -18_620,
    })
  })

  it('take each tax the business owes itself in its own month, and goods without one as well (#1349)', async () => {
    const of = await business('Elektro Grenznah GmbH')
    const bill = await billsOf(of)
    const close = (month: number) =>
      admin.query('insert into journal_periods (tenant_id, year, month) values ($1, 2026, $2)', [
        of.id,
        month,
      ])

    // A service of March, goods and building work billed in April, all of it there in May.
    await bill('EU-1', {
      suppliedOn: '2026-03-20',
      issuedOn: '2026-04-10',
      receivedOn: '2026-05-04',
      positions: [
        bought('3123', 'eu_service', 10_000),
        bought('3425', 'eu_standard', 20_000),
        bought('3120', 'reverse_charge', 30_000),
        bought('3100', 'eu_zero', 40_000),
      ],
    })
    expect(await fields(of, '2026-03')).toEqual({ 46: 100, 47: 1_900, 67: 1_900, 83: 0 })
    expect(await fields(of, '2026-04')).toEqual({
      84: 300,
      85: 5_700,
      89: 200,
      90: 400,
      61: 3_800,
      67: 5_700,
      83: 0,
    })
    expect(await fields(of, '2026-05')).toEqual({ 83: 0 })

    // The day of both taxes is the same one here: each has a booking, and each its fields.
    await bill('EU-2', {
      suppliedOn: '2026-06-10',
      issuedOn: '2026-06-10',
      receivedOn: '2026-07-01',
      positions: [bought('3123', 'eu_service', 10_000), bought('3120', 'reverse_charge', 30_000)],
    })
    expect(await fields(of, '2026-06')).toEqual({
      46: 100,
      47: 1_900,
      84: 300,
      85: 5_700,
      67: 7_600,
      83: 0,
    })
    expect(await fields(of, '2026-07')).toEqual({ 83: 0 })

    // Only goods without a tax: no booking says their month, neither where the invoice is cancelled.
    const modules = {
      suppliedOn: '2026-01-10',
      issuedOn: '2026-01-15',
      receivedOn: '2026-02-03',
      discounts: [{ until: '2026-02-20', hundredths: 200 }],
      positions: [bought('3100', 'eu_zero', 50_000)],
    }
    const first = await bill('PV-1', modules)

    expect(await fields(of, '2026-01')).toEqual({ 90: 500, 83: 0 })
    expect(await fields(of, '2026-02')).toEqual({ 83: 0 })
    await call('post', `/incoming-invoices/${first}/cancellation`, of.owner, 200, {
      version: 2,
      reason: 'Doppelt',
    })
    expect(await fields(of, '2026-01')).toEqual({ 83: 0 })
    expect(await fields(of, '2026-02')).toEqual({ 83: 0 })

    const second = await bill('PV-2', modules)

    await close(1)
    // January keeps what stood in it when it was closed, and so does the cancellation in February.
    await call('post', `/incoming-invoices/${second}/cancellation`, of.owner, 200, {
      version: 2,
      reason: 'Doppelt',
    })
    expect(await fields(of, '2026-01')).toEqual({ 90: 500, 83: 0 })
    expect(await fields(of, '2026-02')).toEqual({ 90: -500, 83: 0 })

    // Approved now, it stands in the first month that is open, and the discount where it was taken.
    const third = await bill('PV-3', modules)

    expect(await fields(of, '2026-01')).toEqual({ 90: 500, 83: 0 })
    expect(await fields(of, '2026-02')).toEqual({ 83: 0 })
    await call('post', `/incoming-invoices/${third}/payments`, of.owner, 201, {
      version: 2,
      paidOn: '2026-02-18',
      amountCents: 49_000,
      discountCents: 1_000,
    })
    expect(await fields(of, '2026-02')).toEqual({ 90: -10, 83: 0 })

    // A credit note lessens the base in the month it is there.
    await bill('PV-4', {
      ...modules,
      creditNote: true,
      discounts: [],
      issuedOn: '2026-08-31',
      receivedOn: '2026-09-02',
      positions: [bought('3100', 'eu_zero', 5_000)],
    })
    expect(await fields(of, '2026-08')).toEqual({ 83: 0 })
    expect(await fields(of, '2026-09')).toEqual({ 90: -50, 83: 0 })
  })

  it('take goods without a tax where they would stand with one, however late they are billed (#1349)', async () => {
    // Supplied, billed and there: the month after the supply is the last one the tax can wait for.
    for (const [suppliedOn, issuedOn, receivedOn, month] of [
      ['2026-01-10', '2026-03-05', '2026-03-06', 2],
      ['2026-04-20', '2026-04-22', '2026-06-01', 4],
      [null, '2026-07-05', '2026-08-01', 7],
    ] as const) {
      const placed = async (account: string, tax: string, baseField: number) => {
        const of = await business(`Solar ${tax} ${issuedOn}`)
        const bill = await billsOf(of)

        await bill('S-1', {
          suppliedOn,
          issuedOn,
          receivedOn,
          positions: [bought(account, tax, 50_000)],
        })

        const { periods } = (await call('get', '/vat-returns?year=2026', of.owner, 200)) as {
          periods: { state: string }[]
        }
        const bases: (number | undefined)[] = []

        for (let month = 1; month <= 8; month += 1) {
          bases.push((await fields(of, `2026-0${String(month)}`))[baseField])
        }

        return { bases, states: periods.map(({ state }) => state) }
      }
      const zero = await placed('3100', 'eu_zero', 90)
      const standard = await placed('3425', 'eu_standard', 89)

      expect(zero).toEqual(standard)
      expect(zero.bases.flatMap((base, at) => (base === 500 ? [at + 1] : []))).toEqual([month])
    }
  })

  it('read the tax of a service where it was booked before it had a column of its own (#1349)', async () => {
    const of = await business('Elektro Altbestand GmbH')
    const bill = await billsOf(of)
    const before = async (id: string) => {
      const client = await admin.connect()

      await client.query('begin; set local session_replication_role = replica')
      await client.query(
        `update incoming_invoices set own_tax_entry_id = service_tax_entry_id, service_tax_entry_id = null
          where id = $1`,
        [id],
      )
      await client.query('commit')
      client.release()
    }
    const service = {
      suppliedOn: '2026-03-20',
      issuedOn: '2026-04-10',
      receivedOn: '2026-05-04',
      positions: [bought('3123', 'eu_service', 10_000)],
    }

    await before(await bill('EU-1', service))
    expect(await fields(of, '2026-03')).toEqual({ 46: 100, 47: 1_900, 67: 1_900, 83: 0 })
    expect(await fields(of, '2026-05')).toEqual({ 83: 0 })

    // Beside one of now, whose goods have a booking of their own.
    await bill('EU-2', {
      ...service,
      positions: [...service.positions, bought('3425', 'eu_standard', 20_000)],
    })
    expect(await fields(of, '2026-03')).toEqual({ 46: 200, 47: 3_800, 67: 3_800, 83: 0 })
    expect(await fields(of, '2026-04')).toEqual({ 89: 200, 61: 3_800, 83: 0 })
  })

  it('keep a service too small for a tax with its invoice, beside goods booked apart (#1349)', async () => {
    const of = await business('Elektro Cent GmbH')
    const bill = await billsOf(of)

    // A cent short of the euro the form asks for, all of it in March.
    await bill('EU-1', {
      suppliedOn: '2026-03-20',
      issuedOn: '2026-03-20',
      receivedOn: '2026-03-20',
      positions: [bought('3123', 'eu_service', 9_999)],
    })
    expect(await fields(of, '2026-03')).toEqual({ 46: 99, 47: 1_900, 67: 1_900, 83: 0 })
    await bill('EU-2', {
      suppliedOn: '2026-01-15',
      issuedOn: '2026-02-10',
      receivedOn: '2026-03-02',
      positions: [bought('3123', 'eu_service', 1), bought('3425', 'eu_standard', 20_000)],
    })
    expect(await fields(of, '2026-02')).toEqual({ 89: 200, 61: 3_800, 83: 0 })
    expect(await fields(of, '2026-03')).toEqual({ 46: 100, 47: 1_900, 67: 1_900, 83: 0 })
  })

  it('leave goods without a tax in the month whose closing waited for them (#1349)', async () => {
    const of = await business('Elektro Abschluss GmbH')
    const bill = await billsOf(of)
    const closing = await admin.connect()

    try {
      // Begun before the approval, and closed after it.
      await closing.query('begin')
      await closing.query('select now()')
      await bill('PV-1', {
        suppliedOn: '2026-01-10',
        issuedOn: '2026-01-15',
        receivedOn: '2026-03-02',
        positions: [bought('3100', 'eu_zero', 50_000)],
      })
      await closing.query(
        'insert into journal_periods (tenant_id, year, month) values ($1, 2026, 1)',
        [of.id],
      )
      await closing.query('commit')
    } finally {
      await closing.query('rollback')
      closing.release()
    }

    expect(await fields(of, '2026-01')).toEqual({ 90: 500, 83: 0 })
    expect(await fields(of, '2026-02')).toEqual({ 83: 0 })
  })

  it('refuse goods without a tax where their month is closed just then, for no booking does (#1349)', async () => {
    const of = await business('Elektro Gleichzeitig GmbH')
    const bill = await billsOf(of)
    const goods = {
      suppliedOn: '2026-01-10',
      issuedOn: '2026-01-15',
      receivedOn: '2026-03-02',
      positions: [bought('3100', 'eu_zero', 50_000)],
    }
    /** Closes a month while somebody approves or cancels, begun before and not written yet. */
    const meanwhile = async (
      month: number,
      id: string,
      act: string,
      status: number,
      body: Body,
    ) => {
      const holding = await admin.connect()

      await holding.query('begin')
      await holding.query('select 1 from incoming_invoices where id = $1 for update', [id])

      const answer = call('post', `/incoming-invoices/${id}/${act}`, of.owner, status, body)

      await untilWaiting(admin, answer)
      await admin.query(
        'insert into journal_periods (tenant_id, year, month) values ($1, 2026, $2)',
        [of.id, month],
      )
      await holding.query('commit')
      holding.release()

      return said(await answer)
    }
    const id = await bill('PV-1', goods, { approved: false })

    expect(await meanwhile(1, id, 'approval', 409, { version: 1 })).toBe(
      'Gerade wurde ein Monat festgeschrieben, in den diese Rechnung gehört. Bitte noch einmal versuchen.',
    )
    expect(await fields(of, '2026-01')).toEqual({ 83: 0 })
    await call('post', `/incoming-invoices/${id}/approval`, of.owner, 200, { version: 1 })
    expect(await fields(of, '2026-02')).toEqual({ 90: 500, 83: 0 })

    const cancelled = { version: 2, reason: 'Doppelt' }

    expect(await meanwhile(2, id, 'cancellation', 409, cancelled)).toMatch(/^Gerade wurde/)
    expect(await fields(of, '2026-02')).toEqual({ 90: 500, 83: 0 })
    await call('post', `/incoming-invoices/${id}/cancellation`, of.owner, 200, cancelled)
    expect(await fields(of, '2026-02')).toEqual({ 90: 500, 83: 0 })
    expect(await fields(of, '2026-03')).toEqual({ 90: -500, 83: 0 })
  })

  it('go by what came in, where the tax office permitted that', async () => {
    const of = await business('Elektro Ist GmbH', { cash: true })
    const { id } = await invoice(of, [{ cents: 100_000 }, { cents: 900_000, vatRate: 'zero' }])

    expect(await fields(of, '2026-09')).toEqual({ 83: 0 })
    // 1.019.000 cents asked for; a tenth of it comes in October, the rest in November.
    await paid(of, id, 101_900, '2026-10-05')
    await paid(of, id, 917_100, '2026-11-05')
    expect(await fields(of, '2026-10')).toEqual({ 81: 100, 87: 900, 83: 1_900 })
    expect(await fields(of, '2026-11')).toEqual({ 81: 900, 87: 8_100, 83: 17_100 })
  })

  it('take a payment in advance in the month it came, also at 0 %, and the rest with the work', async () => {
    const of = await business('Solar Nord GmbH')
    const progress = await invoice(of, [{ cents: 100_000 }, { cents: 400_000, vatRate: 'zero' }], {
      kind: 'progress_invoice',
    })

    expect(await fields(of, '2026-09')).toEqual({ 83: 0 })
    await paid(of, progress.id, 519_000, '2026-10-05')
    expect(await fields(of, '2026-10')).toEqual({ 81: 1_000, 87: 4_000, 83: 19_000 })

    const final = (await call('post', `/documents/${progress.id}/successors`, of.office, 201, {
      kind: 'final_invoice',
      documentDate: '2026-11-20',
    })) as { id: string }

    await call('patch', `/documents/${final.id}`, of.office, 200, {
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-11-18',
    })

    await call('post', `/documents/${final.id}/lines`, of.office, 201, {
      designation: 'Speicher anschließen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 60_000,
      vatRate: 'zero',
    })
    await call('post', `/documents/${final.id}/issue`, of.office, 201, {
      received: { [progress.number]: 519_000 },
    })
    expect(await fields(of, '2026-11')).toEqual({ 87: 600, 83: 0 })
  })
})

describe('what goes back at 0 %', () => {
  /** Takes cents off an invoice, on a day. */
  async function corrected(
    of: Business,
    documentId: string,
    cents: number,
    on: string,
    vatRate = 'zero',
  ) {
    const { id } = (await call('post', `/documents/${documentId}/corrections`, of.office, 201)) as {
      id: string
    }

    await call('patch', `/documents/${id}`, of.office, 200, { documentDate: on })
    await call('post', `/documents/${id}/lines`, of.office, 201, {
      designation: 'Nachlass',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: -cents,
      vatRate,
    })
    await call('post', `/documents/${id}/issue`, of.office, 201)
  }

  it('gives each refund the releases it used up, also where its time is from before', async () => {
    const of = await business('Solar Reihenfolge GmbH', { cash: true })
    const standard = await invoice(of, [{ cents: 10_000 }])
    const zero = await invoice(of, [{ cents: 10_000, vatRate: 'zero' }])
    const { payment } = (await call('post', '/payments', of.office, 201, {
      customerId: of.customer,
      receivedOn: '2026-10-05',
      amountCents: 21_900,
      shares: [
        { documentId: standard.id, amountCents: 11_900 },
        { documentId: zero.id, amountCents: 10_000 },
      ],
    })) as unknown as { payment: { id: string } }

    await corrected(of, standard.id, 1_000, '2026-10-20', 'standard')
    await corrected(of, zero.id, 1_000, '2026-10-21')
    // Used up in this order: the release at 19 % first, then the one at 0 %.
    await call('post', `/payments/${payment.id}/refunds`, of.office, 201, {
      amountCents: 1_190,
      on: '2026-11-03',
    })
    await call('post', `/payments/${payment.id}/refunds`, of.office, 201, {
      amountCents: 1_000,
      on: '2026-12-03',
    })

    const months = async () => [await fields(of, '2026-11'), await fields(of, '2026-12')]
    const asWritten = await months()

    expect(asWritten).toEqual([
      { 81: -10, 83: -190 },
      { 87: -10, 83: 0 },
    ])

    // Stamped as a row from before the time of writing: begun first, written last.
    const stamping = await admin.connect()

    try {
      await stamping.query('begin')
      await stamping.query('set local session_replication_role = replica')
      await stamping.query(
        "update payment_allocations set created_at = created_at - interval '1 hour' where payment_id = $1 and kind = 'refund' and allocated_on = '2026-12-03'",
        [payment.id],
      )
      await stamping.query('commit')
    } finally {
      await stamping.query('rollback')
      stamping.release()
    }

    expect(await months()).toEqual(asWritten)
  })

  it('comes off with a claim it covers as with the money', async () => {
    const of = await business('Solar Forderung GmbH', { cash: true })
    const { id } = await invoice(of, [{ cents: 900_000, vatRate: 'zero' }])
    const { payment } = (await paid(of, id, 900_000, '2026-10-05')) as unknown as {
      payment: { id: string }
    }
    const claimed = newId<'payment'>()

    await corrected(of, id, 100_000, '2026-10-20')
    // A refund that stayed when the cash book reversed its payment (#1318).
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
         values ('${claimed}', '${of.id}', '${of.customer}', 100000, '2026-10-06', 'outside', '2026-10-06', now(), true);
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${of.id}', '${claimed}', 'refund', 100000, '2026-10-06');
       commit;`,
    )
    expect(await fields(of, '2026-10')).toEqual({ 87: 9_000, 83: 0 })
    await call('post', `/payments/${payment.id}/claim-set-offs`, of.office, 201, {
      claimPaymentId: claimed,
      amountCents: 100_000,
      on: '2026-11-03',
    })
    expect(await fields(of, '2026-11')).toEqual({ 87: -1_000, 83: 0 })
  })

  it('goes by the order the payment was held in, not by the one the requests began in', async () => {
    const of = await business('Solar Reihenfolge GmbH')
    const { id } = await invoice(of, [{ cents: 900_000, vatRate: 'zero' }])
    const { payment } = (await paid(of, id, 900_000, '2026-10-05')) as unknown as {
      payment: { id: string }
    }

    await corrected(of, id, 100_000, '2026-10-20')
    await database.forTenant({ tenantId: of.id, userId: 'test' }, async (tx) => {
      // This one began first and writes last.
      await asSomebodyElse(() =>
        call('post', `/payments/${payment.id}/refunds`, of.office, 201, {
          amountCents: 10_000,
          on: '2026-11-03',
        }),
      )
      await refundCredit(
        tx,
        of.id,
        payment.id,
        { amountCents: 20_000, on: '2026-11-04' },
        '2026-11-04' as IsoDate,
      )
    })

    const { rows } = await admin.query<{ amount_cents: number }>(
      "select amount_cents from payment_allocations where payment_id = $1 and kind = 'refund' order by created_at",
      [payment.id],
    )

    expect(rows.map((row) => row.amount_cents)).toEqual([10_000, 20_000])
  })

  it('counts each part with its own invoice, where one payment paid two', async () => {
    const of = await business('Solar Zwei GmbH')
    const final = await invoice(of, [{ cents: 100_000, vatRate: 'zero' }])
    const progress = await invoice(of, [{ cents: 100_000, vatRate: 'zero' }], {
      kind: 'progress_invoice',
    })
    const { payment } = (await call('post', '/payments', of.office, 201, {
      customerId: of.customer,
      receivedOn: '2026-10-05',
      amountCents: 200_000,
      shares: [
        { documentId: final.id, amountCents: 100_000 },
        { documentId: progress.id, amountCents: 100_000 },
      ],
    })) as unknown as { payment: { id: string } }

    expect(await fields(of, '2026-09')).toEqual({ 87: 1_000, 83: 0 })
    expect(await fields(of, '2026-10')).toEqual({ 87: 1_000, 83: 0 })
    await corrected(of, final.id, 10_000, '2026-11-02')
    await corrected(of, progress.id, 10_000, '2026-11-02')

    for (const on of ['2026-11-03', '2026-12-03']) {
      await call('post', `/payments/${payment.id}/refunds`, of.office, 201, {
        amountCents: 10_000,
        on,
      })
    }

    // The id of a refund comes from its request, so the later one may have the smaller.
    await admin.query(
      `begin; set local session_replication_role = replica;
       create temp table later on commit drop as
         select id from payment_allocations where payment_id = '${payment.id}' and allocated_on = '2026-12-03';
       update journal_entries set allocation_id = '00000000-0000-7000-8000-000000000001' where allocation_id in (select id from later);
       update payment_allocations set id = '00000000-0000-7000-8000-000000000001' where id in (select id from later);
       commit;`,
    )

    // Off the work it went with the correction; off the payment in advance it goes with the money.
    const back = (from: string, until: string) =>
      database.forTenant({ tenantId: of.id, userId: 'test' }, (tx) =>
        untaxedPaymentsOf(tx, 'skr03', from as IsoDate, until as IsoDate),
      )

    expect(await back('2026-11-01', '2026-11-30')).toEqual([{}])
    expect(await back('2026-12-01', '2026-12-31')).toEqual([{ zero: -10_000 }])
  })
})

describe('the periods of a business', () => {
  it('are months or quarters as it is set, each with its last day', async () => {
    const monthly = await business('Elektro Monat GmbH')
    const quarterly = await business('Elektro Quartal GmbH', { months: 3 })
    const listed = async (of: Business) =>
      (
        (await call('get', '/vat-returns?year=2026', of.owner, 200))['periods'] as {
          key: string
          label: string
          dueOn: string
        }[]
      ).map(({ key, label, dueOn }) => [key, label, dueOn])

    expect(await listed(monthly)).toHaveLength(12)
    expect((await listed(monthly))[0]).toEqual(['2026-01', 'Januar 2026', '2026-02-10'])
    expect(await listed(quarterly)).toEqual([
      ['2026-Q1', 'I. Kalendervierteljahr 2026', '2026-04-10'],
      ['2026-Q2', 'II. Kalendervierteljahr 2026', '2026-07-10'],
      ['2026-Q3', 'III. Kalendervierteljahr 2026', '2026-10-12'],
      ['2026-Q4', 'IV. Kalendervierteljahr 2026', '2027-01-11'],
    ])
    // A month longer with the extension.
    await set(quarterly, 'vat_return.extension', 1)
    expect((await listed(quarterly))[0]?.[2]).toBe('2026-05-11')
    // Released by the tax office, there are none from then on.
    await set(quarterly, 'vat_return.months', 0, '2026-07-01')
    expect((await listed(quarterly)).map(([key]) => key)).toEqual(['2026-Q1', '2026-Q2'])
  })

  it('are to be made from the month of the first booking on, and none before it', async () => {
    const of = await business('Elektro Umstieg GmbH')
    const states = async () =>
      (
        (await call('get', '/vat-returns?year=2026', of.owner, 200)) as {
          periods: { key: string; state: string }[]
        }
      ).periods
        .filter(({ key }) => key < '2026-11')
        .map(({ state }) => state)
    const since = async (period: string) =>
      ((await call('get', `/vat-returns/${period}`, of.owner, 200)) as { bookedSince: unknown })
        .bookedSince

    expect(new Set(await states())).toEqual(new Set(['before']))
    await invoice(of, [{ cents: 100_000 }], {
      documentDate: '2026-08-14',
      serviceFrom: '2026-08-14',
      serviceUntil: '2026-08-14',
    })
    expect(await states()).toEqual([
      ...Array.from({ length: 7 }, () => 'before'),
      'open',
      'open',
      'open',
    ])
    expect(await since('2026-07')).toBe('2026-08-14')
    expect(await since('2026-08')).toBe('2026-08-14')
    expect(await since('2026-09')).toBeNull()
  })

  it('set the special prepayment off in the last month of the extension, and only there', async () => {
    const of = await business('Elektro Frist GmbH')

    await set(of, 'vat_return.extension', 1)
    await set(of, 'vat_return.special_prepayment_cents', 120_000)
    expect(await fields(of, '2026-11')).toEqual({ 83: 0 })
    expect(await fields(of, '2026-12')).toEqual({ 39: 120_000, 83: -120_000 })

    // One entered for the year before was set off with that year.
    const next = await business('Elektro Vorjahr GmbH')

    await set(next, 'vat_return.extension', 1, '2025-01-01')
    await set(next, 'vat_return.special_prepayment_cents', 90_000, '2025-01-01')
    expect(await fields(next, '2026-12')).toEqual({ 83: 0 })

    // Given up in the summer, it goes back with the last month it held for.
    await set(of, 'vat_return.extension', 0, '2026-07-01')
    expect(await fields(of, '2026-06')).toEqual({ 39: 120_000, 83: -120_000 })
    expect(await fields(of, '2026-12')).toEqual({ 83: 0 })

    // Handed in so, the list says which return set it off, and the one before did not.
    for (const [period, filedOn] of [
      ['2026-05', '2026-07-10'],
      ['2026-06', '2026-08-10'],
    ] as const) {
      await call('post', `/vat-returns/${period}/filing`, of.owner, 201, {
        filedOn,
        figures: await readOff(of, period),
      })
    }

    const { periods, prepays } = (await call('get', '/vat-returns?year=2026', of.owner, 200)) as {
      periods: { key: string; setOff: boolean }[]
      prepays: boolean
    }

    // Months returned with the extension: the page of the settings asks for an amount.
    expect(prepays).toBe(true)
    // Handed in so, the amount of the year stays as it was set off; the next year's goes.
    expect(
      said(
        await call('post', '/settings/parameters', of.owner, 400, {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-09-01',
          value: 130_000,
        }),
      ),
    ).toContain('schon angerechnet')
    await set(of, 'vat_return.special_prepayment_cents', 140_000, '2027-01-01')

    expect(periods.filter(({ key }) => ['2026-05', '2026-06'].includes(key))).toMatchObject([
      { key: '2026-05', setOff: false, setsOff: false },
      { key: '2026-06', setOff: true, setsOff: true },
    ])
  })

  it('say which of them misses the special prepayment it would set off', async () => {
    const missing = async (of: Business, period: string) =>
      (
        (await call('get', `/vat-returns/${period}`, of.owner, 200)) as {
          prepaymentMissing: boolean
        }
      ).prepaymentMissing
    const monthly = await business('Elektro Ohne Vorauszahlung GmbH')
    const quarterly = await business('Elektro Quartal Verlängert GmbH', { months: 3 })

    expect(await missing(monthly, '2026-12')).toBe(false)
    await set(monthly, 'vat_return.extension', 1)
    expect(await missing(monthly, '2026-11')).toBe(false)
    expect(await missing(monthly, '2026-12')).toBe(true)
    // Nothing paid is an answer as well.
    await set(monthly, 'vat_return.special_prepayment_cents', 0)
    expect(await missing(monthly, '2026-12')).toBe(false)
    // Who returns quarters pays none.
    await set(quarterly, 'vat_return.extension', 1)
    expect(await missing(quarterly, '2026-Q4')).toBe(false)
  })

  it('take no return that would set off a special prepayment nobody entered', async () => {
    const of = await business('Elektro Vorauszahlung Fehlt GmbH')
    const filing = async (status: number) =>
      call('post', '/vat-returns/2026-06/filing', of.owner, status, {
        filedOn: '2026-08-10',
        figures: await readOff(of, '2026-06'),
      })

    // Given up in the summer, June sets it off.
    await set(of, 'vat_return.extension', 1)
    await set(of, 'vat_return.extension', 0, '2026-07-01')
    expect(said(await filing(422))).toContain('eingetragen ist noch keine')
    // Nothing paid is an answer as well.
    await set(of, 'vat_return.special_prepayment_cents', 0)
    await filing(201)

    // Where the one of the next year is entered already, this one can no longer be: the return goes without it.
    const late = await business('Elektro Vorauszahlung Später GmbH')

    await set(late, 'vat_return.extension', 1)
    await set(late, 'vat_return.extension', 0, '2026-07-01')
    await set(late, 'vat_return.special_prepayment_cents', 120_000, '2027-01-01')
    expect(await call('get', '/vat-returns/2026-06', late.owner, 200)).toMatchObject({
      prepaymentMissing: true,
      prepaymentClosed: true,
    })
    await call('post', '/vat-returns/2026-06/filing', late.owner, 201, {
      filedOn: '2026-08-10',
      figures: await readOff(late, '2026-06'),
    })
    // Handed in so, it still says where the prepayment belongs.
    expect(await call('get', '/vat-returns/2026-06', late.owner, 200)).toMatchObject({
      state: 'filed',
      prepaymentMissing: false,
      prepaymentClosed: true,
    })
  })

  it('say where a return handed in now leaves out the special prepayment it sets off', async () => {
    const of = await business('Elektro Rückwirkend GmbH')

    await set(of, 'vat_return.extension', 1)
    await call('post', '/vat-returns/2026-06/filing', of.owner, 201, {
      filedOn: '2026-07-10',
      figures: await readOff(of, '2026-06'),
    })
    expect(await call('get', '/vat-returns/2026-06', of.owner, 200)).toMatchObject({
      prepaymentLeftOut: null,
    })
    // Given up from July after all: June is the one that sets it off, and none is entered yet.
    await set(of, 'vat_return.extension', 0, '2026-07-01')
    expect(await call('get', '/vat-returns/2026-06', of.owner, 200)).toMatchObject({
      state: 'filed',
      prepaymentLeftOut: { cents: null },
    })
    await set(of, 'vat_return.special_prepayment_cents', 90_000)
    expect(await call('get', '/vat-returns/2026-06', of.owner, 200)).toMatchObject({
      prepaymentLeftOut: { cents: 90_000 },
    })
  })

  it('set a special prepayment off that is entered, also where only quarters are returned', async () => {
    const of = await business('Elektro Quartal Gezahlt GmbH', { months: 3 })

    await set(of, 'vat_return.extension', 1)
    await set(of, 'vat_return.extension', 0, '2026-07-01')
    // Not asked for, but entered: the last quarter with the extension sets it off.
    expect(await fields(of, '2026-Q2')).toEqual({ 83: 0 })
    await set(of, 'vat_return.special_prepayment_cents', 90_000)
    expect(await fields(of, '2026-Q2')).toEqual({ 39: 90_000, 83: -90_000 })

    const listed = (await call('get', '/vat-returns?year=2026', of.owner, 200)) as {
      prepays: boolean
      periods: { key: string; setsOff: boolean }[]
    }

    expect(listed.periods.filter(({ setsOff }) => setsOff).map(({ key }) => key)).toEqual([
      '2026-Q2',
    ])
    expect(listed.prepays).toBe(false)
  })

  it('ask no special prepayment of whom returns every quarter, also in months kept one by one', async () => {
    const of = await business('Elektro Quartal Befreit GmbH', { months: 3 })

    await set(of, 'vat_return.extension', 1)
    // Free of returns from December: October and November stand by themselves.
    await set(of, 'vat_return.months', 0, '2026-12-01')
    expect(await call('get', '/vat-returns/2026-11', of.owner, 200)).toMatchObject({
      due: true,
      prepaymentMissing: false,
    })
    await call('post', '/vat-returns/2026-11/filing', of.owner, 201, {
      filedOn: '2026-12-10',
      figures: await readOff(of, '2026-11'),
    })
  })

  it('say which period the business returns no return for', async () => {
    const of = await business('Elektro Quartal Monat GmbH', { months: 3 })

    expect(await call('get', '/vat-returns/2026-05', of.owner, 200)).toMatchObject({ due: false })
    expect(await call('get', '/vat-returns/2026-Q2', of.owner, 200)).toMatchObject({ due: true })
  })

  it('leave no month out where the rhythm changes within a quarter', async () => {
    const monthly = await business('Elektro Wechsel Monat GmbH', { months: 3 })
    const quarterly = await business('Elektro Wechsel Quartal GmbH')
    const keys = async (of: Business) =>
      (
        (await call('get', '/vat-returns?year=2026', of.owner, 200)) as {
          periods: { key: string }[]
        }
      ).periods.map(({ key }) => key.slice(5))

    await set(monthly, 'vat_return.months', 1, '2026-08-01')
    expect(await keys(monthly)).toEqual(['Q1', 'Q2', '07', '08', '09', '10', '11', '12'])
    // July was handed in by itself before the quarter was set.
    await call('post', '/vat-returns/2026-07/filing', quarterly.owner, 201, {
      filedOn: '2026-08-10',
      figures: await readOff(quarterly, '2026-07'),
    })
    await set(quarterly, 'vat_return.months', 3, '2026-07-02')
    expect((await keys(quarterly)).slice(6)).toEqual(['07', '08', '09', 'Q4'])
  })

  it('set the special prepayment off also where the months end within the year', async () => {
    const extended = async (name: string) => {
      const of = await business(name)

      await set(of, 'vat_return.extension', 1)
      await set(of, 'vat_return.special_prepayment_cents', 120_000)

      return of
    }
    const [quarterly, released] = [
      await extended('Elektro Vorauszahlung Quartal GmbH'),
      await extended('Elektro Vorauszahlung Befreit GmbH'),
    ]

    await set(quarterly, 'vat_return.months', 3, '2026-07-01')
    expect(await fields(quarterly, '2026-06')).toEqual({ 83: 0 })
    expect(await fields(quarterly, '2026-Q4')).toEqual({ 39: 120_000, 83: -120_000 })
    await set(released, 'vat_return.months', 0, '2026-07-01')
    expect(await fields(released, '2026-06')).toEqual({ 39: 120_000, 83: -120_000 })
    // Handed in with it, no other return sets it off once more.
    await call('post', '/vat-returns/2026-06/filing', released.owner, 201, {
      filedOn: '2026-07-10',
      figures: await readOff(released, '2026-06'),
    })
    await set(released, 'vat_return.months', 1, '2026-07-02')
    expect(await fields(released, '2026-12')).toEqual({ 83: 0 })
  })

  it('are there for the years the books can hold, and for no other', async () => {
    const of = await business('Elektro Jahre GmbH')

    // December 9999 falls due in a year no calendar day has, and the search for it never ended.
    for (const key of ['9999-12', '2100-01', '2023-12', '2026-13']) {
      await call('get', `/vat-returns/${key}`, of.owner, 404)
    }

    await call('get', '/vat-returns/2099-12', of.owner, 200)
  })

  it('say that a small business returns none, but for tax it owes itself', async () => {
    const of = await business('Elektro Klein')

    await set(of, 'small_business.claimed', 1)
    expect(await call('get', '/vat-returns/2026-09', of.owner, 200)).toMatchObject({
      smallBusiness: true,
      owesAsRecipient: false,
    })

    // Work of a subcontractor under section 13b: then it owes the tax for that month.
    const supplier = String(
      (
        await admin.query<{ id: string }>(
          "insert into suppliers (tenant_id, name) values ($1, 'Subunternehmer') returning id",
          [of.id],
        )
      ).rows[0]?.id,
    )
    const { id } = await call('post', '/incoming-invoices', of.office, 201, {
      supplierId: supplier,
      number: 'B-1',
      creditNote: false,
      issuedOn: '2026-09-08',
      suppliedOn: '2026-09-05',
      receivedOn: '2026-09-09',
      dueOn: null,
      discounts: [],
      particulars: [...invoiceParticulars],
      positions: [
        { account: '3120', tax: 'reverse_charge', netCents: 50_000, taxCents: 0, jobId: null },
      ],
    })

    await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })
    expect(await call('get', '/vat-returns/2026-09', of.owner, 200)).toMatchObject({
      smallBusiness: true,
      owesAsRecipient: true,
    })
  })

  it('have no fields for a year whose form is not on board, and none before the chart', async () => {
    const of = await business('Elektro Ohne Rahmen', { chart: false })

    expect(await call('get', '/vat-returns/2026-09', of.owner, 200)).toMatchObject({
      chart: null,
      figures: null,
    })
    // With a chart as well: the year has no form on board.
    const charted = await business('Elektro Ohne Vordruck')

    expect(await call('get', '/vat-returns/2025-09', charted.owner, 200)).toMatchObject({
      chart: 'skr03',
      form: null,
      figures: null,
    })
    await call('get', '/vat-returns/2026-13', of.owner, 404)
    await call('get', '/vat-returns?year=1999', of.owner, 400)
  })
})

describe('a VAT return handed in', () => {
  const closed = async (of: Business) =>
    (
      await admin.query<{ month: number }>(
        'select month from journal_periods where tenant_id = $1 order by month',
        [of.id],
      )
    ).rows.map((row) => row.month)

  it('closes its months and keeps its figures', async () => {
    const of = await business('Elektro Abgabe GmbH', { months: 3 })
    const file = (body: Body, status: number) =>
      call('post', '/vat-returns/2026-Q3/filing', of.owner, status, body)

    await invoice(of, [{ cents: 100_000 }])

    const figures = await readOff(of, '2026-Q3')
    const read = { filedOn: '2026-10-09', figures }

    expect(said(await file({ ...read, filedOn: '2026-09-30' }, 422))).toContain('Tag der Abgabe')
    expect(said(await file({ ...read, filedOn: '2999-01-01' }, 422))).toContain('Tag der Abgabe')
    // Something else than somebody read off, nothing is kept and nothing closed.
    for (const other of [
      { ...figures, payableCents: 18_999 },
      { ...figures, lines: [] },
      undefined,
    ]) {
      expect(said(await file({ ...read, figures: other }, 409))).toContain('neu laden')
    }
    expect(await closed(of)).toEqual([])
    // A month of a business that returns by the quarter, as a page from before would ask.
    expect(
      said(
        await call('post', '/vat-returns/2026-08/filing', of.owner, 422, {
          filedOn: '2026-10-09',
          figures: await readOff(of, '2026-08'),
        }),
      ),
    ).toContain('kein Zeitraum')
    expect(await closed(of)).toEqual([])

    expect(await file(read, 201)).toMatchObject({
      state: 'filed',
      filed: { on: '2026-10-09', by: 'test' },
      figures: { form: 'USt 1 A 2026', payableCents: 19_000 },
      monthsToClose: [],
    })
    expect(await closed(of)).toEqual([7, 8, 9])
    expect(said(await file(read, 422))).toContain('schon eine Voranmeldung')
    expect(
      ((await call('get', '/vat-returns?year=2026', of.owner, 200))['periods'] as Body[])[2],
    ).toMatchObject({ key: '2026-Q3', state: 'filed', payableCents: 19_000 })

    // Work of September billed after counts in the first month that is open.
    await invoice(of, [{ cents: 50_000 }])
    expect(await fields(of, '2026-Q3')).toEqual({ 81: 1_000, 83: 19_000 })
    expect(await fields(of, '2026-Q4')).toEqual({ 81: 500, 83: 9_500 })
  })

  it('is kept once, where two say at the same time that it was handed in', async () => {
    const of = await business('Elektro Zugleich GmbH')
    const figures = await readOff(of, '2026-05')
    const file = () =>
      request(app.getHttpServer())
        .post('/vat-returns/2026-05/filing')
        .set('x-test-identity', of.owner)
        .send({ filedOn: '2026-06-10', figures })
    const answers = await Promise.all([file(), file(), file()])

    expect(answers.map(({ status }) => status).sort()).toEqual([201, 422, 422])

    // A quarter and one of its months, both closed before: the database takes one.
    const [first, second] = [await admin.connect(), await admin.connect()]
    let late: Promise<string | undefined> = Promise.resolve(undefined)
    const written = (month: number, months: number) => ({
      text: `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
               values ($1, 2026, $2, $3, '2026-10-09', 0, '{}')`,
      values: [of.id, month, months],
    })

    try {
      await admin.query(
        'insert into journal_periods (tenant_id, year, month) values ($1, 2026, 7), ($1, 2026, 8), ($1, 2026, 9)',
        [of.id],
      )
      await first.query('begin')
      await first.query(written(7, 3))

      late = second.query(written(8, 1)).then(
        () => 'written',
        (error: unknown) => (error as { code?: string }).code,
      )

      // Let it arrive: it waits for the first, and says nothing until that is through.
      const waiting = new Promise((resolve) => setTimeout(resolve, 300, 'waiting'))

      expect(await Promise.race([late, waiting])).toBe('waiting')
      await first.query('commit')
      expect(await late).toBe('23505')
    } finally {
      // Also where an expectation failed: nothing stays open for the tests after it.
      await first.query('rollback')
      await late
      first.release()
      second.release()
    }
  })

  it('waits for a payment from before the journal that is not booked yet', async () => {
    const of = await business('Elektro Altzahlung GmbH')
    const file = async (period: string, filedOn: string, status: number) =>
      call('post', `/vat-returns/${period}/filing`, of.owner, status, {
        filedOn,
        figures: await readOff(of, period),
      })

    // As migration 0167 leaves one, where the start of the server could not book it.
    await admin.query(
      `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
         select $1, id, 100000, '2026-05-20', 'pending' from customers where tenant_id = $1 limit 1`,
      [of.id],
    )
    const pending = async (period: string) =>
      (
        (await call('get', `/vat-returns/${period}`, of.owner, 200)) as {
          paymentPending: boolean
        }
      ).paymentPending

    const seen = async (path: string) =>
      ((await call('get', path, of.owner, 200)) as { pending: boolean }).pending

    // Said before anybody reads the figures off, too, and beside the statement and the analysis.
    expect([await pending('2026-04'), await pending('2026-05')]).toEqual([false, true])
    expect([
      await seen('/income-statements/2026'),
      await seen('/monthly-analyses/2026-04'),
      await seen('/monthly-analyses/2026-05'),
    ]).toEqual([true, false, true])
    await file('2026-04', '2026-05-10', 201)
    expect(said(await file('2026-05', '2026-06-10', 422))).toContain('steht noch nicht im Journal')
    // Booked later, it would stand in the first open month, which may be the next.
    expect(said(await file('2026-06', '2026-07-10', 422))).toContain('steht noch nicht im Journal')
    await admin.query("update payments set journal = 'outside' where tenant_id = $1", [of.id])
    expect([await pending('2026-05'), await seen('/monthly-analyses/2026-05')]).toEqual([
      false,
      false,
    ])
    await file('2026-05', '2026-06-10', 201)
    expect(await seen('/income-statements/2026')).toBe(false)

    // Before the chart, the part of its invoice comes at the start as well: until then the statement says so.
    const { id } = await invoice(of, [{ cents: 10_000 }])
    const { rows } = await admin.query<{ id: string }>(
      `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
         select $1, id, 11900, '2026-05-21', 'outside' from customers where tenant_id = $1 limit 1 returning id`,
      [of.id],
    )
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 11900, '2026-05-21')`,
      [of.id, rows[0]?.id, id],
    )
    expect([await seen('/income-statements/2026'), await pending('2026-06')]).toEqual([true, false])
    // A day before the money came, nothing of it is missing yet.
    expect(
      await database.forTenant({ tenantId: of.id }, (tx) =>
        splitsPending(tx, '2026-05-20' as IsoDate),
      ),
    ).toBe(false)
  })

  it('warns in a statement only of payments of its year', async () => {
    const of = await business('Elektro Vorjahr GmbH', { cash: true })
    const seen = async () =>
      ((await call('get', '/income-statements/2026', of.owner, 200)) as { pending: boolean })
        .pending
    const received = async (on: string, journal: 'pending' | 'outside') =>
      (
        await admin.query<{ id: string }>(
          `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
             values ($1, $2, 11900, $3, $4) returning id`,
          [of.id, of.customer, on, journal],
        )
      ).rows[0]?.id

    // Money of December counts in that year, and is missing from no statement of the next.
    await received('2025-12-20', 'pending')
    expect(await seen()).toBe(false)

    const { id } = await invoice(of, [{ cents: 10_000 }])
    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 11900, '2025-12-21')`,
      [of.id, await received('2025-12-21', 'outside'), id],
    )
    expect(await seen()).toBe(false)

    // Of January it is missing.
    await received('2026-01-05', 'pending')
    expect(await seen()).toBe(true)
  })

  it.each([
    ['alone', '/settings/parameters', (prepayment: Body) => prepayment],
    [
      'with the extension',
      '/settings/parameters/together',
      (prepayment: Body) => ({
        settings: [{ key: 'vat_return.extension', from: '2026-10-01', value: 1 }, prepayment],
      }),
    ],
  ])(
    'takes no special prepayment %s beside a filing that sets one off',
    async (how, path, sent) => {
      const of = await business(`Elektro Gleichzeitig Angerechnet ${how} GmbH`)

      // Given up in the summer: June sets the 900 € off.
      await set(of, 'vat_return.extension', 1)
      await set(of, 'vat_return.extension', 0, '2026-07-01')
      await set(of, 'vat_return.special_prepayment_cents', 90_000)

      const figures = await readOff(of, '2026-06')
      const holding = await admin.connect()

      try {
        // The lock both take first, held here until both wait for it: the filing in front.
        await holding.query('begin')
        await holding.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `vat-return-settings:${of.id}`,
        ])

        const filed = request(app.getHttpServer())
          .post('/vat-returns/2026-06/filing')
          .set('x-test-identity', of.owner)
          .send({ filedOn: '2026-08-10', figures })
          .then((answer) => answer)

        await waitingFor(admin, holding, filed)

        const changed = request(app.getHttpServer())
          .post(path)
          .set('x-test-identity', of.owner)
          .send(
            sent({
              key: 'vat_return.special_prepayment_cents',
              from: '2026-08-01',
              value: 130_000,
              note: null,
            }),
          )
          .then((answer) => answer)

        await waitingFor(admin, holding, changed, 2)
        await holding.query('commit')

        expect((await filed).status).toBe(201)

        // Asked behind the filing, it sees June set the amount off.
        const answer = await changed

        expect([answer.status, said(answer.body as Body)]).toEqual([
          400,
          expect.stringContaining('schon angerechnet'),
        ])
        // Nor the extension without it.
        expect(await begun(of)).not.toContain('2026-10-01')
      } finally {
        await holding.query('rollback')
        holding.release()
      }
    },
  )

  it('takes the end of the extension with its special prepayment at once, or neither', async () => {
    const of = await business('Elektro Gemeinsam Gespeichert GmbH')
    const together = (status: number, from: string) =>
      call('post', '/settings/parameters/together', of.owner, status, {
        settings: [
          { key: 'vat_return.extension', from: '2026-07-01', value: 0 },
          { key: 'vat_return.special_prepayment_cents', from, value: 95_000 },
        ],
      })

    await set(of, 'vat_return.extension', 1)
    await set(of, 'vat_return.special_prepayment_cents', 90_000)

    // The amount is refused for its day, and the extension goes on with it.
    expect(said(await together(400, '2026-01-01'))).toContain('Ein neuer Wert kann nur später')
    expect(await begun(of)).toEqual(['2026-01-01'])
    await together(201, '2026-01-02')
    expect(await begun(of)).toEqual(['2026-01-01', '2026-07-01'])
    expect((await readOff(of, '2026-06'))['specialPrepaymentCents']).toBe(95_000)
  })

  it('waits for a change of the rhythm that is written beside it', async () => {
    const of = await business('Elektro Umstellung GmbH')
    const figures = await readOff(of, '2026-08')
    const holding = await admin.connect()

    try {
      // What a change of the settings takes first, held here until both wait for it.
      await holding.query('begin')
      await holding.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `vat-return-settings:${of.id}`,
      ])

      const changed = call('post', '/settings/parameters', of.owner, 201, {
        key: 'vat_return.months',
        from: '2026-07-01',
        value: 3,
        note: null,
      })

      await waitingFor(admin, holding, changed)

      const filed = request(app.getHttpServer())
        .post('/vat-returns/2026-08/filing')
        .set('x-test-identity', of.owner)
        .send({ filedOn: '2026-09-10', figures })
        .then((answer) => answer)

      await waitingFor(admin, holding, filed, 2)
      await holding.query('commit')
      await changed

      // The quarter is in by then, and August is no period of its own any more.
      const answer = await filed

      expect([answer.status, said(answer.body as Body)]).toEqual([
        422,
        expect.stringContaining('kein Zeitraum'),
      ])
    } finally {
      await holding.query('rollback')
      holding.release()
    }
  })

  it('is refused where an amount without a field came in since it was read off', async () => {
    const of = await business('Elektro Nachzügler GmbH')
    const before = await readOff(of, '2026-08')
    const file = (figures: unknown, status: number) =>
      call('post', '/vat-returns/2026-08/filing', of.owner, status, {
        filedOn: '2026-09-10',
        figures,
      })

    await call('post', '/cash-book', of.owner, 201, {
      key: newId<'cash-entry'>(),
      kind: 'receipt',
      on: '2026-08-20',
      amountCents: 5_000,
      text: 'Vermietung',
      tax: 'tax_free',
    })
    expect(said(await file(before, 409))).toContain('neu laden')
    expect(await closed(of)).toEqual([])

    const now = await readOff(of, '2026-08')

    expect(now).toMatchObject({ payableCents: 0, unplaced: [{ cents: 5_000 }] })
    // Handed in, it still says what it was handed in without.
    expect(await file(now, 201)).toMatchObject({ state: 'filed', figures: now })
  })

  it('leaves no payment at 0 % behind that was being written while its month was closed', async () => {
    const of = await business('Solar Gleichzeitig GmbH', { cash: true })
    const { id } = await invoice(of, [{ cents: 900_000, vatRate: 'zero' }])
    const { payment } = (await paid(of, id, 100_000, '2026-09-20')) as unknown as {
      payment: { id: string }
    }
    const late = await admin.connect()
    const again = () =>
      late.query(
        `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on, split)
           values ($1, $2, 'invoice', $3, 100, '2026-09-21', $4)`,
        [
          of.id,
          payment.id,
          id,
          {
            netCents: 100,
            taxCents: 0,
            grossCents: 100,
            byRate: [{ rate: 'zero', netCents: 100, taxCents: 0 }],
          },
        ],
      )

    try {
      // It began before the closing and gets to write after it.
      await late.query('begin')
      await late.query('select now()')
      await admin.query(
        'insert into journal_periods (tenant_id, year, month) values ($1, 2026, 9)',
        [of.id],
      )
      await expect(again()).rejects.toMatchObject({ code: 'OG018' })
      await late.query('rollback')

      // Begun after it, it counts in the month that is open.
      await late.query('begin')
      await again()
      await late.query('commit')
    } finally {
      await late.query('rollback')
      late.release()
    }

    expect(await fields(of, '2026-09')).toEqual({ 87: 1_000, 83: 0 })
    expect(await fields(of, '2026-10')).toEqual({ 87: 1, 83: 0 })
  })

  it('counts a payment at 0 % in its month that was through before the month was closed', async () => {
    const of = await business('Solar Vorher GmbH', { cash: true })
    const { id } = await invoice(of, [{ cents: 900_000, vatRate: 'zero' }])

    await database.forTenant({ tenantId: of.id }, async (tx) => {
      // The closing has begun, and the payment comes in and is through before it closes.
      await asSomebodyElse(() => paid(of, id, 100_000, '2026-09-20'))
      await closePeriod(tx, of.id, { year: 2026, month: 9 })
    })
    expect(await fields(of, '2026-09')).toEqual({ 87: 1_000, 83: 0 })
    expect(await fields(of, '2026-10')).toEqual({ 83: 0 })
  })

  it('counts a payment at 0 % written just after midnight in Germany in the month that was open', async () => {
    const of = await business('Solar Mitternacht GmbH', { cash: true })
    const { id } = await invoice(of, [{ cents: 900_000, vatRate: 'zero' }])
    const { payment } = (await call('post', '/payments', of.office, 201, {
      customerId: of.customer,
      receivedOn: '2026-09-20',
      amountCents: 100_000,
      shares: [{ documentId: id, amountCents: 100_000 }],
    })) as unknown as { payment: { id: string } }
    const { rows } = await admin.query<{ id: string }>(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on, split)
         values ($1, $2, 'invoice', $3, 100, '2026-09-30', $4) returning id`,
      [
        of.id,
        payment.id,
        id,
        {
          netCents: 100,
          taxCents: 0,
          grossCents: 100,
          byRate: [{ rate: 'zero', netCents: 100, taxCents: 0 }],
        },
      ],
    )
    const setting = await admin.connect()

    try {
      // As the database would have stamped them: September closed at ten past midnight on the
      // first of October in Germany, and the allocation written twenty minutes later.
      await setting.query('begin')
      await setting.query('set local session_replication_role = replica')
      await setting.query(
        "update journal_entries set created_at = '2026-09-20 08:00:00+00' where tenant_id = $1 and payment_id = $2",
        [of.id, payment.id],
      )
      await setting.query(
        "update payment_allocations set created_at = '2026-09-20 08:00:00+00' where tenant_id = $1 and payment_id = $2",
        [of.id, payment.id],
      )
      await setting.query(
        "insert into journal_periods (tenant_id, year, month, locked_at) values ($1, 2026, 9, '2026-09-30 22:10:00+00')",
        [of.id],
      )
      await setting.query(
        "update payment_allocations set created_at = '2026-09-30 22:30:00+00' where id = $1",
        [rows[0]?.id],
      )
      await setting.query('commit')
    } finally {
      await setting.query('rollback')
      setting.release()
    }

    expect(await fields(of, '2026-09')).toEqual({ 87: 1_000, 83: 0 })
    expect(await fields(of, '2026-10')).toEqual({ 87: 1, 83: 0 })
  })

  it('shows the quarter handed in for a month of it, which it takes no second time', async () => {
    const of = await business('Elektro Quartal Vermerkt GmbH', { months: 3 })

    await call('post', '/vat-returns/2026-Q1/filing', of.owner, 201, {
      filedOn: '2026-04-10',
      figures: await readOff(of, '2026-Q1'),
    })
    expect(await call('get', '/vat-returns/2026-02', of.owner, 200)).toMatchObject({
      key: '2026-Q1',
      state: 'filed',
    })
  })

  it.each(['a set-off', 'a refund', 'a booking by hand', 'a reversal', 'a closing', 'a filing'])(
    'goes through beside a payment that is being written: %s',
    async (what) => {
      const of = await business('Elektro Nebenher GmbH')
      const { id } = await invoice(of, [{ cents: 10_000 }])
      const { payment } = (await call('post', '/payments', of.office, 201, {
        customerId: of.customer,
        receivedOn: '2026-09-20',
        amountCents: 5_000,
        shares: [],
      })) as unknown as { payment: { id: string } }
      const byHand = () =>
        call('post', '/journal/manual', of.owner, 201, {
          chart: 'skr03',
          bookedOn: '2026-09-20',
          text: 'Bankgebühren',
          lines: [
            { account: '4970', side: 'debit', amountCents: 1_000 },
            { account: '1200', side: 'credit', amountCents: 1_000 },
          ],
        })
      const { entries } = (await byHand()) as unknown as { entries: { id: string }[] }
      const figures = await readOff(of, '2026-08')
      const works: Readonly<Record<string, () => Promise<Body>>> = {
        'a set-off': () =>
          call('post', `/payments/${payment.id}/set-offs`, of.office, 201, {
            documentId: id,
            amountCents: 5_000,
            on: '2026-09-21',
          }),
        'a refund': () =>
          call('post', `/payments/${payment.id}/refunds`, of.office, 201, {
            amountCents: 5_000,
            on: '2026-09-21',
          }),
        'a booking by hand': byHand,
        'a reversal': () =>
          call('post', `/journal/${String(entries.at(-1)?.id)}/reversal`, of.owner, 201, {
            bookedOn: '2026-09-21',
          }),
        'a closing': () =>
          call('post', '/journal/periods', of.owner, 201, { year: 2026, month: 8 }),
        'a filing': () =>
          call('post', '/vat-returns/2026-08/filing', of.owner, 201, {
            filedOn: '2026-09-10',
            figures,
          }),
      }
      const writing = await admin.connect()

      try {
        // A payment writes its row first, which takes the chain of the log, and then books.
        await writing.query('begin')
        await writing.query("select set_config('app.tenant_id', $1, true)", [of.id])
        await writing.query(
          `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
             values ($1, $2, 100, '2026-09-22', 'outside')`,
          [of.id, of.customer],
        )

        const beside = (works[what] as () => Promise<Body>)()

        await waitingFor(admin, writing, beside)
        await writing.query('select lock_journal_year($1, 2026)', [of.id])
        await writing.query('commit')
        await beside
      } finally {
        await writing.query('rollback')
        writing.release()
      }
    },
  )

  it('shows what was handed in, also where that would come out differently today', async () => {
    const of = await business('Elektro Früher GmbH')

    await admin.query('insert into journal_periods (tenant_id, year, month) values ($1, 2026, 3)', [
      of.id,
    ])
    await admin.query(
      `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
         values ($1, 2026, 3, 1, '2026-04-10', 12345, $2)`,
      [
        of.id,
        {
          form: 'USt 1 A 2026',
          lines: [],
          outputTaxCents: 12_345,
          inputTaxCents: 0,
          dueCents: 12_345,
          specialPrepaymentCents: 0,
          payableCents: 12_345,
          unplaced: [],
        },
      ],
    )
    expect(await fields(of, '2026-03')).toEqual({ 83: 12_345 })
  })

  it('stays as it was, for whoever owns the table as well', async () => {
    const of = await business('Elektro Fest GmbH')

    await call('post', '/vat-returns/2026-07/filing', of.owner, 201, {
      filedOn: '2026-08-10',
      figures: await readOff(of, '2026-07'),
    })

    for (const statement of [
      `update vat_returns set payable_cents = 1 where tenant_id = '${of.id}'`,
      `delete from vat_returns where tenant_id = '${of.id}'`,
      // For a month that is not closed.
      `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
         values ('${of.id}', 2026, 8, 1, '2026-09-10', 0, '{}')`,
    ]) {
      await expect(admin.query(statement), statement).rejects.toMatchObject({ code: '23514' })
    }

    await expect(admin.query('truncate vat_returns')).rejects.toMatchObject({ code: 'OG016' })

    // Nor does a quarter go over a month that was returned on its own.
    await admin.query(
      `insert into journal_periods (tenant_id, year, month) values ($1, 2026, 8), ($1, 2026, 9)`,
      [of.id],
    )
    await expect(
      admin.query(
        `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
           values ($1, 2026, 7, 3, '2026-10-10', 0, '{}')`,
        [of.id],
      ),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('is handed in once, also by two at once', async () => {
    const of = await business('Elektro Zwei GmbH')
    const figures = await readOff(of, '2026-05')
    const answers = await Promise.all(
      [of.owner, as(of.id, 'bookkeeping')].map((who) =>
        request(app.getHttpServer())
          .post('/vat-returns/2026-05/filing')
          .set('x-test-identity', who)
          .send({ filedOn: '2026-06-10', figures }),
      ),
    )

    expect(answers.map((answer) => answer.status).filter((status) => status === 201)).toHaveLength(
      1,
    )
    expect(answers.every((answer) => answer.status < 500)).toBe(true)
  })

  it('proposes the special prepayment of the next year, once the whole year is here', async () => {
    const of = await business('Elektro Vorjahr GmbH')
    const proposed = async () =>
      (await call('get', '/vat-returns/special-prepayment?year=2026', of.owner, 200))['proposed']

    await admin.query(
      `insert into journal_periods (tenant_id, year, month)
         select $1, 2025, month from generate_series(1, 12) as month`,
      [of.id],
    )

    const returned = (months: string) =>
      admin.query(
        `insert into vat_returns (tenant_id, year, month, months, filed_on, payable_cents, figures)
           select $1, 2025, month, 1, '2026-02-10', 100000,
                  jsonb_build_object('specialPrepaymentCents', case when month = 12 then 55000 else 0 end)
             from generate_series(${months}) as month`,
        [of.id],
      )

    await returned('1, 11')
    expect(await proposed()).toBeNull()
    await returned('12, 12')
    // 12 times 1.000 € and the 550 € set off in December, an eleventh in whole euros.
    expect(await proposed()).toEqual({ fromCents: 1_255_000, cents: 114_000 })
  })

  it('is for whoever keeps the books, and of its own business', async () => {
    const of = await business('Elektro Recht GmbH')
    const other = await business('Elektro Fremd GmbH')
    const body = { filedOn: '2026-06-10', figures: await readOff(of, '2026-05') }

    // Who may book but not read would read the figures through the answer.
    await call(
      'post',
      '/vat-returns/2026-05/filing',
      JSON.stringify({ userId: 'test', tenantId: of.id, roles: [], rights: ['journal.write'] }),
      403,
      body,
    )
    // Who may read but not book would close its months.
    await call(
      'post',
      '/vat-returns/2026-05/filing',
      JSON.stringify({ userId: 'test', tenantId: of.id, roles: [], rights: ['journal.read'] }),
      403,
      body,
    )
    await call('get', '/vat-returns', of.office, 403)
    await call('get', '/vat-returns/2026-05', of.office, 403)
    await call('post', '/vat-returns/2026-05/filing', of.office, 403, body)
    await call('post', '/vat-returns/2026-05/filing', as(of.id, 'bookkeeping'), 201, body)
    expect(await call('get', '/vat-returns/2026-05', other.owner, 200)).toMatchObject({
      state: 'before',
      filed: null,
    })
  })
})
