import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addMonths,
  berlinClock,
  roles,
  type TenantId,
  withheldAuditValue,
} from '@opengewerk/domain'
import {
  Database,
  type FileStorage,
  newId,
  type PrintJob,
  type Renderer,
  RendererUnavailableError,
} from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { ApiModule } from './api.module.js'
import { binary } from './test-binary.js'
import { testIdentities as identities } from './test-identity.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'

/**
 * Requests for access (#318, Art. 15 and 20 DSGVO): recorded for a customer,
 * a contact, a lead or somebody of the staff, answered with one ZIP of a PDF,
 * a JSON file and the stored files, and marked answered. Only the owner, and
 * nothing out of another business or about another customer.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId

let admin: Pool
let database: Database
let app: INestApplication

function person(userId: string, roles: string[], tenantId: TenantId = north) {
  return JSON.stringify({ userId, tenantId, roles })
}

const owner = person('lena', ['owner'])
const office = person('bruno', ['office'])
const southOwner = person('sven', ['owner'], south)

const today = berlinClock(new Date()).day

function http() {
  return request(app.getHttpServer())
}

function refusal(answer: { body: unknown }): string {
  return String((answer.body as { message?: string }).message)
}

/** The message of whatever a statement of the application threw, the database's included. */
async function refusedWith(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause

    return String(cause?.message ?? (error as Error).message)
  }

  return 'went through'
}

const uuid = () => newId<'customer'>() as string

/** What the stand-in renderer was given, newest last. */
const printed: PrintJob[] = []
let rendererThere = true

const standIn: Renderer = (job) => {
  if (!rendererThere) {
    return Promise.reject(new RendererUnavailableError('Der Renderer antwortet nicht.'))
  }

  printed.push(job)

  return Promise.resolve(new TextEncoder().encode(`%PDF-1.7 Auskunft ${String(printed.length)}`))
}

/** A file store in memory; a test may put a file there or leave it out. */
const stored = new Map<string, Uint8Array>()
const store: FileStorage = {
  put: (bytes) => {
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    stored.set(sha256, bytes)

    return Promise.resolve({ sha256, sizeBytes: bytes.length })
  },
  get: (sha256) => {
    const bytes = stored.get(sha256)

    return bytes === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(bytes)
  },
}

/** The entries of a ZIP by name, each checked against its checksum. */
function unzip(bytes: Buffer): Map<string, Buffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - 22

  expect(view.getUint32(end, true)).toBe(0x06054b50)

  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const entries = new Map<string, Buffer>()

  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50)
    expect(view.getUint16(at + 8, true) & 0x0800).toBe(0x0800)

    const checksum = view.getUint32(at + 16, true)
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const offset = view.getUint32(at + 42, true)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    const localName = view.getUint16(offset + 26, true)
    const data = bytes.subarray(offset + 30 + localName, offset + 30 + localName + size)

    expect(view.getUint32(offset, true)).toBe(0x04034b50)
    expect(crc32(data)).toBe(checksum)
    entries.set(name, data)
    at += 46 + nameLength
  }

  return entries
}

interface Customer {
  readonly family: string
  readonly customer: string
  readonly contact: string
  readonly job: string
  readonly photo: string
}

/**
 * A customer with a site, a job, an offer, a photo, a contact, a call, a note
 * of Tom and a mail: Martina Seidel, the family name in each. Beside it in
 * the same business another customer, Gerd Nachbar, at whose job Tom wrote a
 * note as well, and in the business of the south a customer of the same name.
 */
async function seidel(): Promise<Customer> {
  const family = `Seidel${newId<'customer'>().slice(-6)}`
  const neighbour = `Nachbar${newId<'customer'>().slice(-6)}`
  const customer = uuid()
  const other = uuid()
  const site = uuid()
  const job = uuid()
  const otherJob = uuid()
  const contact = uuid()
  const attachment = uuid()
  const photoBytes = new TextEncoder().encode(`Foto vom Haus ${family}`)
  const photo = createHash('sha256').update(photoBytes).digest('hex')

  stored.set(photo, photoBytes)

  await admin.query(
    `begin;
     set local app.user_id = 'bruno';
     insert into customers (id, tenant_id, kind, name, email, street, house_number, postal_code, city)
       values ('${customer}', '${north}', 'private', 'Martina ${family}', 'martina@${family.toLowerCase()}.example',
               'Lindenweg', '4', '68535', 'Edingen'),
              ('${other}', '${north}', 'private', 'Gerd ${neighbour}', 'gerd@${neighbour.toLowerCase()}.example',
               'Ring', '3', '68526', 'Ladenburg');
     insert into customers (tenant_id, kind, name) values ('${south}', 'private', 'Martina ${family}');
     insert into sites (id, tenant_id, customer_id, designation, street, house_number, postal_code, city)
       values ('${site}', '${north}', '${customer}', 'Wohnhaus ${family}', 'Lindenweg', '4', '68535', 'Edingen');
     insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation)
       values ('${job}', '${north}', '${customer}', '${site}', 'project', 'active', 'Wallbox ${family}'),
              ('${otherJob}', '${north}', '${other}', null, 'project', 'active', 'Zähler ${neighbour}');
     insert into documents (tenant_id, customer_id, site_id, job_id, kind, document_date, subject)
       values ('${north}', '${customer}', '${site}', '${job}', 'quote', '2026-10-28', 'Angebot ${family}');
     insert into contacts (id, tenant_id, customer_id, given_name, family_name, email)
       values ('${contact}', '${north}', '${customer}', 'Paul', '${family}', 'paul@${family.toLowerCase()}.example');
     insert into communications (tenant_id, customer_id, kind, direction, counterpart, text, happened_at, created_by)
       values ('${north}', '${customer}', 'call', 'incoming', 'Paul ${family}', 'Rückruf zur Wallbox ${family}', '2026-11-02 10:00+01', 'bruno'),
              ('${north}', '${customer}', 'note', null, null, 'Zaun bei ${family} beachten', '2026-11-02 11:00+01', 'bruno');
     set local app.user_id = 'tom';
     insert into job_notes (tenant_id, job_id, text, written_at, created_by)
       values ('${north}', '${job}', 'Garage ${family} offen', '2026-11-03 08:00+01', 'tom'),
              ('${north}', '${otherJob}', 'Keller ${neighbour} feucht', '2026-11-03 09:00+01', 'tom');
     insert into files (tenant_id, sha256, size_bytes, media_type) values ('${north}', '${photo}', ${String(photoBytes.length)}, 'image/jpeg');
     insert into attachments (id, tenant_id, site_id, title) values ('${attachment}', '${north}', '${site}', 'Haus ${family}');
     insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes, created_by)
       values ('${north}', '${attachment}', '${photo}', 'haus-${family.toLowerCase()}.jpg', 'image/jpeg', ${String(photoBytes.length)}, 'tom');
     set local app.user_id = 'bruno';
     -- A task of the neighbour that names the job of the Seidels: hung on their job, his all the same.
     insert into tasks (tenant_id, title, due_on, assignee_user_id, customer_id, job_id)
       values ('${north}', 'Rückruf ${neighbour}', '2026-11-10', 'bruno', '${other}', '${job}');
     insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, job_id)
       values ('${north}', 'job_received', 'job:${job}', 'Elektro Nord GmbH', 'martina@${family.toLowerCase()}.example',
               'Martina ${family}', 'Auftrag ${family}', 'Wir haben Ihren Auftrag', '${job}'),
              ('${north}', 'job_received', 'job:${otherJob}', 'Elektro Nord GmbH', 'gerd@${neighbour.toLowerCase()}.example',
               'Gerd ${neighbour}', 'Auftrag ${neighbour}', 'Wir haben Ihren Auftrag', '${otherJob}');
     commit;`,
  )

  return { family, customer, contact, job, photo }
}

