import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addDays, type TenantId, vatFormOf } from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type CamtEntry, camtStatement } from '../bank/test-camt.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { heldOpen, untilWaiting } from '../database/test-locks.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The cash book of #336 (decided by Moritz on 15.12.2026): every movement of
 * cash on a numbered line, booked and locked at once, the balance below
 * nothing on no day, an invoice paid in cash as a payment on the cash
 * account, and cash a technician noted at a job taken by the office: a
 * payment on money in transit on the day the customer paid and a line moving
 * it into the cash on the day it was handed over.
 */

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))
const today = todayInGermany()
const yesterday = addDays(today, -1)
const twoDaysAgo = addDays(today, -2)

interface Business {
  readonly id: TenantId
  readonly office: string
  readonly owner: string
  readonly customerId: string
  readonly jobId: string
}

interface Line {
  readonly id: string
  readonly number: number
  readonly kind: string
  readonly on: string
  readonly amountCents: number
  readonly text: string
  readonly reversedBy: string | null
  readonly paymentId: string | null
  readonly customerId: string | null
  readonly customerName: string | null
  readonly invoiceNumber: string | null
  readonly balanceCents: number
}

function http() {
  return request(app.getHttpServer())
}

/** Somebody of a business with a name of their own, for who noted what. */
function person(tenantId: TenantId, userId: string, ...roles: string[]) {
  return JSON.stringify({ userId, tenantId, roles })
}

async function business(name: string): Promise<Business> {
  const id = newId<'tenant'>() as TenantId

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await readyToInvoice(admin, id)
  await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [id, 'skr03'])

  const office = as(id, 'office')
  const created = await http()
    .post('/customers')
    .set('x-test-identity', office)
    .send({ kind: 'private', name: 'Familie Weber', ...invoiceable })
    .expect(201)
  const customerId = (created.body as { id: string }).id
  const job = await http()
    .post('/jobs')
    .set('x-test-identity', office)
    .send({ customerId, kind: 'project', designation: 'Wallbox Garage montieren' })
    .expect(201)

  const jobId = (job.body as { id: string }).id

  // Two technicians on the job, so that a note has an author and another one.
  for (const technician of ['jonas', 'mia']) {
    await admin.query(
      `insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{technician}')`,
      [id, technician],
    )
    await admin.query(
      'insert into job_assignments (tenant_id, job_id, user_id) values ($1, $2, $3)',
      [id, jobId, technician],
    )
  }

  return { id, office, owner: as(id, 'owner'), customerId, jobId }
}

/** An issued invoice of 186,00 € gross. */
async function invoice(
  of: Business,
  kind = 'final_invoice',
): Promise<{ id: string; number: string }> {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', of.office)
    .send({
      customerId: of.customerId,
      jobId: of.jobId,
      kind,
      documentDate: twoDaysAgo,
      serviceFrom: twoDaysAgo,
      serviceUntil: twoDaysAgo,
    })
    .expect(201)
  const id = (created.body as { id: string }).id

  await http()
    .post(`/documents/${id}/lines`)
    .set('x-test-identity', of.office)
    .send({
      designation: 'Wallbox anschließen',
      quantityMilli: 1000,
      unit: 'flat_rate',
      unitPriceCents: 15_630,
    })
    .expect(201)

  const issued = await http()
    .post(`/documents/${id}/issue`)
    .set('x-test-identity', of.office)
    .send({})
    .expect(201)

  return { id, number: (issued.body as { number: string }).number }
}

function write(of: Business, body: Record<string, unknown>, expected = 201) {
  return http().post('/cash-book').set('x-test-identity', of.office).send(body).expect(expected)
}

interface Month {
  openingCents: number
  todayCents: number
  lines: Line[]
  notes: { id: string; amountCents: number; createdBy: string | null; version: number }[]
}

/** The months of the days the tests write on, one after the other: two at the start of a month. */
async function book(of: Business): Promise<Month> {
  const months = [...new Set([twoDaysAgo, yesterday, today].map((day) => day.slice(0, 7)))]
  const read: Month[] = []

  for (const month of months) {
    const answer = await http()
      .get(`/cash-book?month=${month}`)
      .set('x-test-identity', of.office)
      .expect(200)

    read.push(answer.body as Month)
  }

  const last = read[read.length - 1] as Month

  return { ...last, lines: read.flatMap((month) => month.lines) }
}

/** Debit less credit of an account over every booking of a business, up to a day. */
async function balanceOf(of: Business, account: string, upTo = today): Promise<number> {
  const { rows } = await admin.query<{ balance: string }>(
    `select coalesce(sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end), 0) as balance
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = $1 and l.account = $2 and e.booked_on <= $3`,
    [of.id, account, upTo],
  )

  return Number(rows[0]?.balance ?? 0)
}

async function openOf(of: Business, documentId: string): Promise<number> {
  const answer = await http()
    .get('/payments/open-items')
    .set('x-test-identity', of.office)
    .expect(200)
  const found = (
    answer.body as { invoices: { documentId: string; openCents: number }[] }
  ).invoices.find((item) => item.documentId === documentId)

  return found?.openCents ?? 0
}

/** A note of cash as a technician's device sends it. */
async function note(
  of: Business,
  userId: string,
  amountCents: number,
  receivedAt = `${yesterday}T13:10:00.000Z`,
  /** When the device recorded it, the moment it says by default. */
  recordedAt = receivedAt,
  /** What the sync answers: 400 for a note its rules refuse. */
  expected = 201,
) {
  const id = newId<'cash-note'>()
  const answer = await http()
    .post('/sync')
    .set('x-test-identity', person(of.id, userId, 'technician'))
    .send({
      deviceId: `telefon-${userId}`,
      operations: [
        {
          id: newId<'operation'>(),
          entity: 'cash_notes',
          recordId: id,
          kind: 'create',
          baseVersion: null,
          patches: [
            { field: 'jobId', from: null, to: of.jobId },
            { field: 'amountCents', from: null, to: amountCents },
            { field: 'receivedAt', from: null, to: receivedAt },
          ],
          recordedAt,
        },
      ],
    })
    .expect(expected)

  return {
    id,
    receipt: (answer.body as { receipts?: { outcome: string; reason?: string }[] }).receipts?.[0],
  }
}

/** Restricts the customer of a business on a request for deletion (Art. 18 DSGVO, #1169). */
async function restrict(of: Business): Promise<void> {
  const office = await admin.connect()

  try {
    await office.query('begin')
    await office.query("select set_config('app.user_id', 'jonas', true)")
    await office.query(
      `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
       values ($1, $2, $3, 'letter', 'restricted', now(), $3, 'jonas')`,
      [of.id, of.customerId, today],
    )
    await office.query('commit')
  } catch (error) {
    await office.query('rollback')
    throw error
  } finally {
    office.release()
  }
}

