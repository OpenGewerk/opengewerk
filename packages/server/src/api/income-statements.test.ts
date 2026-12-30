import 'reflect-metadata'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { invoiceParticulars } from '@opengewerk/domain/incoming-invoice'
import { Database, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The profit as receipts less expenses (EÜR, #341) through HTTP: money counts
 * on the day it moved, whatever the day of its invoice, and what has no
 * invoice comes from the cash book and from bookings by hand.
 */

let admin: Pool
let printed = ''

const standIn: Renderer = (job) => {
  printed = job.html

  return Promise.resolve(new TextEncoder().encode('%PDF-1.7 stand-in'))
}
let database: Database
let app: INestApplication

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put' | 'patch',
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

async function business(name: string) {
  const id = newId<'tenant'>() as TenantId
  const owner = as(id, 'owner')

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [id])
  await admin.query(
    `insert into own_accounts (tenant_id, chart, number, name)
       values ($1, 'skr03', '4830', 'Abschreibungen'), ($1, 'skr03', '0210', 'Maschinen'), ($1, 'skr03', '4650', 'Bewirtung'),
              ($1, 'skr03', '4120', 'Gehälter'), ($1, 'skr03', '2380', 'Spenden')`,
    [id],
  )

  return {
    id,
    owner,
    customer: String(
      (
        await call('post', '/customers', owner, 201, {
          ...invoiceable,
          kind: 'private',
          name: 'Familie Berg',
        })
      )['id'],
    ),
  }
}

type Business = Awaited<ReturnType<typeof business>>

/** The lines of a year by their field, with the profit. */
async function statement(of: Business, year: number): Promise<Record<string, number>> {
  const answer = (await call('get', `/income-statements/${String(year)}`, of.owner, 200)) as {
    statement: { lines: { field: string; cents: number }[]; profitCents: number }
  }

  return Object.fromEntries([
    ...answer.statement.lines.map(({ field, cents }) => [field, cents]),
    ['profit', answer.statement.profitCents],
  ]) as Record<string, number>
}

async function byHand(
  of: Business,
  bookedOn: string,
  debit: string,
  credit: string,
  amountCents: number,
  status = 201,
) {
  return call('post', '/journal/manual', of.owner, status, {
    chart: 'skr03',
    bookedOn,
    text: 'Von Hand',
    lines: [
      { account: debit, side: 'debit', amountCents },
      { account: credit, side: 'credit', amountCents },
    ],
  })
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities, { renderer: standIn })],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the statement of a year', () => {
  it('counts an invoice in the year of its payment, and takes back what came back', async () => {
    const of = await business('Elektro Zufluss GmbH')
    const { id } = await call('post', '/documents', of.owner, 201, {
      customerId: of.customer,
      kind: 'final_invoice',
      documentDate: '2025-12-18',
      serviceFrom: '2025-12-01',
      serviceUntil: '2025-12-15',
    })

    for (const [unitPriceCents, vatRate] of [
      [100_000, 'standard'],
      [50_000, 'zero'],
    ] as const) {
      await call('post', `/documents/${String(id)}/lines`, of.owner, 201, {
        designation: 'Arbeiten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents,
        vatRate,
      })
    }

    await call('post', `/documents/${String(id)}/issue`, of.owner, 201)
    // Booked with its work, in the year before.
    expect(
      (
        await admin.query(
          'select max(booked_on)::text as day from journal_entries where tenant_id = $1 and document_id = $2',
          [of.id, id],
        )
      ).rows,
    ).toEqual([{ day: '2025-12-15' }])
    expect(await statement(of, 2026)).toEqual({ profit: 0 })

    const { payment } = (await call('post', '/payments', of.owner, 201, {
      customerId: of.customer,
      receivedOn: '2026-01-07',
      amountCents: 169_000,
      shares: [{ documentId: id, amountCents: 169_000 }],
    })) as unknown as { payment: { id: string } }

    expect(await statement(of, 2026)).toEqual({
      112: 100_000,
      103: 50_000,
      140: 19_000,
      profit: 169_000,
    })
    // Taken back in the year after, it goes out of the year it stood in: it was a mistake.
    await admin.query(
      "update payments set reversed_on = '2027-01-04', reversed_at = now() where id = $1",
      [payment.id],
    )
    expect(await statement(of, 2026)).toEqual({ profit: 0 })
  })

  it('counts no tax a small business owes itself before it is paid, whatever day it arose on (#1349)', async () => {
    const of = await business('Elektro Klein GmbH')

    await call('post', '/settings/parameters', of.owner, 201, {
      key: 'small_business.claimed',
      from: '2026-01-01',
      value: 1,
    })

    const { id: supplier } = await call('post', '/suppliers', of.owner, 201, {
      country: 'IE',
      name: 'Software',
    })
    const { id } = await call('post', '/incoming-invoices', of.owner, 201, {
      supplierId: String(supplier),
      number: 'EU-1',
      creditNote: false,
      suppliedOn: '2026-08-20',
      issuedOn: '2026-09-10',
      receivedOn: '2026-10-02',
      dueOn: null,
      discounts: [],
      particulars: [...invoiceParticulars],
      positions: [
        { account: '3123', tax: 'eu_service', netCents: 10_000, taxCents: 0, jobId: null },
        { account: '3425', tax: 'eu_standard', netCents: 10_000, taxCents: 0, jobId: null },
      ],
    })

    await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })
    expect(await statement(of, 2026)).toEqual({ profit: 0 })
  })

  it('counts the tax on imports with its payment, deducted without the particulars of an invoice (#1473)', async () => {
    const of = await business('Elektro Einfuhr GmbH')
    const supplier = await call('post', '/suppliers', of.owner, 201, {
      country: 'DE',
      name: 'Spedition',
    })
    const entered = await call('post', '/incoming-invoices', of.owner, 201, {
      supplierId: supplier['id'],
      number: 'Z-1',
      creditNote: false,
      issuedOn: '2026-10-01',
      suppliedOn: null,
      receivedOn: '2026-10-01',
      dueOn: null,
      discounts: [],
      particulars: [],
      positions: [
        { account: '3100', tax: 'import', netCents: 0, taxCents: 20_000, jobId: null },
        { account: '3400', tax: 'standard', netCents: 1_000, taxCents: 190, jobId: null },
      ],
    })
    const path = `/incoming-invoices/${String(entered['id'])}`

    expect(await call('get', path, of.owner, 200)).toMatchObject({ taxWithheld: true })
    await call('post', `${path}/approval`, of.owner, 200, { version: 1 })
    expect(await statement(of, 2026)).toEqual({ profit: 0 })
    await call('post', `${path}/payments`, of.owner, 201, {
      version: 2,
      paidOn: '2026-10-20',
      amountCents: 21_190,
    })
    // The tax of the carrier waits for his full invoice, the one on imports does not.
    expect(await statement(of, 2026)).toEqual({ 100: 1_190, 185: 20_000, profit: -21_190 })
  })

  it('counts a supplier by what was paid, and bookings by hand by their accounts', async () => {
    const of = await business('Elektro Abfluss GmbH')
    const supplier = String(
      (await call('post', '/suppliers', of.owner, 201, { country: 'DE', name: 'Großhandel' }))[
        'id'
      ],
    )
    const bill = async (positions: Body[]) => {
      const { id } = await call('post', '/incoming-invoices', of.owner, 201, {
        supplierId: supplier,
        number: `R-${String(positions.length)}-${String(positions[0]?.['netCents'])}`,
        creditNote: false,
        issuedOn: '2026-10-01',
        suppliedOn: '2026-10-01',
        receivedOn: '2026-10-01',
        dueOn: null,
        discounts: [],
        particulars: [...invoiceParticulars],
        positions,
      })

      await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })

      return String(id)
    }
    const goods = await bill([
      { account: '3400', tax: 'standard', netCents: 100_000, taxCents: 19_000, jobId: null },
    ])

    await bill([
      { account: '3120', tax: 'reverse_charge', netCents: 80_000, taxCents: 0, jobId: null },
    ])
    expect(await statement(of, 2026)).toEqual({ profit: 0 })

    // Half of it is paid, and one payment entered by mistake was taken back.
    await call('post', `/incoming-invoices/${goods}/payments`, of.owner, 201, {
      version: 2,
      paidOn: '2026-10-20',
      amountCents: 59_500,
    })

    const mistake = await call('post', `/incoming-invoices/${goods}/payments`, of.owner, 201, {
      version: 3,
      paidOn: '2026-10-21',
      amountCents: 59_500,
    })
    const payments = (mistake['payments'] ??
      (await call('get', `/incoming-invoices/${goods}`, of.owner, 200))['payments']) as {
      id: string
      paidOn: string
    }[]

    await call(
      'post',
      `/incoming-invoices/${goods}/payments/${String(payments.find((each) => each.paidOn === '2026-10-21')?.id)}/cancellation`,
      of.owner,
      200,
    )
    await byHand(of, '2026-12-31', '4830', '0210', 30_000)
    await byHand(of, '2026-11-30', '4120', '1200', 250_000)
    await byHand(of, '2026-11-12', '1780', '1200', 12_000)
    // December's tax, paid in the first ten days of the year after.
    await byHand(of, '2027-01-08', '1780', '1200', 5_000)
    await byHand(of, '2027-01-08', '4120', '1200', 99_000)
    await byHand(of, '2026-11-20', '2380', '1200', 4_000)

    const all = {
      100: 50_000,
      120: 250_000,
      130: 30_000,
      185: 9_500,
      186: 17_000,
      profit: -356_500,
    }

    expect(await statement(of, 2026)).toEqual(all)
    // By quarter and with the extension nothing is due in January: paid early, it stays in its year.
    await admin.query(
      `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
       values ($1, 'vat_return.months', '2026-01-01', 'months', 3),
              ($1, 'vat_return.extension', '2026-01-01', 'flag', 1)`,
      [of.id],
    )
    expect(await statement(of, 2026)).toEqual({ ...all, 186: 12_000, profit: all.profit + 5_000 })
    await admin.query(
      "delete from tenant_parameters where tenant_id = $1 and key::text like 'vat_return.%'",
      [of.id],
    )
    expect(
      (
        (await call('get', '/income-statements/2026', of.owner, 200)) as {
          statement: { outside: unknown }
        }
      ).statement.outside,
    ).toEqual([{ account: '2380', name: 'Spenden', cents: 4_000 }])

    // One booked by mistake goes out of the year it was in, whenever it is taken back.
    const { entries } = (await byHand(of, '2026-12-30', '4120', '1200', 7_000)) as unknown as {
      entries: { id: string; bookedOn: string }[]
    }
    const wrong = entries.find((entry) => entry.bookedOn === '2026-12-30')

    expect(await statement(of, 2026)).toMatchObject({ 120: 257_000 })
    await call('post', `/journal/${String(wrong?.id)}/reversal`, of.owner, 201, {
      bookedOn: '2027-01-04',
    })
    expect(await statement(of, 2026)).toEqual(all)

    // Tax paid to the tax office by mistake is neither an expense nor given back.
    const paid = (await byHand(of, '2026-12-29', '1780', '1200', 6_000)) as unknown as {
      entries: { id: string; bookedOn: string }[]
    }

    expect(await statement(of, 2026)).toMatchObject({ 186: 23_000 })
    await call(
      'post',
      `/journal/${String(paid.entries.find((entry) => entry.bookedOn === '2026-12-29')?.id)}/reversal`,
      of.owner,
      201,
      { bookedOn: '2026-12-30' },
    )
    expect(await statement(of, 2026)).toEqual(all)
  })

  it('counts material for the store once it is paid, and the interest of a small business in its line (#1472)', async () => {
    const of = await business('Elektro Lager GmbH')

    await admin.query(
      `insert into own_accounts (tenant_id, chart, number, name)
         values ($1, 'skr03', '3970', 'Material auf Lager'), ($1, 'skr03', '3960', 'Bestandsveränderung'),
                ($1, 'skr03', '0980', 'Rechnungsabgrenzung')`,
      [of.id],
    )

    const { id: supplier } = await call('post', '/suppliers', of.owner, 201, { name: 'Großhandel' })
    const { id } = await call('post', '/incoming-invoices', of.owner, 201, {
      supplierId: String(supplier),
      number: 'L-1',
      creditNote: false,
      issuedOn: '2026-10-01',
      suppliedOn: '2026-10-01',
      receivedOn: '2026-10-01',
      dueOn: null,
      discounts: [],
      particulars: [...invoiceParticulars],
      positions: [
        { account: '3970', tax: 'standard', netCents: 100_000, taxCents: 19_000, jobId: null },
      ],
    })

    await call('post', `/incoming-invoices/${String(id)}/approval`, of.owner, 200, { version: 1 })
    expect(await statement(of, 2026)).toEqual({ profit: 0 })
    await call('post', `/incoming-invoices/${String(id)}/payments`, of.owner, 201, {
      version: 2,
      paidOn: '2026-10-20',
      amountCents: 119_000,
    })

    const paid = { 100: 100_000, 185: 19_000, profit: -119_000 }

    expect(await statement(of, 2026)).toEqual(paid)
    // Half of it is still there at the end of the year: nobody paid less for it.
    await byHand(of, '2026-12-31', '3960', '3970', 50_000)
    expect(await statement(of, 2026)).toEqual({ ...paid, 100: 100_000 })

    await byHand(of, '2026-12-01', '0980', '1200', 12_000)
    expect(
      (
        (await call('get', '/income-statements/2026', of.owner, 200)) as {
          statement: { outside: unknown }
        }
      ).statement.outside,
    ).toEqual([{ account: '0980', name: 'Rechnungsabgrenzung', cents: 12_000 }])

    await byHand(of, '2026-12-01', '1200', '2650', 700)
    expect(await statement(of, 2026)).toEqual({ ...paid, 103: 700, profit: paid.profit + 700 })
    await admin.query(
      `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
       values ($1, 'small_business.claimed', '2026-01-01', 'flag', 1)`,
      [of.id],
    )
    expect(await statement(of, 2026)).toEqual({ ...paid, 111: 700, profit: paid.profit + 700 })
    // No longer a small one from December on, what came in then is income like any other.
    await admin.query(
      `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
       values ($1, 'small_business.claimed', '2026-12-10', 'flag', 0)`,
      [of.id],
    )
    await byHand(of, '2026-12-10', '1200', '2650', 300)
    expect(await statement(of, 2026)).toEqual({
      ...paid,
      103: 300,
      111: 700,
      profit: paid.profit + 1_000,
    })
  })

  it('counts the interest of a reminder by what the business was on the day it was paid (#1472)', async () => {
    const of = await business('Elektro Mahnung GmbH')
    const on = (day: string) => {
      vi.setSystemTime(new Date(`${day}T10:00:00Z`))
    }

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      on('2026-01-05')

      const { id } = await call('post', '/documents', of.owner, 201, {
        customerId: of.customer,
        kind: 'final_invoice',
        documentDate: '2026-01-05',
        serviceFrom: '2026-01-02',
        serviceUntil: '2026-01-02',
        paymentTermDays: 14,
      })

      await call('post', `/documents/${String(id)}/lines`, of.owner, 201, {
        designation: 'Arbeiten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 1_000_000,
      })
      await call('post', `/documents/${String(id)}/issue`, of.owner, 201)

      let reminder = ''

      // The first only begins the default, a later one asks for the interest since.
      for (const day of ['2026-02-02', '2026-03-02']) {
        on(day)
        reminder = String(
          (await call('post', '/dunning/notices', of.owner, 201, { invoiceIds: [id] }))['id'],
        )
        await call('post', `/documents/${reminder}/issue`, of.owner, 201)
      }

      on('2026-05-04')
      await call('post', '/payments', of.owner, 201, {
        customerId: of.customer,
        receivedOn: '2026-05-04',
        amountCents: 100,
        shares: [{ documentId: reminder, amountCents: 100 }],
      })

      for (const [from, claimed] of [
        // Only the day of the money lies in it, not that of the reminder nor the end of the year.
        ['2026-01-01', 0],
        ['2026-04-01', 1],
        ['2026-06-01', 0],
      ] as const) {
        await admin.query(
          `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
           values ($1, 'small_business.claimed', $2, 'flag', $3)`,
          [of.id, from, claimed],
        )
      }

      expect(await statement(of, 2026)).toEqual({ 111: 100, profit: 100 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps what a correction gives back as income until the money goes', async () => {
    const of = await business('Elektro Guthaben GmbH')
    const invoice = async (cents: number, corrects?: string) => {
      const { id } = (await call(
        'post',
        corrects === undefined ? '/documents' : `/documents/${corrects}/corrections`,
        of.owner,
        201,
        corrects === undefined
          ? {
              customerId: of.customer,
              kind: 'final_invoice',
              documentDate: '2026-03-02',
              serviceFrom: '2026-03-02',
              serviceUntil: '2026-03-02',
            }
          : undefined,
      )) as { id: string }

      if (corrects !== undefined) {
        await call('patch', `/documents/${id}`, of.owner, 200, { documentDate: '2026-03-20' })
      }

      await call('post', `/documents/${id}/lines`, of.owner, 201, {
        designation: 'Arbeiten',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: cents,
        vatRate: 'standard',
      })
      await call('post', `/documents/${id}/issue`, of.owner, 201)

      return id
    }
    const first = await invoice(100_000)
    const { payment } = (await call('post', '/payments', of.owner, 201, {
      customerId: of.customer,
      receivedOn: '2026-03-10',
      amountCents: 119_000,
      shares: [{ documentId: first, amountCents: 119_000 }],
    })) as unknown as { payment: { id: string } }
    const received = { 112: 100_000, 140: 19_000, profit: 119_000 }

    expect(await statement(of, 2026)).toEqual(received)
    // 595,00 € of it are the customer's again, and still with the business.
    await invoice(-50_000, first)
    expect(await statement(of, 2026)).toEqual(received)

    // 238,00 € go back, and 357,00 € pay the next invoice: the same money, on another one.
    await call('post', `/payments/${payment.id}/refunds`, of.owner, 201, {
      amountCents: 23_800,
      on: '2026-04-02',
    })

    const left = { 112: 80_000, 140: 15_200, profit: 95_200 }

    expect(await statement(of, 2026)).toEqual(left)

    const second = await invoice(30_000)

    await call('post', `/payments/${payment.id}/set-offs`, of.owner, 201, {
      documentId: second,
      amountCents: 35_700,
      on: '2026-04-03',
    })
    expect(await statement(of, 2026)).toEqual(left)

    // Money of the year before that pays an invoice of this one is of that year.
    const { payment: early } = (await call('post', '/payments', of.owner, 201, {
      customerId: of.customer,
      receivedOn: '2025-12-30',
      amountCents: 23_800,
      shares: [],
    })) as unknown as { payment: { id: string } }

    const third = await invoice(20_000)

    await call('post', `/payments/${early.id}/set-offs`, of.owner, 201, {
      documentId: third,
      amountCents: 23_800,
      on: '2026-04-07',
    })
    expect(await statement(of, 2026)).toEqual(left)

    // What goes back of it goes in this year, on its own day.
    await invoice(-10_000, third)
    await call('post', `/payments/${early.id}/refunds`, of.owner, 201, {
      amountCents: 11_900,
      on: '2026-05-04',
    })
    expect(await statement(of, 2026)).toEqual({ 112: 70_000, 140: 13_300, profit: 83_300 })

    // And money of this year is of this one, also where it pays an invoice only in the next.
    const { payment: late } = (await call('post', '/payments', of.owner, 201, {
      customerId: of.customer,
      receivedOn: '2026-12-10',
      amountCents: 23_800,
      shares: [],
    })) as unknown as { payment: { id: string } }

    const next = await invoice(20_000)

    // No day still ahead can be entered, so that the new year has to have begun.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T12:00:00+01:00') })

    try {
      await call('post', `/payments/${late.id}/set-offs`, of.owner, 201, {
        documentId: next,
        amountCents: 23_800,
        on: '2027-01-05',
      })
    } finally {
      vi.useRealTimers()
    }

    expect(await statement(of, 2026)).toEqual({ 112: 90_000, 140: 17_100, profit: 107_100 })
  })

  it('takes the cash book, and what the owner drew and put in', async () => {
    const of = await business('Elektro Bar GmbH')

    for (const [kind, amountCents, tax] of [
      ['contribution', 50_000, undefined],
      ['receipt', 11_900, 'standard'],
      ['withdrawal', 20_000, undefined],
    ] as const) {
      await call('post', '/cash-book', of.owner, 201, {
        key: newId<'cash-entry'>(),
        kind,
        on: '2026-10-05',
        amountCents,
        text: 'Kasse',
        ...(tax === undefined ? {} : { tax }),
      })
    }

    // Taken in on the last day of a year that was closed before it was entered.
    await admin.query(
      'insert into journal_periods (tenant_id, year, month) values ($1, 2025, 12)',
      [of.id],
    )
    await call('post', '/cash-book', of.owner, 201, {
      key: newId<'cash-entry'>(),
      kind: 'receipt',
      on: '2025-12-30',
      amountCents: 23_800,
      text: 'Nachgetragen',
      tax: 'standard',
    })
    // What the books opened with was paid before them.
    await call('post', '/journal/opening', of.owner, 201, {
      chart: 'skr03',
      bookedOn: '2026-02-01',
      text: 'Saldovortrag Umsatzsteuer',
      lines: [
        { account: '1780', side: 'debit', amountCents: 8_000 },
        { account: '9000', side: 'credit', amountCents: 8_000 },
      ],
    })
    expect(await statement(of, 2026)).toEqual({ 112: 10_000, 140: 1_900, profit: 11_900 })
    expect(await call('get', '/income-statements/2026', of.owner, 200)).toMatchObject({
      statement: { withdrawalsCents: 20_000, contributionsCents: 50_000 },
    })

    // Taken back in this year, the line of the year before lessens nothing of it.
    const { rows } = await admin.query<{ id: string }>(
      "select id from cash_entries where tenant_id = $1 and text = 'Nachgetragen'",
      [of.id],
    )

    await call('post', `/cash-book/${String(rows[0]?.id)}/reversal`, of.owner, 201)
    expect(await statement(of, 2026)).toEqual({ 112: 10_000, 140: 1_900, profit: 11_900 })
  })

  it('goes out as a PDF with the lines of the form, said to be a preview', async () => {
    const of = await business('Elektro & Partner GmbH')
    const http = () => request(app.getHttpServer())

    await byHand(of, '2026-11-30', '4120', '1200', 80_000)

    const pdf = await http()
      .get('/income-statements/2026/pdf')
      .set('x-test-identity', of.owner)
      .expect(200)

    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect(pdf.headers['cache-control']).toBe('no-store')
    expect(printed).toContain('Einnahmenüberschussrechnung 2026')
    expect(printed).toContain('Elektro &amp; Partner GmbH')
    expect(printed).toContain('Vorschau, nicht abgabefertig')
    expect(printed).toContain('<td>Verlust</td><td class="amount">-800,00</td>')

    // The line of the wages with its number and field, as the screen has it.
    const { statement } = (await call('get', '/income-statements/2026', of.owner, 200)) as {
      statement: { lines: { line: number; field: string; label: string; cents: number }[] }
    }
    const wages = statement.lines.find(({ cents }) => cents === 80_000)

    expect(printed).toContain(
      `<tr><td>${String(wages?.line)}</td><td>${String(wages?.field)}</td><td>${String(wages?.label)}</td><td class="amount">800,00</td></tr>`,
    )
    expect(printed).not.toContain('nachgebucht')

    await http()
      .get('/income-statements/2026/pdf')
      .set('x-test-identity', as(of.id, 'office'))
      .expect(403)
    await http().get('/income-statements/2027/pdf').set('x-test-identity', of.owner).expect(404)
    await http().get('/income-statements/1999/pdf').set('x-test-identity', of.owner).expect(404)
  })

  it('has no figures for a year without its form, and is for whoever reads the journal', async () => {
    const of = await business('Elektro Recht GmbH')
    const other = await business('Elektro Fremd GmbH')

    await byHand(of, '2026-11-30', '4120', '1200', 100)
    expect(await call('get', '/income-statements/2027', of.owner, 200)).toMatchObject({
      form: null,
      statement: null,
    })
    await call('get', '/income-statements/1999', of.owner, 404)
    await call('get', '/income-statements/2026', as(of.id, 'office'), 403)
    await call('get', '/income-statements/2026', as(of.id, 'bookkeeping'), 200)
    expect(await statement(other, 2026)).toEqual({ profit: 0 })
    // By hand books whoever may book, and nothing with tax in it.
    await byHand(of, '2026-11-30', '8400', '1200', 100, 400)
    await call('post', '/journal/manual', as(of.id, 'office'), 403, {})
    // Nor may whoever reads the books and takes payments, but does not book.
    await call(
      'post',
      '/journal/manual',
      JSON.stringify({
        userId: 'test',
        tenantId: of.id,
        roles: [],
        rights: ['journal.read', 'payment.read', 'payment.write'],
      }),
      403,
      {},
    )
  })
})