/** Tom's file with his times, an absence, a push subscription and a calendar feed. */
/** The hash of the token of Tom's calendar feed, which no answer gives out. */
const calendarHash = createHash('sha256').update('kalender-tom').digest('hex')

async function tomsFile(): Promise<string> {
  const id = uuid()

  await admin.query(
    `begin;
     set local app.user_id = 'lena';
     insert into people (id, tenant_id, name, user_id, joined_on) values ('${id}', '${north}', 'Tom Technik', 'tom', '2024-01-01');
     set local app.user_id = 'tom';
     insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, start_latitude_micro, start_longitude_micro)
       values ('${north}', 'tom', 'work', '2026-11-03 07:00+01', '2026-11-03 15:30+01', 'Werkstatt', 49450000, 8600000);
     set local app.user_id = 'lena';
     insert into absences (tenant_id, person_id, kind, state, first_day, last_day, note)
       values ('${north}', '${id}', 'vacation', 'approved', '2026-08-01', '2026-08-14', 'Ostsee');
     insert into push_subscriptions (tenant_id, user_id, session_id, entry, label, endpoint, p256dh, auth)
       values ('${north}', 'tom', 'session-tom', 'site', 'Telefon von Tom', 'https://push.example/geheim-tom', 'sealed-key-tom', 'auth-tom');
     insert into calendar_feeds (tenant_id, user_id, token_hash) values ('${north}', 'tom', '${calendarHash}');
     commit;`,
  )

  return id
}

function record(subject: string, subjectId: string, who = owner, receivedOn = today) {
  return http()
    .post('/privacy/access-requests')
    .set('x-test-identity', who)
    .send({ subject, subjectId, receivedOn, channel: 'email' })
}

function draw(id: string, who = owner) {
  return http()
    .post(`/privacy/access-requests/${id}/report`)
    .set('x-test-identity', who)
    .buffer(true)
    .parse(binary)
}

/** The answer to a request, unpacked: its entries, the JSON and what the PDF was made of. */
async function answerOf(id: string) {
  const answer = await draw(id).expect(201)

  expect(answer.headers['content-type']).toBe('application/zip')

  const entries = unzip(answer.body as Buffer)
  const json = JSON.parse((entries.get('daten.json') as Buffer).toString('utf8')) as {
    subject: { kind: string; name: string }
    tables: Record<string, Record<string, unknown>[]>
    actions: { table: string; column: string; at: string | null }[]
    accounts: { id: string; name: string | null }[]
    account?: { name: string; email: string } | null
  }
  const html = (printed.at(-1) as PrintJob).html

  return { entries, json, html, text: (entries.get('daten.json') as Buffer).toString('utf8') }
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
  ])
  await admin.query(
    `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor) values
       ($1, 'owner', 'Inhaber', $3, true, false), ($1, 'office', 'Büro', $4, false, false),
       ($1, 'technician', 'Monteur', '{}', false, false), ($2, 'owner', 'Inhaber', $3, true, false)`,
    [north, south, roles.owner.permissions, roles.office.permissions],
  )
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('lena', 'Lena Leitung', 'lena@example.de'), ('bruno', 'Bruno Büro', 'bruno@example.de'),
       ('tom', 'Tom Technik', 'tom@example.de'), ('sven', 'Sven Süd', 'sven@example.de')`,
  )
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'lena', '{owner}'), ($1, 'bruno', '{office}'), ($1, 'tom', '{technician}'),
       ($2, 'sven', '{owner}')`,
    [north, south],
  )

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities, { files: store, renderer: standIn })],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