let north: Business
let south: Business

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()

  for (const technician of ['jonas', 'mia']) {
    await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
      technician,
      technician,
      `${technician}@kasse.example.de`,
    ])
  }
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-kasse-'))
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
  north = await business('Elektro Nord GmbH')
  south = await business('Elektro Süd GmbH')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the cash book', () => {
  it('numbers its lines, keeps the balance after each and books each kind', async () => {
    const of = await business('Elektro Eins GmbH')

    await write(of, {
      kind: 'contribution',
      on: twoDaysAgo,
      amountCents: 20_000,
      text: 'Wechselgeld',
    })
    await write(of, {
      kind: 'to_bank',
      on: yesterday,
      amountCents: 5_000,
      text: 'Einzahlung Sparkasse',
    })
    await write(of, {
      kind: 'receipt',
      on: today,
      amountCents: 2_856,
      text: 'Kabelbinder an Laufkunden',
      tax: 'standard',
    })

    const { lines: all, todayCents } = await book(of)

    expect(all.map((line) => [line.number, line.kind, line.amountCents])).toEqual([
      [1, 'contribution', 20_000],
      [2, 'to_bank', -5_000],
      [3, 'receipt', 2_856],
    ])
    expect(all.map((line) => line.balanceCents)).toEqual([20_000, 15_000, 17_856])
    expect(todayCents).toBe(17_856)
    // The cash in the journal is the cash book, and the rest went where it belongs.
    expect(await balanceOf(of, '1000')).toBe(17_856)
    expect(await balanceOf(of, '1890')).toBe(-20_000)
    expect(await balanceOf(of, '1360')).toBe(5_000)
    expect(await balanceOf(of, '8400')).toBe(-2_400)
    expect(await balanceOf(of, '1776')).toBe(-456)
  })

  it('writes a line sent again after a lost answer once, and refuses another under the same key', async () => {
    const of = await business('Elektro Zwölf GmbH')
    const key = newId()
    const line = { kind: 'contribution', on: today, amountCents: 3_000, text: 'Wechselgeld', key }
    const first = await write(of, line)
    const again = await write(of, line)

    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id)
    expect((await book(of)).lines).toHaveLength(1)
    expect(await balanceOf(of, '1000')).toBe(3_000)

    await write(of, { ...line, amountCents: 3_001 }, 422)
    // Another text is another line as well.
    await write(of, { ...line, text: 'Wechselgeld Kasse 2' }, 422)

    // The key names a line of this business only: the same key, or the
    // identifier of a line of another business, writes a line of its own.
    const other = await business('Elektro Dreizehn GmbH')

    await write(other, line)
    await write(other, { ...line, key: (first.body as { id: string }).id })
    expect((await book(other)).lines).toHaveLength(2)
  })

  it.each([
    ['restricted', restrict],
    [
      'marked deleted',
      (of: Business) =>
        admin.query('update customers set deleted_at = now() where id = $1', [of.customerId]),
    ],
  ] as const)(
    'answers a line sent again without its customer once he is %s (#1291)',
    async (state, leave) => {
      const of = await business(`Elektro Neunundneunzig ${state} GmbH`)
      const line = {
        kind: 'contribution',
        on: today,
        amountCents: 1_000,
        text: 'Pfand',
        customerId: of.customerId,
        key: newId(),
      }
      const first = await write(of, line)

      expect(first.body).toMatchObject({ customerId: of.customerId })
      await leave(of)

      const again = await write(of, line)

      expect(again.body).toMatchObject({
        id: (first.body as { id: string }).id,
        text: 'Pfand',
        customerId: null,
      })
      expect((await book(of)).lines).toMatchObject([{ customerId: null }])
    },
  )

  it('names the customer a line without an invoice is about, and no other line does (#1291)', async () => {
    const of = await business('Elektro Fünfunddreißig GmbH')
    const line = {
      kind: 'withdrawal',
      on: today,
      amountCents: 1_000,
      text: 'Rückgabe Pfand',
      customerId: of.customerId,
      key: newId(),
    }
    const named = async () =>
      (await book(of)).lines.map((item) => [
        item.kind,
        item.text,
        item.customerId,
        item.customerName,
      ])

    await write(of, {
      kind: 'contribution',
      on: yesterday,
      amountCents: 10_000,
      text: 'Wechselgeld',
    })

    expect((await write(of, line)).body).toMatchObject({ customerId: of.customerId })
    // Sent again it is the same line, also with the customer spelled in
    // capitals; about nobody, it is another one.
    await write(of, { ...line, customerId: of.customerId.toUpperCase() })
    await write(of, { ...line, customerId: null }, 422)
    expect(await named()).toEqual([
      ['contribution', 'Wechselgeld', null, null],
      ['withdrawal', 'Rückgabe Pfand', of.customerId, 'Familie Weber'],
    ])

    // A customer of another business, none at all, and a kind that names none.
    for (const body of [
      { ...line, customerId: south.customerId },
      { ...line, customerId: newId() },
      { ...line, customerId: 'Familie Berg' },
      { ...line, customerId: 7 },
      { ...line, kind: 'to_bank' },
    ]) {
      await write(of, { ...body, key: newId() }, 422)
    }

    // Restricted on a request for deletion he goes from the book, the line
    // stays, and no new one names him.
    await restrict(of)
    expect(await named()).toEqual([
      ['contribution', 'Wechselgeld', null, null],
      ['withdrawal', 'Rückgabe Pfand', null, null],
    ])

    // In the same words as for one that is not there: who books learns of no request.
    for (const customerId of [of.customerId, newId()]) {
      const refused = await write(of, { ...line, customerId, key: newId() }, 422)

      expect((refused.body as { message: string }).message).toBe('Diesen Kunden gibt es nicht.')
    }

    expect(await named()).toHaveLength(2)
  })

  it('names no customer marked deleted in a new line, also one deleted at the same moment (#1291)', async () => {
    const of = await business('Elektro Sechsunddreißig GmbH')
    const line = {
      kind: 'contribution',
      on: today,
      amountCents: 500,
      text: 'Fundsache',
      customerId: of.customerId,
    }
    const deleting = heldOpen(database, of.id, (tx) =>
      tx.execute(sql`update customers set deleted_at = now() where id = ${of.customerId}`),
    )

    await deleting.open

    const writing = Promise.resolve(
      http().post('/cash-book').set('x-test-identity', of.office).send(line),
    )

    await untilWaiting(admin, writing)
    deleting.release()
    await deleting.done
    expect((await writing).status).toBe(422)
    await write(of, line, 422)
    expect((await book(of)).lines).toEqual([])
  })

  it('refuses a line that leaves the cash below nothing on any day, also one written for an earlier day', async () => {
    const of = await business('Elektro Zwei GmbH')

    await write(of, { kind: 'contribution', on: twoDaysAgo, amountCents: 10_000, text: '' })
    await write(of, { kind: 'withdrawal', on: today, amountCents: 8_000, text: 'Privat' })

    // Too much out of what is there today.
    const over = await write(
      of,
      { kind: 'withdrawal', on: today, amountCents: 2_001, text: '' },
      422,
    )

    expect((over.body as { message: string }).message).toContain('unter null')

    // Yesterday the cash bears 5,00 € out, but then today ends below nothing.
    await write(of, { kind: 'to_bank', on: yesterday, amountCents: 2_001, text: '' }, 422)
    await write(of, { kind: 'to_bank', on: yesterday, amountCents: 2_000, text: '' })

    expect((await book(of)).todayCents).toBe(0)
    expect(await balanceOf(of, '1000')).toBe(0)
  })

  it('refuses a line that leaves the balance after any line below nothing, also within a day', async () => {
    const of = await business('Elektro Vierzehn GmbH')

    await write(of, { kind: 'contribution', on: yesterday, amountCents: 10_000, text: '' })
    await write(of, { kind: 'withdrawal', on: today, amountCents: 10_000, text: '' })
    await write(of, { kind: 'contribution', on: today, amountCents: 5_000, text: '' })

    // Yesterday bears it, and today ends at nothing; but after the
    // withdrawal of today the book would show less than nothing.
    await write(of, { kind: 'withdrawal', on: yesterday, amountCents: 5_000, text: '' }, 422)
    // Out before in on the same day is refused as well: the line out comes first.
    await write(of, { kind: 'withdrawal', on: today, amountCents: 5_001, text: '' }, 422)

    const lines = (await book(of)).lines

    expect(lines.every((line) => line.balanceCents >= 0)).toBe(true)
    expect(lines.map((line) => line.balanceCents)).toEqual([10_000, 0, 5_000])
  })

  it('takes cash without an invoice only with its tax as the business stands that day', async () => {
    const of = await business('Elektro Drei GmbH')

    await http()
      .post('/settings/parameters')
      .set('x-test-identity', of.owner)
      .send({ key: 'small_business.claimed', from: '2026-01-01', value: 1 })
      .expect(201)

    const taxed = await write(
      of,
      { kind: 'receipt', on: today, amountCents: 5_000, text: 'Kleinteile', tax: 'standard' },
      422,
    )

    expect((taxed.body as { message: string }).message).toContain('Kleinunternehmerregelung')

    await write(of, {
      kind: 'receipt',
      on: today,
      amountCents: 5_000,
      text: 'Kleinteile',
      tax: 'small_business',
    })

    expect(await balanceOf(of, '8192')).toBe(-5_000)
    // In the north no small business: that choice is refused.
    await write(
      north,
      { kind: 'receipt', on: today, amountCents: 5_000, text: 'Kleinteile', tax: 'small_business' },
      422,
    )
  })

  it('settles an invoice paid in cash as a payment on the cash account', async () => {
    const of = await business('Elektro Vier GmbH')
    const paidInCash = await invoice(of)

    await write(of, {
      kind: 'invoice',
      on: yesterday,
      amountCents: 18_600,
      text: '',
      documentId: paidInCash.id,
    })

    const [line] = (await book(of)).lines

    expect(line).toMatchObject({
      kind: 'invoice',
      amountCents: 18_600,
      invoiceNumber: paidInCash.number,
    })
    expect(await openOf(of, paidInCash.id)).toBe(0)

    const { rows } = await admin.query<{ account: string }>(
      'select account from payments where id = $1',
      [line?.paymentId],
    )

    expect(rows[0]?.account).toBe('cash')
    expect(await balanceOf(of, '1000')).toBe(18_600)
    expect(await balanceOf(of, '1400')).toBe(0)

    // More than the invoice still asks for is refused, as under "Offene Posten".
    await write(
      of,
      { kind: 'invoice', on: today, amountCents: 100, text: '', documentId: paidInCash.id },
      422,
    )
  })

  it('reverses an invoice paid in cash only in the cash book, payment and line together', async () => {
    const of = await business('Elektro Fünf GmbH')
    const paidInCash = await invoice(of)

    await write(of, {
      kind: 'invoice',
      on: yesterday,
      amountCents: 18_600,
      text: '',
      documentId: paidInCash.id,
    })

    const [line] = (await book(of)).lines
    const outside = await http()
      .post(`/payments/${line?.paymentId ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(422)

    expect((outside.body as { message: string }).message).toContain('im Kassenbuch storniert')

    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .send({})
      .expect(201)

    const after = (await book(of)).lines

    expect(after.map((entry) => [entry.number, entry.kind, entry.amountCents])).toEqual([
      [1, 'invoice', 18_600],
      [2, 'reversal', -18_600],
    ])
    expect(after[0]?.reversedBy).toBe(after[1]?.id)
    expect(await openOf(of, paidInCash.id)).toBe(18_600)
    expect(await balanceOf(of, '1000')).toBe(0)

    // Once is enough, and a reversal is no line to reverse.
    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)
    await http()
      .post(`/cash-book/${after[1]?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)
  })

  it('refuses a reversal that would leave the cash below nothing', async () => {
    const of = await business('Elektro Sechs GmbH')

    await write(of, { kind: 'contribution', on: yesterday, amountCents: 10_000, text: '' })
    await write(of, { kind: 'withdrawal', on: today, amountCents: 10_000, text: '' })

    const [contribution] = (await book(of)).lines.filter((line) => line.kind === 'contribution')

    await http()
      .post(`/cash-book/${contribution?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)
    expect(await balanceOf(of, '1000')).toBe(0)

    // The withdrawal goes back once, and only once.
    const [withdrawal] = (await book(of)).lines.filter((line) => line.kind === 'withdrawal')

    await http()
      .post(`/cash-book/${withdrawal?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const twice = await http()
      .post(`/cash-book/${withdrawal?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)

    expect((twice.body as { message: string }).message).toBe('Diese Zeile ist schon storniert.')
    expect(await balanceOf(of, '1000')).toBe(10_000)
  })

  it('starts from a cash balance taken over in an opening booking, which goes back only while the cash bears it', async () => {
    const of = await business('Elektro Sieben GmbH')
    const opened = await http()
      .post('/journal/opening')
      .set('x-test-identity', of.owner)
      .send({
        bookedOn: twoDaysAgo,
        text: 'Kassenbestand aus der alten Kasse',
        chart: 'skr03',
        lines: [
          { account: '1000', side: 'debit', amountCents: 8_850, taxKey: null },
          { account: '9000', side: 'credit', amountCents: 8_850, taxKey: null },
        ],
      })
      .expect(201)

    expect(opened.status).toBe(201)
    expect((await book(of)).todayCents).toBe(8_850)

    // A booking counts with what it moves on the cash in all, whatever the
    // order of its lines; a day the chart has no cash account for is refused
    // by the check of the booking.
    const net = await business('Elektro Siebzehn GmbH')

    await http()
      .post('/journal/opening')
      .set('x-test-identity', net.owner)
      .send({
        bookedOn: twoDaysAgo,
        text: 'Kassenbestand',
        chart: 'skr03',
        lines: [
          { account: '1000', side: 'credit', amountCents: 100, taxKey: null },
          { account: '1000', side: 'debit', amountCents: 200, taxKey: null },
          { account: '9000', side: 'credit', amountCents: 100, taxKey: null },
        ],
      })
      .expect(201)
    expect((await book(net)).todayCents).toBe(100)
    await http()
      .post('/journal/opening')
      .set('x-test-identity', net.owner)
      .send({
        bookedOn: '2023-12-31',
        text: 'Kassenbestand',
        chart: 'skr03',
        lines: [
          { account: '1000', side: 'debit', amountCents: 100, taxKey: null },
          { account: '9000', side: 'credit', amountCents: 100, taxKey: null },
        ],
      })
      .expect(400)

    // The month shows it among its lines, with the balance after it.
    const month = await http()
      .get(`/cash-book?month=${twoDaysAgo.slice(0, 7)}`)
      .set('x-test-identity', of.office)
      .expect(200)

    expect((month.body as { openings: unknown[] }).openings).toEqual([
      { on: twoDaysAgo, amountCents: 8_850, balanceCents: 8_850 },
    ])

    await write(of, { kind: 'withdrawal', on: today, amountCents: 8_000, text: '' })

    const { rows } = await admin.query<{ id: string }>(
      "select id from journal_entries where tenant_id = $1 and kind = 'opening'",
      [of.id],
    )

    await http()
      .post(`/journal/${rows[0]?.id ?? ''}/reversal`)
      .set('x-test-identity', of.owner)
      .send({ bookedOn: today })
      .expect(409)
  })

  it('keeps every line as it was written, also against whoever owns the table', async () => {
    await write(north, { kind: 'contribution', on: today, amountCents: 1_000, text: '' })

    const { rows } = await admin.query<{ id: string }>(
      'select id from cash_entries where tenant_id = $1 limit 1',
      [north.id],
    )

    await expect(
      admin.query('update cash_entries set amount_cents = 1 where id = $1', [rows[0]?.id]),
    ).rejects.toThrow('weder geändert noch gelöscht')
    await expect(
      admin.query('delete from cash_entries where id = $1', [rows[0]?.id]),
    ).rejects.toThrow('weder geändert noch gelöscht')
  })

  it('is read and written by whoever has the rights of the payments, and not by a technician', async () => {
    await http().get('/cash-book').set('x-test-identity', as(north.id, 'technician')).expect(403)
    await http()
      .post('/cash-book')
      .set('x-test-identity', as(north.id, 'technician'))
      .send({ kind: 'contribution', on: today, amountCents: 100, text: '' })
      .expect(403)
    await http().get('/cash-book').set('x-test-identity', as(north.id, 'bookkeeping')).expect(200)
  })

  it('shows each business its own lines and notes only', async () => {
    await write(south, { kind: 'contribution', on: today, amountCents: 4_200, text: 'Süden' })

    const ofNorth = await book(north)

    expect(ofNorth.lines.some((line) => line.amountCents === 4_200)).toBe(false)
    expect((await book(south)).lines.map((line) => line.number)).toEqual([1])
  })
})

describe('cash noted at a job', () => {
  it('stands as with the technician until the office takes it, onto an invoice', async () => {
    const of = await business('Elektro Acht GmbH')
    const open = await invoice(of)
    const noted = await note(of, 'jonas', 18_600)

    expect(noted.receipt).toMatchObject({ outcome: 'applied' })

    const before = await book(of)

    expect(before.notes).toEqual([
      expect.objectContaining({ id: noted.id, amountCents: 18_600, createdBy: 'jonas' }),
    ])
    // A note books nothing.
    expect(await balanceOf(of, '1000')).toBe(0)
    expect(await openOf(of, open.id)).toBe(18_600)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: open.id, on: today, version: 1 })
      .expect(201)

    const after = await book(of)

    expect(after.notes).toEqual([])
    expect(
      after.lines.map((line) => [line.kind, line.on, line.amountCents, line.invoiceNumber]),
    ).toEqual([['handover', today, 18_600, open.number]])
    expect(after.lines[0]?.text).toBe(
      `beim Kunden erhalten am ${yesterday.slice(8, 10)}.${yesterday.slice(5, 7)}.${yesterday.slice(0, 4)}`,
    )
    expect(await openOf(of, open.id)).toBe(0)

    // Paid on the day the customer paid, into the cash on the day it was handed over.
    const { rows } = await admin.query<{ account: string; received_on: string }>(
      'select account, received_on::text from payments where tenant_id = $1',
      [of.id],
    )

    expect(rows).toEqual([{ account: 'transit', received_on: yesterday }])
    expect(await balanceOf(of, '1360', yesterday)).toBe(18_600)
    expect(await balanceOf(of, '1000', yesterday)).toBe(0)
    expect(await balanceOf(of, '1360')).toBe(0)
    expect(await balanceOf(of, '1000')).toBe(18_600)

    // Taken once.
    const again = await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(422)

    expect((again.body as { message: string }).message).toContain('schon entgegengenommen')
  })

  it('becomes the credit of the customer when no invoice takes it, handed over no earlier than paid', async () => {
    const of = await business('Elektro Neun GmbH')
    const noted = await note(of, 'jonas', 5_000)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: twoDaysAgo, version: 1 })
      .expect(422)
    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: yesterday, version: 1 })
      .expect(201)

    const answer = await http()
      .get('/payments/open-items')
      .set('x-test-identity', of.office)
      .expect(200)

    expect((answer.body as { credits: { creditCents: number }[] }).credits).toEqual([
      expect.objectContaining({ creditCents: 5_000 }),
    ])
  })

  it('goes back to the technician when the line that took it is reversed', async () => {
    const of = await business('Elektro Zehn GmbH')
    const open = await invoice(of)
    const noted = await note(of, 'jonas', 18_600)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: open.id, on: today, version: 1 })
      .expect(201)

    const [line] = (await book(of)).lines

    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const after = await book(of)

    expect(after.notes.map((item) => item.id)).toEqual([noted.id])
    expect(await openOf(of, open.id)).toBe(18_600)
    expect(await balanceOf(of, '1000')).toBe(0)
    expect(await balanceOf(of, '1360')).toBe(0)
  })

  it('is taken only as the list showed it, not after a reversal gave it back since (#1321)', async () => {
    const of = await business('Elektro Einunddreißig GmbH')
    const wrong = await invoice(of)
    const noted = await note(of, 'jonas', 18_600)
    const read = async () => (await book(of)).notes[0]?.version ?? 0
    const take = (body: object) =>
      http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: wrong.id, on: today, ...body })
    // Two dialogs open on the same note; one takes it, and its line is
    // reversed because the invoice was the wrong one.
    const version = await read()

    await take({ version }).expect(201)

    const [line] = (await book(of)).lines

    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    // The other one still holds the same invoice.
    const stale = await take({ version }).expect(422)

    expect((stale.body as { message: string }).message).toContain(
      'Der Vermerk hat sich geändert, seit der Dialog geöffnet wurde',
    )

    // A page from before names no version.
    for (const body of [{}, { version: null }, { version: String(await read()) }]) {
      const unnamed = await take(body).expect(422)

      expect((unnamed.body as { message: string }).message).toContain('Lade die Seite neu')
    }

    expect((await book(of)).notes.map((item) => item.id)).toEqual([noted.id])
    expect(await openOf(of, wrong.id)).toBe(18_600)

    // Opened anew, the dialog takes it.
    await take({ version: await read() }).expect(201)
    expect((await book(of)).notes).toEqual([])
  })

  it.each([
    ['a customer', 'plain'],
    ['a customer restricted on a request for deletion', 'restricted'],
    ['a customer marked deleted', 'deleted'],
    ['a customer paid back part of the credit', 'refunded'],
  ] as const)(
    'stays where it is when a final invoice of %s that takes its credit off is cancelled, recorded again as credit',
    async (_, kind) => {
      const of = await business(`Elektro Fünfzehn ${kind} GmbH`)
      const progress = await invoice(of, 'progress_invoice')
      // For the refunds, long enough ago to be no neighbour of the cancellation.
      const paidOn = kind === 'refunded' ? addDays(today, -12) : yesterday
      const noted = await note(of, 'jonas', 30_000, `${paidOn}T13:10:00.000Z`)

      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)

      const { rows } = await admin.query<{ payment_id: string }>(
        'select payment_id from cash_entries where note_id = $1',
        [noted.id],
      )
      const paymentId = rows[0]?.payment_id ?? ''

      // The credit pays the progress invoice, the final invoice takes it off,
      // and the rest of the credit goes to the final invoice.
      await http()
        .post(`/payments/${paymentId}/set-offs`)
        .set('x-test-identity', of.office)
        .send({ documentId: progress.id, amountCents: 18_600, on: today })
        .expect(201)

      const final = (
        await http()
          .post(`/documents/${progress.id}/successors`)
          .set('x-test-identity', of.office)
          .send({ kind: 'final_invoice' })
          .expect(201)
      ).body as { id: string }

      await http()
        .patch(`/documents/${final.id}`)
        .set('x-test-identity', of.office)
        .send({ serviceFrom: twoDaysAgo, serviceUntil: twoDaysAgo })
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
        .send({ received: { [progress.number]: 18_600 } })
        .expect(201)
      await http()
        .post(`/payments/${paymentId}/set-offs`)
        .set('x-test-identity', of.office)
        .send({ documentId: final.id, amountCents: 5_000, on: today })
        .expect(201)

      // The rest of the credit paid back, in three: that money left the bank,
      // and its statement says so of two by now.
      const atTheBank = async () =>
        (
          (await http().get('/bank?show=all').set('x-test-identity', of.owner).expect(200))
            .body as {
            transactions: {
              id: string
              purpose: string
              amountCents: number
              openCents: number
              links: { kind: string }[]
              proposals: {
                kind: string
                reason: string
                recorded: { kind: string; ids: string[] }
              }[]
            }[]
          }
        ).transactions.toSorted((left, right) => left.amountCents - right.amountCents)

      const statement = (entries: readonly CamtEntry[]) =>
        http()
          .post('/bank/statements')
          .set('x-test-identity', of.owner)
          .set('content-type', 'application/octet-stream')
          .set('x-file-name', 'auszug.xml')
          .send(Buffer.from(camtStatement('DE02120300000000202051', entries)))
          .expect(201)

      if (kind === 'refunded') {
        const refunds: string[] = []

        for (const amountCents of [4_000, 1_400, 1_000]) {
          const { body } = await http()
            .post(`/payments/${paymentId}/refunds`)
            .set('x-test-identity', of.office)
            .send({ amountCents, on: today })
            .expect(201)

          refunds.push((body as { id: string }).id)
        }

        await statement([
          { on: today, cents: -4_000, purpose: 'Rückzahlung eins' },
          { on: today, cents: -1_400, purpose: 'Rückzahlung zwei' },
        ])

        for (const [index, { id }] of (await atTheBank()).entries()) {
          await http()
            .post(`/bank/transactions/${id}/links`)
            .set('x-test-identity', of.owner)
            .send({ kind: 'refund', ids: [refunds[index]] })
            .expect(204)
        }
      }

      // The money went to the bank since: the cash holds nothing.
      await write(of, { kind: 'to_bank', on: today, amountCents: 30_000, text: 'Einzahlung' })

      // Restricted, the customer gets no new credit; the money recorded again
      // is not new (#1169).
      if (kind === 'restricted') {
        // As the office records it: the database takes its author from the connection.
        const office = await admin.connect()

        try {
          await office.query('begin')
          await office.query("select set_config('app.user_id', 'jonas', true)")
          await office.query(
            `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
             values ($1, $2, $3, 'letter', 'restricted', now(), $3, 'jonas')`,
            [of.id, of.customerId, today],
          )
          await office.query('commit')
        } finally {
          office.release()
        }
      }

      // Marked deleted at the desk, its documents stay: the money taken and
      // recorded again is no new credit either.
      if (kind === 'deleted') {
        const removed = await http()
          .delete(`/customers/${of.customerId}`)
          .set('x-test-identity', of.office)

        expect(removed.status).toBeLessThan(300)
      }

      const asked = await http()
        .post(`/documents/${final.id}/cancellation`)
        .set('x-test-identity', of.office)
        .send({})
        .expect(409)

      expect((asked.body as { message: string }).message).toContain(
        'Barzahlung erfasst das Storno selbst neu',
      )

      const { reversing, credits } = asked.body as {
        reversing: string[]
        credits: Record<string, number>
      }

      expect(reversing).toEqual([paymentId])

      await http()
        .post(`/documents/${final.id}/cancellation`)
        .set('x-test-identity', of.office)
        .send({ reversing, credits })
        .expect(201)

      const after = await book(of)

      // A cancellation moves no cash: the payment is recorded again as the
      // customer's credit, with a new line before the reversal of the old one,
      // and the note stays taken.
      expect(after.lines.map((line) => [line.kind, line.amountCents, line.balanceCents])).toEqual([
        ['handover', 30_000, 30_000],
        ['to_bank', -30_000, 0],
        ['handover', 30_000, 30_000],
        ['reversal', -30_000, 0],
      ])
      expect(after.notes).toEqual([])

      // For a restricted customer no line names his invoice, by its number or
      // in its text; for every other the new line names the final invoice (#1289).
      const { rows: numbered } = await admin.query<{ number: string }>(
        'select number from documents where id = $1',
        [final.id],
      )
      const finalNumber = numbered[0]?.number ?? ''

      expect(finalNumber).not.toBe('')

      const named = after.lines.filter(
        (line) => line.invoiceNumber !== null || line.text.includes(finalNumber),
      )

      if (kind === 'restricted') {
        expect(named).toEqual([])
      }

      expect(after.lines[2]?.text).toBe(
        kind === 'restricted'
          ? 'neu erfasst als Guthaben, Schlussrechnung storniert'
          : `neu erfasst als Guthaben, Schlussrechnung ${finalNumber} storniert`,
      )
      expect(await balanceOf(of, '1000')).toBe(0)
      // What is left on money in transit is the deposit on its way to the bank.
      expect(await balanceOf(of, '1360')).toBe(30_000)

      // The credit of the payment in its place: all of it, less what was paid
      // back, which stays paid back; the bank keeps the refund.
      const { rows: credit } = await admin.query<{ cents: string }>(
        `select sum(p.amount_cents - coalesce((
                  select sum(case when a.kind = 'release' then -a.amount_cents else a.amount_cents end)
                    from payment_allocations a where a.payment_id = p.id), 0))::text as cents
           from payments p
          where p.tenant_id = $1 and p.reversed_at is null`,
        [of.id],
      )

      expect(Number(credit[0]?.cents)).toBe(kind === 'refunded' ? 23_600 : 30_000)

      // It left the bank once: open again, it would be booked a second time by hand.
      if (kind === 'refunded') {
        expect(await atTheBank()).toMatchObject([
          { amountCents: -4_000, openCents: 0, links: [{ kind: 'refund' }] },
          { amountCents: -1_400, openCents: 0, links: [{ kind: 'refund' }] },
        ])

        // The statement with the third comes in after the cancellation, which
        // recorded the refund anew on its own day.
        await statement([
          { on: addDays(today, -7), cents: -1_000, purpose: 'Rückzahlung drei' },
          // Before the customer paid at all.
          { on: addDays(today, -13), cents: -1_000, purpose: 'Etwas anderes' },
        ])

        const late = (await atTheBank()).filter((each) => each.amountCents === -1_000)

        expect(
          Object.fromEntries(
            late.map((each) => [each.purpose, each.proposals.map(({ reason }) => reason)]),
          ),
        ).toEqual({
          'Etwas anderes': [],
          'Rückzahlung drei': [
            'Schon gebucht, durch ein Storno neu erfasst, nur der Betrag passt, bitte prüfen',
          ],
        })

        const found = late.find((each) => each.proposals.length > 0)

        await http()
          .post(`/bank/transactions/${found?.id ?? ''}/links`)
          .set('x-test-identity', of.owner)
          .send({ kind: 'refund', ids: found?.proposals[0]?.recorded.ids })
          .expect(204)

        expect(
          Object.fromEntries(
            (await atTheBank())
              .filter((each) => each.amountCents === -1_000)
              .map((each) => [
                each.purpose,
                [each.openCents, each.links.map(({ kind: of }) => of)],
              ]),
          ),
        ).toEqual({
          'Etwas anderes': [-1_000, []],
          'Rückzahlung drei': [0, ['refund']],
        })
      }

      // The payment in its place came in when the customer paid, which a
      // discount asks about later, and is booked today, with the reversal.
      const { rows: again } = await admin.query<{ received_on: string; booked_on: string }>(
        `select p.received_on::text, e.booked_on::text
           from payments p join journal_entries e on e.payment_id = p.id and e.allocation_id is null
          where p.tenant_id = $1 and p.reversed_at is null and e.kind = 'regular'`,
        [of.id],
      )

      expect(again).toEqual([{ received_on: paidOn, booked_on: today }])

      // Its credit goes nowhere before the day it is booked from: set off on
      // the day it came in on, the set-off would stand before it.
      if (kind === 'plain') {
        const { rows: replacing } = await admin.query<{ id: string }>(
          'select id from payments where tenant_id = $1 and reversed_at is null',
          [of.id],
        )
        const other = await invoice(of)
        const early = await http()
          .post(`/payments/${replacing[0]?.id ?? ''}/set-offs`)
          .set('x-test-identity', of.office)
          .send({ documentId: other.id, amountCents: 5_000, on: yesterday })
          .expect(422)

        expect((early.body as { message: string }).message).toContain('erst ab dem')

        await http()
          .post(`/payments/${replacing[0]?.id ?? ''}/set-offs`)
          .set('x-test-identity', of.office)
          .send({ documentId: other.id, amountCents: 5_000, on: today })
          .expect(201)

        // Paid back alike: not before the day it is booked from.
        const refundEarly = await http()
          .post(`/payments/${replacing[0]?.id ?? ''}/refunds`)
          .set('x-test-identity', of.office)
          .send({ amountCents: 1_000, on: yesterday })
          .expect(422)

        expect((refundEarly.body as { message: string }).message).toContain('erst ab dem')

        await http()
          .post(`/payments/${replacing[0]?.id ?? ''}/refunds`)
          .set('x-test-identity', of.office)
          .send({ amountCents: 1_000, on: today })
          .expect(201)
      }
      // The refund carried over, and for the plain case the 10,00 € paid back above.
      expect(await balanceOf(of, '1200')).toBe(
        kind === 'refunded' ? -6_400 : kind === 'plain' ? -1_000 : 0,
      )

      // The progress invoice asks again for what the payment had paid on it;
      // the open items show no invoice of a restricted or deleted customer.
      if (kind === 'plain' || kind === 'refunded') {
        expect(await openOf(of, progress.id)).toBe(18_600)
      }
    },
  )

  it('is refused with a day ahead of today, and on a job that is gone', async () => {
    const of = await business('Elektro Achtzehn GmbH')
    const ahead = await note(
      of,
      'jonas',
      1_000,
      `${addDays(today, 1)}T09:00:00.000Z`,
      new Date().toISOString(),
      400,
    )

    expect(ahead.receipt).toBeUndefined()

    await admin.query(`update jobs set deleted_at = now() where id = $1`, [of.jobId])

    const gone = await note(of, 'jonas', 1_000)

    expect(gone.receipt?.outcome).not.toBe('applied')
    expect((await book(of)).notes).toEqual([])
  })

  it.each([['marked deleted'], ['restricted on a request for deletion']] as const)(
    'is taken without an invoice for a customer %s since, as credit',
    async (state) => {
      const of = await business(`Elektro Zwanzig ${state.slice(0, 6)} GmbH`)

      if (state === 'marked deleted') {
        // Deleted at the desk while no note was open; the note comes after.
        const removed = await http()
          .delete(`/customers/${of.customerId}`)
          .set('x-test-identity', of.office)

        expect(removed.status).toBeLessThan(300)
      }

      const noted = await note(of, 'jonas', 2_500)

      expect(noted.receipt?.outcome).toBe('applied')

      if (state === 'restricted on a request for deletion') {
        const office = await admin.connect()

        try {
          await office.query('begin')
          await office.query("select set_config('app.user_id', 'jonas', true)")
          await office.query(
            `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
             values ($1, $2, $3, 'letter', 'restricted', now(), $3, 'jonas')`,
            [of.id, of.customerId, today],
          )
          await office.query('commit')
        } finally {
          office.release()
        }
      }

      // The money is in hand: it is booked, and the credit is only paid back.
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)

      const { rows } = await admin.query<{ amount_cents: string }>(
        'select amount_cents from payments where tenant_id = $1 and reversed_at is null',
        [of.id],
      )

      expect(rows.map((row) => Number(row.amount_cents))).toEqual([2_500])
      expect((await book(of)).notes).toEqual([])
    },
  )

  /** What the payments of a business put on each invoice, and what they took in all. */
  async function spreadOf(of: Business) {
    const { rows } = await admin.query<{ document_id: string | null; amount_cents: string }>(
      `select a.document_id, a.amount_cents from payment_allocations a
         join payments p on p.id = a.payment_id
        where p.tenant_id = $1 and p.reversed_at is null and a.kind = 'invoice'`,
      [of.id],
    )
    const paid = await admin.query<{ amount_cents: string }>(
      'select amount_cents from payments where tenant_id = $1 and reversed_at is null',
      [of.id],
    )

    return {
      onInvoices: rows.map((row) => [row.document_id, Number(row.amount_cents)]),
      paid: paid.rows.map((row) => Number(row.amount_cents)),
    }
  }

  it('is taken onto an open invoice of a customer restricted since, the rest as credit (#1289)', async () => {
    const of = await business('Elektro Einundzwanzig GmbH')
    const open = await invoice(of)
    const noted = await note(of, 'jonas', 25_000)

    expect(noted.receipt?.outcome).toBe('applied')

    // An invoice of somebody else, which the note of this one does not show.
    const neighbour = await http()
      .post('/customers')
      .set('x-test-identity', of.office)
      .send({ kind: 'private', name: 'Familie Nachbar', ...invoiceable })
      .expect(201)
    const neighbourId = (neighbour.body as { id: string }).id
    const nextDoor = await http()
      .post('/jobs')
      .set('x-test-identity', of.office)
      .send({ customerId: neighbourId, kind: 'project', designation: 'Zählerschrank' })
      .expect(201)
    const theirs = await invoice({
      ...of,
      customerId: neighbourId,
      jobId: (nextDoor.body as { id: string }).id,
    })

    await restrict(of)

    // No list shows his invoices, the dialog of the note does.
    const everywhere = await http()
      .get('/payments/open-items')
      .set('x-test-identity', of.office)
      .expect(200)

    expect(
      (everywhere.body as { invoices: { documentId: string }[] }).invoices.map(
        (item) => item.documentId,
      ),
    ).toEqual([theirs.id])

    const listed = await http()
      .get(`/cash-notes/${noted.id}/invoices`)
      .set('x-test-identity', of.office)
      .expect(200)
    const body = listed.body as {
      restricted: boolean
      invoices: { documentId: string; openCents: number }[]
    }

    expect(body.restricted).toBe(true)
    expect(body.invoices.map((item) => [item.documentId, item.openCents])).toEqual([
      [open.id, 18_600],
    ])

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: open.id, on: today, version: 1 })
      .expect(201)

    expect(await spreadOf(of)).toEqual({ onInvoices: [[open.id, 18_600]], paid: [25_000] })

    const credited = await http()
      .get(`/payments/open-items?customerId=${of.customerId}`)
      .set('x-test-identity', of.office)
      .expect(200)

    expect(
      (credited.body as { credits: { creditCents: number; restricted: boolean }[] }).credits.map(
        (credit) => [credit.creditCents, credit.restricted],
      ),
    ).toEqual([[6_400, true]])

    // The line stands in the book, without the number of his invoice.
    const after = await book(of)

    expect(after.notes).toEqual([])
    expect(after.lines.map((line) => [line.kind, line.amountCents, line.invoiceNumber])).toEqual([
      ['handover', 25_000, null],
    ])
    expect(after.lines[0]?.text).not.toContain(open.number)
  })

  it('refuses a note that is more than the invoice still asks of a customer not restricted', async () => {
    const of = await business('Elektro Zweiundzwanzig GmbH')
    const open = await invoice(of)
    const noted = await note(of, 'jonas', 20_000)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: open.id, on: today, version: 1 })
      .expect(422)

    expect(await spreadOf(of)).toEqual({ onInvoices: [], paid: [] })
    expect((await book(of)).notes.map((item) => item.id)).toEqual([noted.id])
  })

  it('keeps a refund when the line of its payment is reversed, as a claim a credit covers (#1318)', async () => {
    const of = await business('Elektro Vierundzwanzig GmbH')
    const noted = await note(of, 'jonas', 5_000)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)

    const { rows } = await admin.query<{ id: string }>(
      'select id from payments where tenant_id = $1 and reversed_at is null',
      [of.id],
    )
    const reversed = rows[0]?.id ?? ''

    await http()
      .post(`/payments/${reversed}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)

    const [line] = (await book(of)).lines

    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    // The money left the bank, and the customer owes it.
    expect(await balanceOf(of, '1200')).toBe(-2_000)
    expect(await balanceOf(of, '1400')).toBe(2_000)
    expect((await book(of)).notes.map((item) => item.id)).toEqual([noted.id])

    const items = async () =>
      (
        await http()
          .get(`/payments/open-items?customerId=${of.customerId}`)
          .set('x-test-identity', of.office)
          .expect(200)
      ).body as {
        claims: { paymentId: string; refundedCents: number; openCents: number }[]
        credits: { paymentId: string; creditCents: number }[]
      }

    expect((await items()).claims).toEqual([
      expect.objectContaining({ paymentId: reversed, refundedCents: 2_000, openCents: 2_000 }),
    ])

    const listed = await http()
      .get(`/payments?customerId=${of.customerId}`)
      .set('x-test-identity', of.office)
      .expect(200)

    expect(listed.body).toEqual([
      expect.objectContaining({ paymentId: reversed, refundsKept: true }),
    ])

    // He pays it back to the bank, and his credit covers the claim.
    const back = await http()
      .post('/payments')
      .set('x-test-identity', of.office)
      .send({ customerId: of.customerId, receivedOn: yesterday, amountCents: 3_000, shares: [] })
      .expect(201)
    const covering = (back.body as { payment: { id: string } }).payment.id

    for (const [body, sentence] of [
      [{ claimPaymentId: reversed, amountCents: 2_500, on: today }, 'Offen ist noch 20,00'],
      [
        { claimPaymentId: covering, amountCents: 1_000, on: today },
        'Diese Forderung gibt es nicht.',
      ],
      [{ claimPaymentId: reversed, amountCents: 1_000, on: yesterday }, 'nicht vor dem Storno'],
    ] as const) {
      const refused = await http()
        .post(`/payments/${covering}/claim-set-offs`)
        .set('x-test-identity', of.office)
        .send(body)
        .expect(422)

      expect((refused.body as { message: string }).message).toContain(sentence)
    }

    // No more than the credit holds, though the claim asks for it.
    const small = await http()
      .post('/payments')
      .set('x-test-identity', of.office)
      .send({ customerId: of.customerId, receivedOn: today, amountCents: 1_000, shares: [] })
      .expect(201)
    const smallId = (small.body as { payment: { id: string } }).payment.id

    await http()
      .post(`/payments/${smallId}/claim-set-offs`)
      .set('x-test-identity', of.office)
      .send({ claimPaymentId: reversed, amountCents: 1_500, on: today })
      .expect(422)
    expect((await items()).claims.map((claim) => claim.openCents)).toEqual([2_000])
    expect(
      (await items()).credits.find((credit) => credit.paymentId === smallId)?.creditCents,
    ).toBe(1_000)
    await http().post(`/payments/${smallId}/reversal`).set('x-test-identity', of.office).expect(200)

    const key = newId<'payment-allocation'>()

    // Sent again after a lost answer, it is written once; under the same key
    // for another claim, it is refused.
    for (let round = 0; round < 2; round += 1) {
      await http()
        .post(`/payments/${covering}/claim-set-offs`)
        .set('x-test-identity', of.office)
        .send({ claimPaymentId: reversed, amountCents: 2_000, on: today, key })
        .expect(201)
    }

    const elsewhere = await http()
      .post(`/payments/${covering}/claim-set-offs`)
      .set('x-test-identity', of.office)
      .send({ claimPaymentId: covering, amountCents: 2_000, on: today, key })
      .expect(422)

    expect((elsewhere.body as { message: string }).message).toContain('schon etwas anderes erfasst')

    expect((await items()).claims).toEqual([])
    expect((await items()).credits).toEqual([
      expect.objectContaining({ paymentId: covering, creditCents: 1_000 }),
    ])

    // Of a customer deleted since, the credit covering the claim is not
    // reversed: the claim would stand open on him again.
    await admin.query('update customers set deleted_at = now() where id = $1', [of.customerId])

    const kept = await http()
      .post(`/payments/${covering}/reversal`)
      .set('x-test-identity', of.office)
      .send({ creditCents: 1_000 })
      .expect(422)

    expect((kept.body as { message: string }).message).toContain('inzwischen gelöscht')
    await admin.query('update customers set deleted_at = null where id = $1', [of.customerId])

    // The credit reversed, the claim is open again.
    await http()
      .post(`/payments/${covering}/reversal`)
      .set('x-test-identity', of.office)
      .send({ creditCents: 1_000 })
      .expect(200)

    expect((await items()).claims).toEqual([expect.objectContaining({ openCents: 2_000 })])

    // Owed to the business, it holds his deletion up.
    const asked = await http()
      .post('/privacy/requests')
      .set('x-test-identity', as(of.id, 'owner'))
      .send({ customerId: of.customerId, receivedOn: today, channel: 'email' })
      .expect(201)

    expect((asked.body as { holds: { kind: string }[] }).holds.map((hold) => hold.kind)).toContain(
      'open_claim',
    )
  })

  it.each([
    ['under cash accounting, which gave back tax with it', 'cash'],
    ['under accrual accounting, which booked no tax with it', 'accrual'],
    ['issued before the chart, which booked revenue with it', 'unbooked'],
  ] as const)(
    'keeps a refund out of an invoice correction %s, as a claim (#1318, #1319)',
    async (_, way) => {
      const of = await business(`Elektro Siebenundzwanzig ${way} GmbH`)
      const cash = way !== 'accrual'

      if (way === 'cash') {
        await http()
          .post('/settings/parameters')
          .set('x-test-identity', as(of.id, 'owner'))
          .send({ key: 'cash_accounting.permitted', from: '2026-01-01', value: 1 })
          .expect(201)
        await http()
          .post('/settings/parameters')
          .set('x-test-identity', as(of.id, 'owner'))
          .send({ key: 'vat_return.months', from: '2026-01-01', value: 1 })
          .expect(201)
      }

      // Issued before the business chose its chart, a progress invoice has no
      // booking, and its payment books revenue rather than receivables; as a
      // small business, with no tax beside it.
      if (way === 'unbooked') {
        await http()
          .post('/settings/parameters')
          .set('x-test-identity', as(of.id, 'owner'))
          .send({ key: 'small_business.claimed', from: '2026-01-01', value: 1 })
          .expect(201)
        await admin.query(
          `begin; set local session_replication_role = replica;
           delete from chart_choices where tenant_id = '${of.id}'; commit;`,
        )
      }

      const open = await invoice(of, way === 'unbooked' ? 'progress_invoice' : 'final_invoice')

      if (way === 'unbooked') {
        await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
          of.id,
          'skr03',
        ])
      }

      const noted = await note(of, 'jonas', way === 'unbooked' ? 15_630 : 18_600)

      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: open.id, on: today, version: 1 })
        .expect(201)

      const correction = await http()
        .post(`/documents/${open.id}/corrections`)
        .set('x-test-identity', of.office)
        .expect(201)
      const correctionId = (correction.body as { id: string }).id

      await http()
        .post(`/documents/${correctionId}/lines`)
        .set('x-test-identity', of.office)
        .send({
          designation: 'Nachlass',
          quantityMilli: 1000,
          unit: 'flat_rate',
          unitPriceCents: -5_000,
        })
        .expect(201)
      await http()
        .post(`/documents/${correctionId}/issue`)
        .set('x-test-identity', of.office)
        .expect(201)

      const { rows } = await admin.query<{ id: string }>(
        'select id from payments where tenant_id = $1 and reversed_at is null',
        [of.id],
      )

      await http()
        .post(`/payments/${rows[0]?.id ?? ''}/refunds`)
        .set('x-test-identity', of.office)
        .send({ amountCents: 1_000, on: today })
        .expect(201)

      const [line] = (await book(of)).lines

      await http()
        .post(`/cash-book/${line?.id ?? ''}/reversal`)
        .set('x-test-identity', of.office)
        .expect(201)

      const items = await http()
        .get(`/payments/open-items?customerId=${of.customerId}`)
        .set('x-test-identity', of.office)
        .expect(200)

      expect((items.body as { claims: { openCents: number }[] }).claims).toEqual([
        expect.objectContaining({ openCents: 1_000 }),
      ])

      // Of the money nothing is left but what left the bank and is owed for it:
      // no tax and no revenue, which the reversal took back with the rest.
      const { rows: left } = await admin.query<{ account: string; cents: string }>(
        `select l.account, sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end) as cents
           from journal_lines l join journal_entries e on e.id = l.entry_id
          where e.tenant_id = $1 and e.payment_id is not null
          group by l.account
         having sum(case l.side when 'debit' then l.amount_cents else -l.amount_cents end) <> 0
          order by l.account`,
        [of.id],
      )

      expect(left.map((each) => [each.account, Number(each.cents)])).toEqual([
        ['1200', -1_000],
        ['1400', 1_000],
      ])

      // Booked anew only where the refund had booked more than itself.
      const { rows: claims } = await admin.query<{ booked: boolean }>(
        `select e.booked_on = (select r.booked_on from journal_entries r
                                join journal_entries o on o.id = r.reverses_id
                               where o.allocation_id = e.allocation_id) as booked
           from journal_entries e where e.tenant_id = $1 and e.kind = 'claim'`,
        [of.id],
      )

      expect(claims).toEqual(cash ? [{ booked: true }] : [])

      const months = [...new Set([twoDaysAgo, yesterday, today].map((day) => day.slice(0, 7)))]

      // The form of a new year is out only in its first days, and without one
      // there are no figures. The journal above says the same of every year.
      if (way === 'cash' && months.every((month) => vatFormOf(Number(month.slice(0, 4))))) {
        // Nothing due of what came and went, neither a tax nor what it is on.
        const due = await Promise.all(
          months.map(async (month) => {
            const answer = await http()
              .get(`/vat-returns/${month}`)
              .set('x-test-identity', as(of.id, 'owner'))
              .expect(200)
            const { figures } = answer.body as {
              figures: { payableCents: number; lines: { baseEuros: number | null }[] }
            }

            return [
              figures.payableCents,
              figures.lines.reduce((sum, each) => sum + (each.baseEuros ?? 0), 0),
            ] as const
          }),
        )

        expect(due.reduce((sum, [payable]) => sum + payable, 0)).toBe(0)
        expect(due.reduce((sum, [, base]) => sum + base, 0)).toBe(0)
      }
    },
  )

  it('opens no claim it could not cover, and keeps a customer who owes one (#1318)', async () => {
    const of = await business('Elektro Achtundzwanzig GmbH')

    async function takenAndPaidBack(amountCents: number, backCents: number) {
      const noted = await note(of, 'jonas', amountCents)
      const taken = await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)
      const line = taken.body as { id: string; paymentId: string }

      await http()
        .post(`/payments/${line.paymentId}/refunds`)
        .set('x-test-identity', of.office)
        .send({ amountCents: backCents, on: today })
        .expect(201)

      return { note: noted.id, line: line.id, payment: line.paymentId }
    }

    const owed = await takenAndPaidBack(5_000, 2_000)

    await http()
      .post(`/cash-book/${owed.line}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    // Whether the refund stays is said by the reversal, once.
    await expect(
      admin.query('update payments set refunds_kept = false where id = $1', [owed.payment]),
    ).rejects.toThrow(/sagt das Storno/)

    // With the note removed by its author, only the claim holds him.
    await http()
      .delete(`/cash-notes/${owed.note}`)
      .set('x-test-identity', person(of.id, 'jonas', 'technician'))
      .expect(204)

    const held = await http()
      .delete(`/customers/${of.customerId}`)
      .set('x-test-identity', of.office)
      .expect(409)

    expect((held.body as { message: string }).message).toContain('Forderung')

    // Paid back in full and then deleted, a reversal of its line would open a
    // claim on him that nothing could cover.
    const late = await takenAndPaidBack(3_000, 3_000)

    // Nor is it set on a payment that is not reversed.
    await expect(
      admin.query('update payments set refunds_kept = true where id = $1', [late.payment]),
    ).rejects.toThrow(/sagt das Storno/)

    await admin.query('update customers set deleted_at = now() where id = $1', [of.customerId])

    const refused = await http()
      .post(`/cash-book/${late.line}/reversal`)
      .set('x-test-identity', of.office)
      .expect(422)

    expect((refused.body as { message: string }).message).toContain('inzwischen gelöscht')

    // Marked deleted, he takes no new credit: what he pays covers the claim
    // and no more.
    const beyond = await http()
      .post(`/payments/${owed.payment}/repayments`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_500, receivedOn: today, key: newId<'payment'>() })
      .expect(422)

    expect((beyond.body as { message: string }).message).toContain('kein neues Guthaben')
    await http()
      .post(`/payments/${owed.payment}/repayments`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, receivedOn: today, key: newId<'payment'>() })
      .expect(201)

    const { rows: covered } = await admin.query<{ amount_cents: number }>(
      "select amount_cents from payment_allocations where kind = 'claim' and claim_payment_id = $1",
      [owed.payment],
    )

    expect(covered).toEqual([{ amount_cents: 2_000 }])
  })

  it('covers a claim with money that came back before the line was reversed (#1318)', async () => {
    const of = await business('Elektro Siebenunddreißig GmbH')
    const noted = await note(of, 'jonas', 5_000)
    const line = (
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: yesterday, version: 1 })
        .expect(201)
    ).body as { id: string; paymentId: string }

    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: yesterday })
      .expect(201)
    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const repaid = await http()
      .post(`/payments/${line.paymentId}/repayments`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, receivedOn: yesterday, key: newId<'payment'>() })
      .expect(201)

    // In on its own day, and on the claim from the day there is one.
    expect(repaid.body).toMatchObject({
      payment: { receivedOn: yesterday },
      allocations: [{ kind: 'claim', amountCents: 2_000, allocatedOn: today }],
    })
  })

  it('waits for the customer being marked deleted, and then gives him no credit at a covered claim (#1318)', async () => {
    const of = await business('Elektro Vierunddreißig GmbH')
    const noted = await note(of, 'jonas', 5_000)
    const line = (
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)
    ).body as { id: string; paymentId: string }
    const repay = (amountCents: number) =>
      http()
        .post(`/payments/${line.paymentId}/repayments`)
        .set('x-test-identity', of.office)
        .send({ amountCents, receivedOn: today, key: newId<'payment'>() })

    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)
    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)
    await repay(2_000).expect(201)

    // Covered, the claim holds him no more: he is marked deleted while money
    // comes in for it once again.
    const deleting = heldOpen(database, of.id, (tx) =>
      tx.execute(sql`update customers set deleted_at = now() where id = ${of.customerId}`),
    )

    await deleting.open

    const paying = Promise.resolve(repay(2_500))

    try {
      await untilWaiting(admin, paying)
    } finally {
      deleting.release()
    }

    await deleting.done

    const answer = await paying

    expect(answer.status).toBe(422)
    expect((answer.body as { message: string }).message).toContain('kein neues Guthaben')
  })

  /** Cash taken as credit, 20,00 € of it paid back: its line, whose reversal opens a claim. */
  async function paidBack(of: Business): Promise<{ id: string; paymentId: string }> {
    const noted = await note(of, 'jonas', 5_000)
    const line = (
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)
    ).body as { id: string; paymentId: string }

    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)

    return line
  }

  /** Waits until so many sessions of the database wait for a lock, three seconds at most. */
  async function untilSoManyWait(count: number): Promise<void> {
    const deadline = Date.now() + 3_000
    let waiting = 0

    while (waiting < count && Date.now() < deadline) {
      const { rows } = await admin.query<{ waiting: number }>(
        "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
      )

      waiting = rows[0]?.waiting ?? 0
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    expect(waiting).toBeGreaterThanOrEqual(count)
  }

  it('waits for the customer being marked deleted before it reverses his line, and then opens no claim on him (#1320)', async () => {
    const of = await business('Elektro Achtunddreißig GmbH')
    const line = await paidBack(of)
    const deleting = heldOpen(database, of.id, (tx) =>
      tx.execute(sql`update customers set deleted_at = now() where id = ${of.customerId}`),
    )

    await deleting.open

    const reversing = Promise.resolve(
      http().post(`/cash-book/${line.id}/reversal`).set('x-test-identity', of.office),
    )

    try {
      await untilWaiting(admin, reversing)
    } finally {
      deleting.release()
    }

    await deleting.done

    const answer = await reversing

    expect(answer.status).toBe(422)
    expect((answer.body as { message: string }).message).toContain('inzwischen gelöscht')
  })

  it('covers a claim once with two credits set off against it at the same moment (#1318)', async () => {
    const of = await business('Elektro Neununddreißig GmbH')
    const line = await paidBack(of)

    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const credits: string[] = []

    for (let count = 0; count < 2; count += 1) {
      const paid = await http()
        .post('/payments')
        .set('x-test-identity', of.office)
        .send({ customerId: of.customerId, receivedOn: today, amountCents: 2_000, shares: [] })
        .expect(201)

      credits.push((paid.body as { payment: { id: string } }).payment.id)
    }

    // Something else of the business is being written: both have asked what is
    // open by the time one of them writes, unless the claim is locked.
    const writing = heldOpen(database, of.id, (tx) =>
      tx.execute(sql`update jobs set designation = 'Wallbox' where id = ${of.jobId}`),
    )

    await writing.open

    const both = credits.map((credit) =>
      Promise.resolve(
        http()
          .post(`/payments/${credit}/claim-set-offs`)
          .set('x-test-identity', of.office)
          .send({ claimPaymentId: line.paymentId, amountCents: 1_500, on: today }),
      ),
    )

    try {
      await untilSoManyWait(2)
    } finally {
      writing.release()
    }

    await writing.done

    const answers = await Promise.all(both)
    const { rows } = await admin.query<{ covered: number }>(
      "select coalesce(sum(amount_cents), 0)::int as covered from payment_allocations where kind = 'claim' and claim_payment_id = $1",
      [line.paymentId],
    )

    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 422])
    expect(rows).toEqual([{ covered: 1_500 }])
  })

  // The claim and the credit both paid the same invoice, whose correction
  // locks the payments on it by their keys.
  it.each([
    ['a correction of their invoice that came first', false],
    ['a correction of their invoice that comes after', true],
  ] as const)('is set off beside %s, without a circle (#1318)', async (_, setOffFirst) => {
    const of = await business(`Elektro Vierzig ${setOffFirst ? 'vor' : 'nach'} GmbH`)
    const open = await invoice(of)
    const correct = async (cents: number) => {
      const made = await http()
        .post(`/documents/${open.id}/corrections`)
        .set('x-test-identity', of.office)
        .expect(201)
      const id = (made.body as { id: string }).id

      await http()
        .post(`/documents/${id}/lines`)
        .set('x-test-identity', of.office)
        .send({
          designation: 'Nachlass',
          quantityMilli: 1000,
          unit: 'flat_rate',
          unitPriceCents: cents,
        })
        .expect(201)

      return id
    }
    const issue = (id: string) =>
      http().post(`/documents/${id}/issue`).set('x-test-identity', of.office)
    const noted = await note(of, 'jonas', 18_600)
    const line = (
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: open.id, on: today, version: 1 })
        .expect(201)
    ).body as { id: string; paymentId: string }

    await issue(await correct(-5_000)).expect(201)
    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 1_000, on: today })
      .expect(201)
    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const left = await openOf(of, open.id)
    const paid = await http()
      .post('/payments')
      .set('x-test-identity', of.office)
      .send({
        customerId: of.customerId,
        receivedOn: today,
        amountCents: left + 2_000,
        shares: [{ documentId: open.id, amountCents: left }],
      })
      .expect(201)
    const credit = (paid.body as { payment: { id: string } }).payment.id
    const second = await correct(-1_000)
    const holding = heldOpen(database, of.id, (tx) =>
      tx.execute(sql`select 1 from payments where id = ${credit} for no key update`),
    )

    await holding.open

    const setOff = () =>
      Promise.resolve(
        http()
          .post(`/payments/${credit}/claim-set-offs`)
          .set('x-test-identity', of.office)
          .send({ claimPaymentId: line.paymentId, amountCents: 1_000, on: today }),
      )
    const correction = () => Promise.resolve(issue(second))
    const sent: Promise<{ status: number }>[] = []

    try {
      sent.push(setOffFirst ? setOff() : correction())
      await untilSoManyWait(1)
      sent.push(setOffFirst ? correction() : setOff())
      await untilSoManyWait(2)
    } finally {
      holding.release()
    }

    await holding.done
    expect((await Promise.all(sent)).map((answer) => answer.status)).toEqual([201, 201])
  })

  it('is paid back at the claim, covering it at once, also by a restricted customer (#1318)', async () => {
    const of = await business('Elektro Neunundzwanzig GmbH')
    const noted = await note(of, 'jonas', 5_000)
    const taken = await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)
    const line = taken.body as { id: string; paymentId: string }

    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)
    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)
    await restrict(of)

    const count = async () =>
      Number(
        (
          await admin.query<{ n: string }>(
            'select count(*) as n from payments where tenant_id = $1',
            [of.id],
          )
        ).rows[0]?.n,
      )
    const before = await count()

    const key = newId<'payment'>()

    // More than he owes: the claim is covered, the rest is his credit, only
    // paid back to him. Sent again under the same key, it is recorded once,
    // and the answer is the payment of the first time with what it covers.
    const answers: {
      payment: { id: string }
      allocations: { kind: string; amountCents: number }[]
    }[] = []

    for (let round = 0; round < 2; round += 1) {
      answers.push(
        (
          await http()
            .post(`/payments/${line.paymentId}/repayments`)
            .set('x-test-identity', of.office)
            .send({ amountCents: 2_500, receivedOn: today, key })
            .expect(201)
        ).body as (typeof answers)[number],
      )
    }

    expect(await count()).toBe(before + 1)
    expect(answers[1]?.payment.id).toBe(answers[0]?.payment.id)
    expect(
      answers.map((answer) => answer.allocations.map((part) => [part.kind, part.amountCents])),
    ).toEqual([[['claim', 2_000]], [['claim', 2_000]]])

    const items = (
      await http()
        .get(`/payments/open-items?customerId=${of.customerId}`)
        .set('x-test-identity', of.office)
        .expect(200)
    ).body as { claims: unknown[]; credits: { creditCents: number; restricted: boolean }[] }

    expect(items.claims).toEqual([])
    expect(items.credits.map((credit) => [credit.creditCents, credit.restricted])).toEqual([
      [500, true],
    ])
    expect(await balanceOf(of, '1200')).toBe(500)

    // Paid once more, with the claim covered: all of it is his credit.
    await http()
      .post(`/payments/${line.paymentId}/repayments`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 1_000, receivedOn: today, key: newId<'payment'>() })
      .expect(201)

    const after = (
      await http()
        .get(`/payments/open-items?customerId=${of.customerId}`)
        .set('x-test-identity', of.office)
        .expect(200)
    ).body as { credits: { creditCents: number }[] }

    expect(after.credits.map((credit) => credit.creditCents)).toEqual([500, 1_000])
  })

  it('does not work a repayment out anew when it is sent again after the claim opened again (#1318)', async () => {
    const of = await business('Elektro Einunddreißig GmbH')
    const noted = await note(of, 'jonas', 5_000)
    const line = (
      await http()
        .post(`/cash-notes/${noted.id}/taking`)
        .set('x-test-identity', of.office)
        .send({ documentId: null, on: today, version: 1 })
        .expect(201)
    ).body as { id: string; paymentId: string }

    await http()
      .post(`/payments/${line.paymentId}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)
    await http()
      .post(`/cash-book/${line.id}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    // A credit of his covers the claim; then he pays it back as well, and all
    // of that is credit.
    const covering = (
      (
        await http()
          .post('/payments')
          .set('x-test-identity', of.office)
          .send({ customerId: of.customerId, receivedOn: today, amountCents: 2_000, shares: [] })
          .expect(201)
      ).body as { payment: { id: string } }
    ).payment.id

    await http()
      .post(`/payments/${covering}/claim-set-offs`)
      .set('x-test-identity', of.office)
      .send({ claimPaymentId: line.paymentId, amountCents: 2_000, on: today })
      .expect(201)

    const key = newId<'payment'>()
    const send = () =>
      http()
        .post(`/payments/${line.paymentId}/repayments`)
        .set('x-test-identity', of.office)
        .send({ amountCents: 2_500, receivedOn: today, key })
        .expect(201)

    await send()

    // The covering credit reversed, the claim is open again; the repayment
    // sent again stays all credit.
    await http()
      .post(`/payments/${covering}/reversal`)
      .set('x-test-identity', of.office)
      .send({ creditCents: 0 })
      .expect(200)
    await send()

    const items = (
      await http()
        .get(`/payments/open-items?customerId=${of.customerId}`)
        .set('x-test-identity', of.office)
        .expect(200)
    ).body as { claims: { openCents: number }[]; credits: { creditCents: number }[] }

    expect(items.claims.map((claim) => claim.openCents)).toEqual([2_000])
    expect(items.credits.map((credit) => credit.creditCents)).toEqual([2_500])
  })

  it.each([
    ['', false],
    [', also of a customer marked deleted since', true],
  ] as const)(
    'keeps a claim covered when a final invoice that took off the cash covering it is cancelled%s (#1318)',
    async (_, deleted) => {
      const of = await business(`Elektro Dreißig ${deleted ? 'gelöscht' : ''} GmbH`)

      // A claim of 20,00 €: cash taken as credit, paid back, its line reversed.
      const owed = await note(of, 'mia', 2_000)
      const owedLine = (
        await http()
          .post(`/cash-notes/${owed.id}/taking`)
          .set('x-test-identity', of.office)
          .send({ documentId: null, on: today, version: 1 })
          .expect(201)
      ).body as { id: string; paymentId: string }

      await http()
        .post(`/payments/${owedLine.paymentId}/refunds`)
        .set('x-test-identity', of.office)
        .send({ amountCents: 2_000, on: today })
        .expect(201)
      await http()
        .post(`/cash-book/${owedLine.id}/reversal`)
        .set('x-test-identity', of.office)
        .expect(201)

      // Cash of 300,00 € on a progress invoice, taken off by a final invoice;
      // 20,00 € of its credit covers the claim.
      const progress = await invoice(of, 'progress_invoice')
      const noted = await note(of, 'jonas', 30_000)
      const paymentId = (
        (
          await http()
            .post(`/cash-notes/${noted.id}/taking`)
            .set('x-test-identity', of.office)
            .send({ documentId: null, on: today, version: 1 })
            .expect(201)
        ).body as { paymentId: string }
      ).paymentId

      await http()
        .post(`/payments/${paymentId}/set-offs`)
        .set('x-test-identity', of.office)
        .send({ documentId: progress.id, amountCents: 18_600, on: today })
        .expect(201)

      const final = (
        await http()
          .post(`/documents/${progress.id}/successors`)
          .set('x-test-identity', of.office)
          .send({ kind: 'final_invoice' })
          .expect(201)
      ).body as { id: string }

      await http()
        .patch(`/documents/${final.id}`)
        .set('x-test-identity', of.office)
        .send({ serviceFrom: twoDaysAgo, serviceUntil: twoDaysAgo })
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
        .send({ received: { [progress.number]: 18_600 } })
        .expect(201)
      await http()
        .post(`/payments/${paymentId}/set-offs`)
        .set('x-test-identity', of.office)
        .send({ documentId: final.id, amountCents: 5_000, on: today })
        .expect(201)
      await http()
        .post(`/payments/${paymentId}/claim-set-offs`)
        .set('x-test-identity', of.office)
        .send({ claimPaymentId: owedLine.paymentId, amountCents: 2_000, on: today })
        .expect(201)

      // The claim covered and the note of it gone, nothing holds him.
      if (deleted) {
        await http()
          .delete(`/cash-notes/${owed.id}`)
          .set('x-test-identity', person(of.id, 'mia', 'technician'))
          .expect(204)
        await http()
          .delete(`/customers/${of.customerId}`)
          .set('x-test-identity', of.office)
          .expect(200)
      }

      const asked = await http()
        .post(`/documents/${final.id}/cancellation`)
        .set('x-test-identity', of.office)
        .send({})
        .expect(409)
      const { reversing, credits, claims } = asked.body as {
        reversing: string[]
        credits: Record<string, number>
        claims: Record<string, number>
      }

      // Recorded again, the cash covers its claim again: none opens.
      expect(Object.values(claims)).toEqual([0])
      expect((asked.body as { message: string }).message).toMatch(
        /Die Forderung an den Kunden, die sie mit 20,00.€ deckt, bleibt gedeckt\./,
      )

      const cancel = () =>
        Promise.resolve(
          http()
            .post(`/documents/${final.id}/cancellation`)
            .set('x-test-identity', of.office)
            .send({ reversing, credits }),
        )
      // Whoever records money for the claim holds it: asked to try again,
      // before anything is written, rather than wait for it.
      const recording = heldOpen(database, of.id, (tx) =>
        tx.execute(sql`select 1 from payments where id = ${owedLine.paymentId} for no key update`),
      )

      await recording.open

      const waiting = cancel()

      try {
        const answer = await Promise.race([
          waiting,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
        ])

        expect(answer?.status).toBe(409)
        expect((answer?.body as { message?: string } | undefined)?.message).toContain(
          'noch einmal stornieren',
        )
      } finally {
        recording.release()
        await recording.done
        await waiting
      }

      expect((await cancel()).status).toBe(201)

      // The payment in its place covers the claim as the old one did, and only
      // the rest of it is credit.
      const items = (
        await http()
          .get(`/payments/open-items?customerId=${of.customerId}`)
          .set('x-test-identity', of.office)
          .expect(200)
      ).body as { claims: unknown[]; credits: { paymentId: string; creditCents: number }[] }

      expect(items.claims).toEqual([])
      expect(items.credits.map((credit) => credit.creditCents)).toEqual([28_000])
    },
  )

  it('covers a claim only with a credit of the same customer, in the same business', async () => {
    const of = await business('Elektro Fünfundzwanzig GmbH')
    const noted = await note(of, 'jonas', 5_000)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)

    const { rows } = await admin.query<{ id: string }>(
      'select id from payments where tenant_id = $1 and reversed_at is null',
      [of.id],
    )
    const reversed = rows[0]?.id ?? ''

    await http()
      .post(`/payments/${reversed}/refunds`)
      .set('x-test-identity', of.office)
      .send({ amountCents: 2_000, on: today })
      .expect(201)

    const [line] = (await book(of)).lines

    await http()
      .post(`/cash-book/${line?.id ?? ''}/reversal`)
      .set('x-test-identity', of.office)
      .expect(201)

    const other = await http()
      .post('/customers')
      .set('x-test-identity', of.office)
      .send({ kind: 'private', name: 'Familie Roth' })
      .expect(201)
    const elsewhere = await http()
      .post('/payments')
      .set('x-test-identity', of.office)
      .send({
        customerId: (other.body as { id: string }).id,
        receivedOn: today,
        amountCents: 3_000,
        shares: [],
      })
      .expect(201)
    const refused = await http()
      .post(
        `/payments/${(elsewhere.body as { payment: { id: string } }).payment.id}/claim-set-offs`,
      )
      .set('x-test-identity', of.office)
      .send({ claimPaymentId: reversed, amountCents: 1_000, on: today })
      .expect(422)

    expect((refused.body as { message: string }).message).toContain('anderen Kunden')

    const south = await business('Elektro Süd Sechsundzwanzig GmbH')
    const theirs = await http()
      .post('/payments')
      .set('x-test-identity', south.office)
      .send({ customerId: south.customerId, receivedOn: today, amountCents: 3_000, shares: [] })
      .expect(201)
    const foreign = await http()
      .post(`/payments/${(theirs.body as { payment: { id: string } }).payment.id}/claim-set-offs`)
      .set('x-test-identity', south.office)
      .send({ claimPaymentId: reversed, amountCents: 1_000, on: today })
      .expect(422)

    expect((foreign.body as { message: string }).message).toBe('Diese Forderung gibt es nicht.')
  })

  it('names the invoices of a note only to whoever takes it, and only while it is open', async () => {
    const of = await business('Elektro Dreiundzwanzig GmbH')
    const noted = await note(of, 'jonas', 1_000)

    await http()
      .get(`/cash-notes/${noted.id}/invoices`)
      .set('x-test-identity', person(of.id, 'jonas', 'technician'))
      .expect(403)
    await http()
      .get(`/cash-notes/${noted.id}/invoices`)
      .set('x-test-identity', south.office)
      .expect(422)

    const listed = await http()
      .get(`/cash-notes/${noted.id}/invoices`)
      .set('x-test-identity', of.office)
      .expect(200)

    expect((listed.body as { invoices: unknown[] }).invoices).toHaveLength(0)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)
    await http()
      .get(`/cash-notes/${noted.id}/invoices`)
      .set('x-test-identity', of.office)
      .expect(422)
  })

  it('holds the deletion of the customer up while it is open', async () => {
    const of = await business('Elektro Neunzehn GmbH')
    const noted = await note(of, 'jonas', 1_000)

    expect(noted.receipt?.outcome).toBe('applied')

    const refused = await http()
      .delete(`/customers/${of.customerId}`)
      .set('x-test-identity', of.office)
      .expect(409)

    expect((refused.body as { message: string }).message).toContain('Bargeld')

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)

    const removed = await http()
      .delete(`/customers/${of.customerId}`)
      .set('x-test-identity', of.office)

    expect(removed.status).toBeLessThan(300)
  })

  it('is removed by its author only, and only until the office took the money', async () => {
    const of = await business('Elektro Elf GmbH')
    const first = await note(of, 'jonas', 1_000)
    const second = await note(of, 'jonas', 2_000)

    // Another technician may not.
    const foreign = await http()
      .delete(`/cash-notes/${first.id}`)
      .set('x-test-identity', person(of.id, 'mia', 'technician'))
      .expect(422)

    expect((foreign.body as { message: string }).message).toContain('wer ihn geschrieben hat')

    await http()
      .delete(`/cash-notes/${first.id}`)
      .set('x-test-identity', person(of.id, 'jonas', 'technician'))
      .expect(204)
    await http()
      .post(`/cash-notes/${second.id}/taking`)
      .set('x-test-identity', of.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(201)
    await http()
      .delete(`/cash-notes/${second.id}`)
      .set('x-test-identity', person(of.id, 'jonas', 'technician'))
      .expect(422)

    // The database says the same to whoever bypasses the route.
    await expect(
      database.forTenant(
        { tenantId: of.id, userId: 'jonas', roles: [], rights: [] } as never,
        (tx) => tx.execute(sql`update cash_notes set deleted_at = now() where id = ${second.id}`),
      ),
    ).rejects.toThrow()
    expect((await book(of)).notes).toEqual([])
  })

  it('is not taken by another business', async () => {
    const noted = await note(north, 'jonas', 3_000)

    await http()
      .post(`/cash-notes/${noted.id}/taking`)
      .set('x-test-identity', south.office)
      .send({ documentId: null, on: today, version: 1 })
      .expect(422)
    expect((await book(north)).notes.map((item) => item.id)).toContain(noted.id)
  })
})