beforeEach(async () => {
  rendererThere = true
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from cash_entries; delete from journal_lines; delete from journal_entries;
     delete from access_requests; delete from deadlines; delete from tasks; delete from mail_outbox;
     delete from maintenance_contracts; delete from installations;
     delete from job_notes; delete from communications; delete from attachment_versions; delete from attachments;
     delete from files; delete from documents; delete from jobs; delete from contacts; delete from sites;
     delete from prospects; delete from customers; delete from time_entries; delete from absences;
     delete from push_subscriptions; delete from calendar_feeds;
     delete from replaced_certificates; delete from qualifications; delete from people;
     commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a request for access', () => {
  it('is recorded with its answer due a month after it came in, and listed', async () => {
    const { family, customer } = await seidel()
    const recorded = await record('customer', customer).expect(201)

    expect(recorded.body).toMatchObject({
      name: `Martina ${family}`,
      detail: 'Kunde, Lindenweg 4, 68535 Edingen',
      request: {
        subject: 'customer',
        subjectId: customer,
        status: 'open',
        answerDueOn: addMonths(today, 1),
      },
    })

    const listed = await http()
      .get('/privacy/access-requests')
      .set('x-test-identity', owner)
      .expect(200)

    expect(listed.body.requests).toHaveLength(1)

    const { rows } = await admin.query<{ created_by: string }>(
      'select created_by from access_requests',
    )

    expect(rows).toEqual([{ created_by: 'lena' }])
  })

  it('runs once per person at a time', async () => {
    const { customer } = await seidel()

    await record('customer', customer).expect(201)

    expect(refusal(await record('customer', customer).expect(409))).toBe(
      'Für diese Person läuft schon eine Auskunftsanfrage.',
    )
  })

  it('is refused for nobody, a day to come or a person of another business', async () => {
    const { customer } = await seidel()
    const { rows } = await admin.query<{ id: string }>(
      'select id from customers where tenant_id = $1',
      [south],
    )

    expect(refusal(await record('nobody', customer).expect(422))).toBe(
      'Wer die Auskunft möchte, ist niemand aus der Liste.',
    )
    expect(
      refusal(await record('customer', customer, owner, addMonths(today, 1)).expect(422)),
    ).toBe('Eine Anfrage geht nicht in der Zukunft ein.')
    await record('customer', (rows[0] as { id: string }).id).expect(404)
  })

  it('is for whoever may give access, the owner, and for nobody else', async () => {
    const { customer } = await seidel()
    const recorded = await record('customer', customer).expect(201)
    const id = recorded.body.request.id as string

    await http().get('/privacy/access-requests').set('x-test-identity', office).expect(403)
    await http()
      .get('/privacy/access-requests/subjects?q=Sei')
      .set('x-test-identity', office)
      .expect(403)
    await record('customer', customer, office).expect(403)
    await draw(id, office).expect(403)
    await http()
      .post(`/privacy/access-requests/${id}/answer`)
      .set('x-test-identity', office)
      .expect(403)

    // Another business does not see it at all.
    await draw(id, southOwner).expect(404)
  })

  it('finds customers, contacts, leads and the staff by name, and nothing deleted', async () => {
    const { family } = await seidel()

    await tomsFile()
    await admin.query(
      `insert into prospects (tenant_id, name, source, last_contact_on) values ($1, $2, 'website', '2026-09-14')`,
      [north, `Sabine ${family}`],
    )
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into customers (tenant_id, kind, name, deleted_at) values ('${north}', 'private', 'Weg ${family}', now());
       commit;`,
    )

    const found = await http()
      .get(`/privacy/access-requests/subjects?q=${family}`)
      .set('x-test-identity', owner)
      .expect(200)

    expect(
      (found.body.hits as { subject: string; name: string; detail: string }[]).map(
        (hit) => `${hit.subject}: ${hit.name}, ${hit.detail}`,
      ),
    ).toEqual([
      `customer: Martina ${family}, Kunde, Lindenweg 4, 68535 Edingen`,
      `contact: Paul ${family}, Ansprechpartner bei Martina ${family}`,
      `prospect: Sabine ${family}, Lead, letzter Kontakt 14.09.2026`,
    ])

    const tom = await http()
      .get('/privacy/access-requests/subjects?q=Tom Tech')
      .set('x-test-identity', owner)
      .expect(200)

    expect(tom.body.hits).toMatchObject([
      { subject: 'person', name: 'Tom Technik', detail: 'Mitarbeiter' },
    ])
  })
})

describe('the answer to a customer', () => {
  it('holds everything that hangs on the customer, with the names of the staff', async () => {
    const { family, customer, photo } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { entries, json, html } = await answerOf(id)

    expect([...entries.keys()]).toEqual([
      'Auskunft.pdf',
      'daten.json',
      `dateien/haus-${family.toLowerCase()}.jpg`,
    ])
    expect(
      (entries.get(`dateien/haus-${family.toLowerCase()}.jpg`) as Buffer).toString('utf8'),
    ).toBe(`Foto vom Haus ${family}`)
    expect(
      createHash('sha256')
        .update(entries.get(`dateien/haus-${family.toLowerCase()}.jpg`) as Buffer)
        .digest('hex'),
    ).toBe(photo)
    expect(Object.keys(json.tables).sort()).toEqual(
      [
        'access_requests',
        'attachment_versions',
        'attachments',
        'communications',
        'customers',
        'documents',
        'job_notes',
        'jobs',
        'mail_outbox',
        'mail_subjects',
        'sites',
      ].sort(),
    )
    expect(json.subject).toEqual({ kind: 'customer', id: customer, name: `Martina ${family}` })
    expect(json.accounts).toEqual(
      expect.arrayContaining([
        { id: 'tom', name: 'Tom Technik' },
        { id: 'bruno', name: 'Bruno Büro' },
      ]),
    )
    expect(html).toContain(`Martina ${family}`)
    expect(html).toContain(`Garage ${family} offen`)
    expect(html).toContain('Tom Technik')
    expect(html).toContain('Zwecke und Rechtsgrundlagen')
    expect(html).toContain('Art. 6 Abs. 1 Buchst. b DSGVO')
  })

  it('holds nothing of another customer, and nothing of another business', async () => {
    const { customer } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { text, html } = await answerOf(id)
    const { rows } = await admin.query<{ id: string; name: string; tenant_id: string }>(
      `select id, name, tenant_id from customers where id <> $1`,
      [customer],
    )

    for (const row of rows) {
      expect(text).not.toContain(row.id)
      expect(html).not.toContain(row.id)
    }

    expect(text).not.toMatch(/Nachbar/)
    expect(html).not.toMatch(/Nachbar/)
    expect(text).not.toContain(south)
    // Its contact is a person of its own, with an answer of its own.
    expect(text).not.toContain('paul@')
  })

  // Lines of the books somebody typed, tied to nobody by an invoice or a
  // payment: the answer finds the ones that name him, with their reversals.
  it('holds the lines of the cash book and the opening bookings that name him (#1291)', async () => {
    const { customer } = await seidel()
    const other = (
      await admin.query<{ id: string }>(
        "select id from customers where tenant_id = $1 and name like 'Gerd Nachbar%'",
        [north],
      )
    ).rows[0]?.id as string
    const cash = (body: object) =>
      http()
        .post('/cash-book')
        .set('x-test-identity', owner)
        .send({ kind: 'contribution', on: today, amountCents: 5_000, ...body })
        .expect(201)
    const open = (text: string, customerId: string | null) =>
      http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send({
          chart: 'skr03',
          bookedOn: today,
          text,
          lines: [
            { account: '1200', side: 'debit', amountCents: 700 },
            { account: '9000', side: 'credit', amountCents: 700 },
          ],
          customerId,
        })
        .expect(201)

    await admin.query(
      "insert into chart_choices (tenant_id, chart) values ($1, 'skr03') on conflict do nothing",
      [north],
    )

    const line = await cash({ text: 'Pfand Martina', customerId: customer })

    await http()
      .post(`/cash-book/${(line.body as { id: string }).id}/reversal`)
      .set('x-test-identity', owner)
      .expect(201)
    await cash({ text: 'Pfand Gerd', customerId: other })
    await cash({ text: 'Wechselgeld' })

    await open('Anzahlung Martina', customer)
    await open('Anzahlung Gerd', other)
    await open('Saldovortrag Bank', null)

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { json, html, text } = await answerOf(id)

    expect((json.tables['cash_entries'] ?? []).map((row) => [row['kind'], row['text']])).toEqual([
      ['contribution', 'Pfand Martina'],
      ['reversal', 'Storno von Nr. 1'],
    ])
    expect((json.tables['journal_entries'] ?? []).map((row) => row['text'])).toEqual([
      'Anzahlung Martina',
    ])
    // Of his booking, and not of the two others on the same accounts.
    const { rows: booked } = await admin.query<{ id: string }>(
      `select l.id from journal_lines l
         join journal_entries e on e.id = l.entry_id
        where e.text = 'Anzahlung Martina'`,
    )
    const told = json.tables['journal_lines'] ?? []

    expect(told.map((row) => row['id']).sort()).toEqual(booked.map((row) => row.id).sort())
    expect(told.map((row) => [row['account'], row['side'], row['amount_cents']]).sort()).toEqual([
      ['1200', 'debit', '700'],
      ['9000', 'credit', '700'],
    ])
    expect(html).toContain('Pfand Martina')
    expect(html).toContain('Anzahlung Martina')
    expect(text).not.toMatch(/Gerd|Wechselgeld|Saldovortrag/)
    expect(html).not.toMatch(/Gerd|Wechselgeld|Saldovortrag/)
  })

  // Booked on the wrong customer, reversed, and booked on the right one: the
  // transaction names the right one, whom the answer to the other must not tell.
  it('holds what the bank told about his payments, and nothing of one reversed (#333)', async () => {
    const { customer, family } = await seidel()
    const other = newId<'customer'>()
    const [account, statement] = [newId<'bank-account'>(), newId<'bank-statement'>()]
    const [his, theirs] = [newId<'bank-transaction'>(), newId<'bank-transaction'>()]
    const [paid, wrong, right] = [newId<'payment'>(), newId<'payment'>(), newId<'payment'>()]
    const file = 'd'.repeat(64)

    await admin.query(
      `begin; set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Boris Anders');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at) values
         ('${paid}', '${north}', '${customer}', 7000, current_date, 'outside', null, null),
         ('${wrong}', '${north}', '${customer}', 5000, current_date, 'outside', current_date, now()),
         ('${right}', '${north}', '${other}', 5000, current_date, 'outside', null, null);
       insert into bank_accounts (id, tenant_id, iban, name)
         values ('${account}', '${north}', 'DE02120300000000202051', 'Girokonto');
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${file}', 10, 'application/xml');
       insert into bank_statements (id, tenant_id, file_sha256, file_name, made_on)
         values ('${statement}', '${north}', '${file}', 'auszug.xml', current_date);
       insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, partner_iban, purpose) values
         ('${his}', '${north}', '${account}', '${statement}', '${'1'.repeat(64)}', '2026-11-20', 7000, 'Martina ${family}', 'DE75512108001245126199', 'Anzahlung Seidel'),
         ('${theirs}', '${north}', '${account}', '${statement}', '${'2'.repeat(64)}', '2026-11-20', 5000, 'Boris Anders', 'DE02100500000054540402', 'Anzahlung Boris');
       insert into bank_links (tenant_id, transaction_id, amount_cents, made, payment_id) values
         ('${north}', '${his}', 7000, false, '${paid}'), ('${north}', '${theirs}', 5000, false, '${wrong}'),
         ('${north}', '${theirs}', 5000, false, '${right}');
       commit;`,
    )

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { json, text } = await answerOf(id)

    const told = json.tables['bank_transactions'] ?? []

    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({
      booked_on: '2026-11-20',
      amount_cents: 7000,
      partner_name: `Martina ${family}`,
      partner_iban: 'DE75512108001245126199',
      purpose: 'Anzahlung Seidel',
    })
    expect(text).not.toMatch(/Boris|DE02100500000054540402/)
  })

  // One transfer for two customers, or a batch of several payers: the bank says it all in one text.
  it('holds no transaction of the bank that is about somebody else, too (#333)', async () => {
    const { customer, family } = await seidel()
    const other = newId<'customer'>()
    const [account, statement] = [newId<'bank-account'>(), newId<'bank-statement'>()]
    const file = 'e'.repeat(64)
    const entry = async (text: string, customerId: string | null): Promise<string> => {
      await http()
        .post('/journal/opening')
        .set('x-test-identity', owner)
        .send({
          chart: 'skr03',
          bookedOn: today,
          text,
          lines: [
            { account: '1200', side: 'debit', amountCents: 100 },
            { account: '9000', side: 'credit', amountCents: 100 },
          ],
          customerId,
        })
        .expect(201)

      const { rows } = await admin.query<{ id: string }>(
        'select id from journal_entries where tenant_id = $1 and text = $2',
        [north, text],
      )

      return String(rows[0]?.id)
    }

    await admin.query(
      "insert into chart_choices (tenant_id, chart) values ($1, 'skr03') on conflict do nothing",
      [north],
    )
    await admin.query(
      `begin; set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Boris Anders');
       insert into bank_accounts (id, tenant_id, iban, name)
         values ('${account}', '${north}', 'DE27100777770209299700', 'Zweitkonto');
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${file}', 10, 'application/xml');
       insert into bank_statements (id, tenant_id, file_sha256, file_name, made_on)
         values ('${statement}', '${north}', '${file}', 'zwei.xml', current_date);
       commit;`,
    )

    /** What a part of a transaction was put to: its column, and the row made for it. */
    const paid = (whose: string, cents: number, reversed = false) => {
      const id = newId<'payment'>()

      return {
        column: 'payment_id',
        id,
        cents,
        sql: `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at)
                values ('${id}', '${north}', '${whose}', ${String(cents)}, current_date, 'outside', ${reversed ? 'current_date, now()' : 'null, null'});`,
      }
    }
    const refunded = (whose: string, cents: number) => {
      const [of, id] = [paid(whose, cents), newId<'payment-allocation'>()]

      return {
        column: 'allocation_id',
        id,
        cents: -cents,
        sql: `${of.sql} insert into payment_allocations (id, tenant_id, payment_id, kind, amount_cents, allocated_on)
                values ('${id}', '${north}', '${of.id}', 'refund', ${String(cents)}, current_date);`,
      }
    }
    // Of a supplier: its invoice is not needed here, and the keys do not look.
    const toSupplier = (cents: number) => {
      const id = newId<'incoming-payment'>()

      return {
        column: 'incoming_payment_id',
        id,
        cents: -cents,
        sql: `insert into incoming_payments (id, tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
                values ('${id}', '${north}', '${newId()}', current_date, ${String(cents)}, 0, '${newId()}');`,
      }
    }
    const byHand = (id: string) => ({ column: 'journal_entry_id', id, cents: 100, sql: '' })
    const cases = [
      ['Allein', 7_000, [paid(customer, 7_000)]],
      ['Zwei seiner', 9_000, [paid(customer, 7_000), paid(customer, 2_000)]],
      ['Mit Vortrag', 7_100, [paid(customer, 7_000), byHand(await entry('Vortrag', customer))]],
      ['Nur Vortrag', 100, [byHand(await entry('Vorgetragen', customer))]],
      ['Falsch, dann richtig', 7_000, [paid(other, 7_000, true), paid(customer, 7_000)]],
      ['Sammelbuchung: er; er', 9_000, [paid(customer, 7_000), paid(customer, 2_000)]],
      ['Fremd: zwei', 9_000, [paid(customer, 7_000), paid(other, 2_000)]],
      ['Fremd: zurück', 6_000, [paid(customer, 7_000), refunded(other, 1_000)]],
      ['Fremd: Vortrag', 7_100, [paid(customer, 7_000), byHand(await entry('Anders', other))]],
      ['Fremd: Lieferant', 6_000, [paid(customer, 7_000), toSupplier(1_000)]],
      // Booked for both, and then the other part reversed, or only let go, and booked on an account.
      ['Fremd: storniert', 9_000, [paid(customer, 7_000), paid(other, 2_000, true)]],
      ['Fremd: gelöst', 9_000, [paid(customer, 7_000)]],
      ['Fremd: Rest', 7_100, [paid(customer, 7_000), byHand(await entry('Rest', null))]],
      [
        'Sammelbuchung: er; Fremd',
        7_100,
        [paid(customer, 7_000), byHand(await entry('Teil', null))],
      ],
      // All of it is for him, and somebody else sent it, or nobody says who.
      ['Fremd: anderer', 7_000, [paid(customer, 7_000)], 'Boris Anders'],
      ['Fremd: Bruder', 7_000, [paid(customer, 7_000)], `Boris ${family}`],
      ['Fremd: M.', 7_000, [paid(customer, 7_000)], `M. ${family}`],
      ['Fremd: zu zweit', 7_000, [paid(customer, 7_000)], `Martina und Boris ${family}`],
      ['Fremd: ohne Namen', 7_000, [paid(customer, 7_000)], null],
    ] as const

    for (const [index, each] of cases.entries()) {
      const [purpose, cents, parts] = each
      // As a bank writes it, unless somebody else sent it.
      const payer = each.length === 3 ? `${family.toUpperCase()}, Martina` : each[3]
      const id = newId<'bank-transaction'>()

      await admin.query(
        `begin; set local session_replication_role = replica;
         insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, purpose)
           values ('${id}', '${north}', '${account}', '${statement}', '${String(index).padStart(64, 'f')}', '2026-11-20', ${String(cents)}, ${payer === null ? 'null' : `'${payer}'`}, '${purpose}');
         ${parts
           .map(
             (each) => `${each.sql}
               insert into bank_links (tenant_id, transaction_id, amount_cents, made, ${each.column})
                 values ('${north}', '${id}', ${String(each.cents)}, false, '${each.id}');`,
           )
           .join('\n')}
         commit;`,
      )
    }

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { json, text, html } = await answerOf(id)

    expect(
      (json.tables['bank_transactions'] ?? []).map((row) => row['purpose']).toSorted(),
    ).toEqual(
      cases
        .map(([purpose]) => purpose)
        .filter((purpose) => !purpose.includes('Fremd'))
        .toSorted(),
    )
    // What was booked for him is there all the same.
    expect(json.tables['bank_links']).toHaveLength(22)
    expect(`${text}${html}`).not.toMatch(/Fremd|Boris/)
  })

  // A site of another customer came to him: its history in the answer says
  // that it hung on somebody before, and not on whom (opengewerk#1218).
  it('keeps the key of another customer out of the history of his rows', async () => {
    const { customer } = await seidel()
    const other = newId<'customer'>()
    const came = newId<'site'>()
    const task = newId<'task'>()
    const [theirSite, theirMeter, contract, deadline] = [newId(), newId(), newId(), newId()]

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Otto Vorher');
       insert into sites (id, tenant_id, customer_id, designation) values ('${came}', '${north}', '${other}', 'Remise');
       commit;
       begin;
       set local app.user_id = 'bruno';
       update sites set customer_id = '${customer}' where id = '${came}';
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id)
         values ('${task}', '${north}', 'Anrufen', current_date, 'tom', '${customer}');
       commit;
       begin;
       set local app.user_id = 'bruno';
       update tasks set assignee_user_id = 'bruno' where id = '${task}';
       commit;
       -- His contract lists an installation of the other, and a deadline of
       -- his follows a record of the other: keys the database does not know
       -- as such (opengewerk#1223).
       begin;
       set local app.user_id = 'bruno';
       insert into sites (id, tenant_id, customer_id, designation) values ('${theirSite}', '${north}', '${other}', 'Halle');
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${theirMeter}', '${north}', '${theirSite}', 'meter_cabinet', 'Zählerschrank');
       insert into deadlines (id, tenant_id, kind, source_id, source_label, customer_id, anchor_on, due_on)
         values ('${deadline}', '${north}', 'installation.inspection', '${theirMeter}', 'Prüfung', '${customer}',
                 current_date, current_date);
       commit;
       begin;
       set local session_replication_role = replica;
       insert into maintenance_contracts (id, tenant_id, number, designation, customer_id, quote_id, starts_on,
                                          first_visit_on, interval_months, term_months, renewal, notice_months,
                                          price_kind, installation_ids)
         values ('${contract}', '${north}', 'WV-${contract.slice(-6)}', 'Wartung', '${customer}', gen_random_uuid(),
                 current_date, current_date, 12, 12, 'none', 1, 'effort', array[]::uuid[]);
       commit;
       begin;
       set local app.user_id = 'bruno';
       update maintenance_contracts set installation_ids = array['${theirMeter}']::uuid[] where id = '${contract}';
       commit;`,
    )

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { json, html } = await answerOf(id)
    const changes = (json as unknown as { changes: Record<string, unknown>[] }).changes

    expect(
      changes
        .filter((change) => change['recordId'] === came && change['field'] === 'customer_id')
        .map((change) => [change['operation'], change['before'], change['after']]),
    ).toEqual([
      ['insert', null, withheldAuditValue],
      ['update', withheldAuditValue, customer],
    ])
    expect(JSON.stringify(json)).not.toContain(other)
    expect(html).not.toContain(other)
    expect(
      changes
        .filter(
          (change) =>
            (change['recordId'] === contract && change['field'] === 'installation_ids') ||
            (change['recordId'] === deadline && change['field'] === 'source_id'),
        )
        .map((change) => [change['field'], change['after']])
        .sort(),
    ).toEqual(
      [
        ['installation_ids', withheldAuditValue],
        ['source_id', withheldAuditValue],
      ].sort(),
    )
    // Whom of the staff his task went to stays, with the name.
    expect(
      changes
        .filter((change) => change['recordId'] === task && change['field'] === 'assignee_user_id')
        .map((change) => [change['before'], change['after']]),
    ).toEqual([
      [null, 'tom'],
      ['tom', 'bruno'],
    ])
  })

  // The answer says which mails were about him or one of his sites when they
  // were written, by their keys, and none about somebody else
  // (opengewerk#1215).
  it('gives which mails were about him, and none about somebody else', async () => {
    const { customer } = await seidel()
    const other = newId<'customer'>()
    const [theirs, came, went] = [newId<'site'>(), newId<'site'>(), newId<'site'>()]
    const [mine, notMine, before, gone] = [
      newId<'task'>(),
      newId<'task'>(),
      newId<'task'>(),
      newId<'task'>(),
    ]
    const [aboutHim, aboutThem, aboutCame, aboutWent] = [newId(), newId(), newId(), newId()]
    const [shared, aboutBoth] = [newId<'task'>(), newId()]
    const mail = (id: string, task: string) =>
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, task_id)
       values ('${id}', '${north}', 'task_due', 'task_due:${id}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
               'Fällig', 'Objekt', '${task}')`

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Otto Andere');
       insert into sites (id, tenant_id, customer_id, designation) values ('${theirs}', '${north}', '${other}', 'Scheune');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         select '${mine}', '${north}', 'Zähler', current_date, 'bruno', id from sites
          where customer_id = '${customer}' limit 1;
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${notMine}', '${north}', 'Zähler', current_date, 'bruno', '${theirs}');
       ${mail(aboutHim, mine)};
       ${mail(aboutThem, notMine)};
       -- A site of the other that came to him later, with a mail from before.
       insert into sites (id, tenant_id, customer_id, designation) values ('${came}', '${north}', '${other}', 'Remise');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${before}', '${north}', 'Zähler', current_date, 'bruno', '${came}');
       ${mail(aboutCame, before)};
       -- A site of his that went to the other since, with a mail from his time.
       insert into sites (id, tenant_id, customer_id, designation) values ('${went}', '${north}', '${customer}', 'Laube');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${gone}', '${north}', 'Zähler', current_date, 'bruno', '${went}');
       ${mail(aboutWent, gone)};
       -- A task of the other at a site of his: its mail is about both.
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id, site_id)
         select '${shared}', '${north}', 'Zähler', current_date, 'bruno', '${other}', site_id from tasks
          where id = '${mine}';
       ${mail(aboutBoth, shared)};
       commit;
       begin;
       set local app.user_id = 'bruno';
       update sites set customer_id = '${customer}' where id = '${came}';
       update sites set customer_id = '${other}' where id = '${went}';
       commit;`,
    )
    const [hisSite] = (
      await admin.query<{ site_id: string }>('select site_id from tasks where id = $1', [mine])
    ).rows

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { json } = await answerOf(id)

    expect(
      (json.tables['mail_subjects'] ?? [])
        .map(
          (row) => `${String(row['mail_id'])}:${String(row['kind'])}:${String(row['record_id'])}`,
        )
        .filter((row) =>
          [aboutHim, aboutThem, aboutCame, aboutWent, aboutBoth].some((mail) =>
            row.startsWith(mail),
          ),
        )
        .sort(),
    ).toEqual(
      [
        `${aboutHim}:customer:${customer}`,
        `${aboutHim}:site:${hisSite?.site_id ?? ''}`,
        `${aboutWent}:customer:${customer}`,
        `${aboutBoth}:customer:${customer}`,
        `${aboutBoth}:site:${hisSite?.site_id ?? ''}`,
        `${aboutWent}:site:${went}`,
      ].sort(),
    )
    expect(JSON.stringify(json.tables['mail_subjects'])).not.toContain(other)
    expect(JSON.stringify(json.tables['mail_subjects'])).not.toContain(theirs)
    expect(JSON.stringify(json.tables['mail_subjects'])).not.toContain(came)
  })

  it('stands in the change log with who drew it, and comes again on request', async () => {
    const { customer } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string

    await answerOf(id)

    const { rows } = await admin.query<{ produced_by: string; reason: string; user_id: string }>(
      `select r.produced_by, e.reason, e.user_id from access_requests r
         join audit_entries e on e.record_id = r.id and e.field = 'produced_at'
        where r.id = $1`,
      [id],
    )

    expect(rows).toEqual([
      { produced_by: 'lena', reason: 'privacy.access_report', user_id: 'lena' },
    ])
    await draw(id).expect(201)
  })

  it('leaves no trace when the PDF cannot be made', async () => {
    const { customer } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string

    rendererThere = false
    await draw(id).expect(503)

    const { rows } = await admin.query('select produced_at from access_requests where id = $1', [
      id,
    ])

    expect(rows).toEqual([{ produced_at: null }])
  })

  it('names a file the store lost instead of failing', async () => {
    const { family, customer, photo } = await seidel()

    stored.delete(photo)

    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const { entries } = await answerOf(id)
    const missing = entries.get(`fehlende Dateien/haus-${family.toLowerCase()}.jpg/fehlt.txt`)

    expect(missing?.toString('utf8')).toContain(photo)
    expect(entries.has(`dateien/haus-${family.toLowerCase()}.jpg`)).toBe(false)
  })

  it('keeps a stored file under its path when a lost one would leave a note of its name', async () => {
    const file = await tomsFile()
    const lost = new TextEncoder().encode('Bericht, den der Speicher verloren hat')
    const kept = new TextEncoder().encode('Eine Datei, die wie ein Hinweis heißt')
    /** The name of some bytes in the store. */
    const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

    // Only the one of before is in the store. The certificate of now comes
    // first in the answer, and its note would once have been the name of the
    // one of before (opengewerk#916).
    stored.set(hashOf(kept), kept)
    await admin.query(
      `begin;
       set local app.user_id = 'lena';
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${hashOf(lost)}', ${String(lost.length)}, 'application/pdf'),
                ('${north}', '${hashOf(kept)}', ${String(kept.length)}, 'text/plain');
       insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
         values ('${north}', '${file}', 'core.work_at_height', '${hashOf(kept)}', 'Bericht.pdf (fehlt).txt');
       update qualifications set certificate_sha256 = '${hashOf(lost)}', certificate_name = 'Bericht.pdf'
        where person_id = '${file}';
       commit;`,
    )

    const id = (await record('person', file).expect(201)).body.request.id as string
    const { entries, text, html } = await answerOf(id)
    const files = (JSON.parse(text) as { files: { path: string; sha256: string }[] }).files

    expect(files.map((each) => each.path)).toEqual([
      'dateien/Bericht.pdf',
      'dateien/Bericht.pdf (fehlt).txt',
    ])
    expect(entries.get('dateien/Bericht.pdf (fehlt).txt')?.toString('utf8')).toBe(
      'Eine Datei, die wie ein Hinweis heißt',
    )
    expect(entries.get('fehlende Dateien/Bericht.pdf/fehlt.txt')?.toString('utf8')).toContain(
      hashOf(lost),
    )
    expect(html).toContain('dateien/Bericht.pdf (fehlt).txt')
    expect([...entries.keys()].sort()).toEqual(
      [
        'Auskunft.pdf',
        'daten.json',
        'dateien/Bericht.pdf (fehlt).txt',
        'fehlende Dateien/Bericht.pdf/fehlt.txt',
      ].sort(),
    )
  })

  it('keeps every file in its folder and gives each lost one a note of its own', async () => {
    const file = await tomsFile()
    const dots = new TextEncoder().encode('Eine Datei, die nur zwei Punkte heißt')
    const three = new TextEncoder().encode('Eine Datei, die drei Punkte heißt')
    const pdf = new TextEncoder().encode('Ein PDF, das nur zwei Punkte heißt')
    const folder = new TextEncoder().encode('Eine Datei, die wie der Ordner heißt')
    /** The name of some bytes in the store. */
    const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

    // None is in the store. ".." once became the path "dateien", beside the
    // folder, and its note the one of the file "dateien"; "..." stayed
    // "dateien/...", the folder itself on Windows, and a PDF ".." became
    // "dateien/...pdf" (opengewerk#916).
    await admin.query(
      `begin;
       set local app.user_id = 'lena';
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${hashOf(dots)}', ${String(dots.length)}, 'text/plain'),
                ('${north}', '${hashOf(three)}', ${String(three.length)}, 'text/plain'),
                ('${north}', '${hashOf(pdf)}', ${String(pdf.length)}, 'application/pdf'),
                ('${north}', '${hashOf(folder)}', ${String(folder.length)}, 'text/plain');
       insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
         values ('${north}', '${file}', 'core.work_at_height', '${hashOf(folder)}', 'dateien');
       update qualifications set certificate_sha256 = '${hashOf(three)}', certificate_name = '...'
        where person_id = '${file}';
       update qualifications set certificate_sha256 = '${hashOf(pdf)}', certificate_name = '..'
        where person_id = '${file}';
       update qualifications set certificate_sha256 = '${hashOf(dots)}', certificate_name = '..'
        where person_id = '${file}';
       commit;`,
    )

    const id = (await record('person', file).expect(201)).body.request.id as string
    const { entries, text, html } = await answerOf(id)
    const files = (JSON.parse(text) as { files: { path: string; sha256: string }[] }).files

    expect(files.map((each) => each.path).sort()).toEqual([
      'dateien/Datei',
      'dateien/Datei (2)',
      'dateien/Datei.pdf',
      'dateien/dateien',
    ])
    expect(files.find((each) => each.path === 'dateien/Datei')?.sha256).toBe(hashOf(dots))

    const notes = files.map(
      (each) => `fehlende Dateien/${each.path.slice('dateien/'.length)}/fehlt.txt`,
    )

    for (const [index, each] of files.entries()) {
      expect(entries.get(notes[index] as string)?.toString('utf8')).toContain(each.sha256)
    }

    expect([...entries.keys()].sort()).toEqual(['Auskunft.pdf', 'daten.json', ...notes].sort())
    expect(html).toContain('ein Hinweis im Ordner „fehlende Dateien“')
  })
})

describe('the answer to the others', () => {
  it('gives somebody of the staff their own rows, only that and when of the records of others, and no key', async () => {
    const { family } = await seidel()
    const file = await tomsFile()
    const id = (await record('person', file).expect(201)).body.request.id as string
    const { json, text, html } = await answerOf(id)

    expect(Object.keys(json.tables).sort()).toEqual(
      [
        'absences',
        'access_requests',
        'calendar_feeds',
        'memberships',
        'people',
        'push_subscriptions',
        'time_entries',
      ].sort(),
    )
    expect(json.tables['time_entries']).toMatchObject([
      { note: 'Werkstatt', start_latitude_micro: 49450000, start_longitude_micro: 8600000 },
    ])
    // The change log of earlier tests stays, as it does in operation; these are this one's.
    const created = (table: string) =>
      json.actions.filter((action) => action.table === table && action.column === 'created_by')

    expect(created('job_notes')).toHaveLength(2)
    expect(created('attachment_versions')).toHaveLength(1)
    expect(json.account).toEqual({ name: 'Tom Technik', email: 'tom@example.de' })

    // His own account stays in the history of his rows (opengewerk#1218).
    expect(
      (json as unknown as { changes: Record<string, unknown>[] }).changes
        .filter((change) => change['table'] === 'people' && change['field'] === 'user_id')
        .map((change) => change['after']),
    ).toEqual(['tom'])

    // What Tom wrote at the jobs of customers is theirs.
    expect(text).not.toContain(family)
    expect(html).not.toContain(family)
    expect(text).not.toMatch(/Nachbar/)

    // The keys of his phone and his calendar stay where they are.
    for (const secret of [
      'geheim-tom',
      'sealed-key-tom',
      'auth-tom',
      'session-tom',
      calendarHash,
    ]) {
      expect(text).not.toContain(secret)
      expect(html).not.toContain(secret)
    }
  })

  it('gives somebody of the staff the certificates of their qualifications as files, of now and of before', async () => {
    const file = await tomsFile()
    const now = new TextEncoder().encode('Gesellenbrief von Tom')
    const before = new TextEncoder().encode('Alte Unterweisung von Tom')
    /** The name of some bytes in the store. */
    const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

    stored.set(hashOf(now), now)
    stored.set(hashOf(before), before)
    // Replaced once (opengewerk#802): the one of before is kept for the file.
    await admin.query(
      `begin;
       set local app.user_id = 'lena';
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${hashOf(now)}', ${String(now.length)}, 'application/pdf'),
                ('${north}', '${hashOf(before)}', ${String(before.length)}, 'application/pdf');
       insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
         values ('${north}', '${file}', 'core.work_at_height', '${hashOf(before)}', 'unterweisung-2025.pdf');
       update qualifications set certificate_sha256 = '${hashOf(now)}', certificate_name = 'gesellenbrief.pdf'
        where person_id = '${file}';
       commit;`,
    )

    const id = (await record('person', file).expect(201)).body.request.id as string
    const { entries, json } = await answerOf(id)

    expect((entries.get('dateien/gesellenbrief.pdf') as Buffer).toString('utf8')).toBe(
      'Gesellenbrief von Tom',
    )
    expect((entries.get('dateien/unterweisung-2025.pdf') as Buffer).toString('utf8')).toBe(
      'Alte Unterweisung von Tom',
    )
    expect(json.tables['replaced_certificates']).toMatchObject([
      { sha256: hashOf(before), name: 'unterweisung-2025.pdf' },
    ])
  })

  it('names two files of the same name in the PDF and in the JSON as the ZIP does', async () => {
    const file = await tomsFile()
    const now = new TextEncoder().encode('Scan von heute')
    const before = new TextEncoder().encode('Scan von früher')
    /** The name of some bytes in the store. */
    const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

    stored.set(hashOf(now), now)
    stored.set(hashOf(before), before)
    // Both called scan.pdf (opengewerk#913), as a phone calls every photo image.jpg.
    await admin.query(
      `begin;
       set local app.user_id = 'lena';
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${hashOf(now)}', ${String(now.length)}, 'application/pdf'),
                ('${north}', '${hashOf(before)}', ${String(before.length)}, 'application/pdf');
       insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
         values ('${north}', '${file}', 'core.work_at_height', '${hashOf(before)}', 'scan.pdf');
       update qualifications set certificate_sha256 = '${hashOf(now)}' where person_id = '${file}';
       commit;`,
    )

    const id = (await record('person', file).expect(201)).body.request.id as string
    const { entries, text, html } = await answerOf(id)
    const files = (JSON.parse(text) as { files: { path: string; sha256: string }[] }).files

    expect(files.map((each) => each.path).sort()).toEqual([
      'dateien/scan (2).pdf',
      'dateien/scan.pdf',
    ])

    for (const each of files) {
      expect(
        createHash('sha256')
          .update(entries.get(each.path) as Buffer)
          .digest('hex'),
      ).toBe(each.sha256)
      expect(html).toContain(each.path)
    }
  })

  it('gives a contact its row, the mails to it and the calls that name it', async () => {
    const { family, contact } = await seidel()

    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, subject, body)
         values ($1, 'customer_reminder', 'reminder', 'Elektro Nord GmbH', $2, 'Wartung', 'Text')`,
      [north, `Paul@${family.toLowerCase()}.example`],
    )

    const id = (await record('contact', contact).expect(201)).body.request.id as string
    const { json } = await answerOf(id)

    expect(Object.keys(json.tables).sort()).toEqual(
      ['access_requests', 'communications', 'contacts', 'mail_outbox'].sort(),
    )
    expect(json.tables['communications']).toMatchObject([{ counterpart: `Paul ${family}` }])
    expect(json.tables['mail_outbox']).toHaveLength(1)
  })

  it('gives a lead its row, and keeps the request without a name once the lead is deleted', async () => {
    const { family } = await seidel()
    const { rows } = await admin.query<{ id: string }>(
      `insert into prospects (tenant_id, name, email, source, last_contact_on)
         values ($1, $2, $3, 'website', '2026-09-14') returning id`,
      [north, `Sabine ${family}`, `sabine@${family.toLowerCase()}.example`],
    )
    const lead = (rows[0] as { id: string }).id
    const id = (await record('prospect', lead).expect(201)).body.request.id as string
    const { json } = await answerOf(id)

    expect(Object.keys(json.tables).sort()).toEqual(['access_requests', 'prospects'])

    await http()
      .post(`/privacy/access-requests/${id}/answer`)
      .set('x-test-identity', owner)
      .expect(201)
    await admin.query(
      `begin; set local session_replication_role = origin; delete from prospects where id = '${lead}'; commit;`,
    )

    const listed = await http()
      .get('/privacy/access-requests')
      .set('x-test-identity', owner)
      .expect(200)

    expect(listed.body.requests).toMatchObject([
      {
        name: null,
        detail: 'Gelöscht nach dem Löschkonzept',
        request: { subject: 'prospect', subjectId: null, status: 'answered' },
      },
    ])
    expect(
      refusal(
        await http()
          .post(`/privacy/access-requests/${id}/report`)
          .set('x-test-identity', owner)
          .expect(409),
      ),
    ).toBe('Die Person ist nach dem Löschkonzept gelöscht; zu ihr gibt es keine Daten mehr.')
  })
})

describe('answering', () => {
  it('needs the answer drawn first, happens once, and lets the deadline drop', async () => {
    const { customer } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const answer = () =>
      http().post(`/privacy/access-requests/${id}/answer`).set('x-test-identity', owner)

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows: open } = await admin.query<{
      source_label: string
      due_on: string
      customer_id: string | null
    }>(
      `select source_label, due_on::text, customer_id from deadlines where kind = 'privacy.access_request' and status = 'open'`,
    )

    expect(open).toEqual([
      {
        source_label: `Auskunftsanfrage vom ${today.slice(8, 10)}.${today.slice(5, 7)}.${today.slice(0, 4)}`,
        due_on: addMonths(today, 1),
        customer_id: null,
      },
    ])
    expect(refusal(await answer().expect(409))).toBe(
      'Beantwortet ist eine Anfrage erst, wenn die Auskunft erstellt ist.',
    )

    await draw(id).expect(201)
    expect((await answer().expect(201)).body.request).toMatchObject({ status: 'answered' })
    expect(refusal(await answer().expect(409))).toBe(
      'Diese Auskunftsanfrage ist schon beantwortet.',
    )

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows: after } = await admin.query(
      `select 1 from deadlines where kind = 'privacy.access_request' and status = 'open'`,
    )

    expect(after).toEqual([])
  })

  it('shows its deadline only to whoever may give access', async () => {
    const { customer } = await seidel()

    await record('customer', customer).expect(201)
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const kinds = async (who: string) =>
      (
        (await http().get('/deadlines?status=all').set('x-test-identity', who).expect(200))
          .body as {
          rows: { kind: string }[]
        }
      ).rows.map((row) => row.kind)

    expect(await kinds(owner)).toContain('privacy.access_request')
    expect(await kinds(office)).not.toContain('privacy.access_request')

    // Nor its task on their device, which says that there is one (#338).
    await runDeadlinesOf({ database }, north, inTheMorningOf(addMonths(today, 1)))

    const titles = async (who: string) =>
      (
        (await http().get('/sync?since=0').set('x-test-identity', who).expect(200)).body as {
          changes: { entity: string; rows: { title?: string }[] }[]
        }
      ).changes
        .filter((each) => each.entity === 'tasks')
        .flatMap((each) => each.rows.map((row) => row.title))
    const task = expect.stringContaining('Auskunft beantworten')

    expect(await titles(owner)).toEqual(expect.arrayContaining([task]))
    expect(await titles(office)).not.toEqual(expect.arrayContaining([task]))
  })
})

describe('the table', () => {
  it('takes a contact only of its own business', async () => {
    const { contact } = await seidel()

    expect(
      await refusedWith(
        admin.query(
          `insert into access_requests (tenant_id, subject, contact_id, received_on, channel, answer_due_on, created_by)
           values ('${south}', 'contact', '${contact}', '2026-11-02', 'email', '2026-12-02', 'sven')`,
        ),
      ),
    ).toBe('Der Ansprechpartner gehört nicht zu diesem Betrieb.')
  })

  it('changes a request only in when its answer was drawn and answered, and who drew it follows from drawing', async () => {
    const { customer } = await seidel()
    const id = (await record('customer', customer).expect(201)).body.request.id as string
    const as = (statement: string) =>
      database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
        tx.execute(sql.raw(statement)),
      )

    expect(
      await refusedWith(as(`update access_requests set produced_by = 'tom' where id = '${id}'`)),
    ).toBe('Wer eine Auskunft erstellt hat, folgt aus dem Erstellen.')
    expect(
      await refusedWith(
        as(
          `update access_requests set status = 'answered', answered_at = now() where id = '${id}'`,
        ),
      ),
    ).toMatch(/access_requests_stand/)
    await as(`update access_requests set produced_at = now() where id = '${id}'`)
    await as(
      `update access_requests set status = 'answered', answered_at = now() where id = '${id}'`,
    )
    expect(
      await refusedWith(
        as(`update access_requests set status = 'open', answered_at = null where id = '${id}'`),
      ),
    ).toBe('Eine beantwortete Auskunftsanfrage bleibt beantwortet.')
    expect(
      await refusedWith(as(`update access_requests set produced_at = null where id = '${id}'`)),
    ).toBe('Dass eine Auskunft erstellt wurde, bleibt stehen.')
    expect(await refusedWith(as(`delete from access_requests where id = '${id}'`))).toMatch(
      /permission denied/,
    )

    const { rows } = await admin.query('select produced_by from access_requests where id = $1', [
      id,
    ])

    expect(rows).toEqual([{ produced_by: 'lena' }])
  })
})

describe('when somebody acted', () => {
  // Last in the file: Tom's closed month stays, as it does in operation.
  it('says when somebody of the staff closed a month of the journal, by when it was closed', async () => {
    const file = await tomsFile()

    await admin.query(
      `begin;
       set local app.user_id = 'tom';
       insert into journal_periods (tenant_id, year, month) values ('${north}', 2025, 3);
       commit;`,
    )

    const id = (await record('person', file).expect(201)).body.request.id as string
    const { json } = await answerOf(id)
    const closed = json.actions.filter((action) => action.table === 'journal_periods')
    const { rows } = await admin.query<{ locked_at: Date }>(
      'select locked_at from journal_periods where tenant_id = $1 and year = 2025 and month = 3',
      [north],
    )

    expect(closed).toHaveLength(1)
    expect(closed[0]?.column).toBe('locked_by')
    expect(new Date(closed[0]?.at ?? 0).getTime()).toBe(rows[0]?.locked_at.getTime())
  })
})
