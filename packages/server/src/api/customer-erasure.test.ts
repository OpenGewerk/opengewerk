import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addDays,
  addMonths,
  berlinClock,
  erasureKindWords,
  type IsoDate,
  roles,
  syncEntities,
  type TenantId,
} from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { restrictedOut } from '../database/device-scope.js'
import { untilWaiting, whileWaiting } from '../database/test-locks.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { documentToCustomer } from '../notifications/notify.js'
import { recordPayment } from '../payments/payments.js'
import { eraseRecords, erasureReason, finishingLeadersOnly } from '../privacy/erasure.js'
import { ApiModule } from './api.module.js'
import { type HeldQuery, holdQuery, waitingForProcess } from './test-hold.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'
import { testIdentities as identities } from './test-identity.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'

/**
 * Customers under the deletion concept (#845): a request for deletion from
 * the request to its end, a customer restricted while documents or a
 * warranty hold it, and one deleted with everything that hangs on it once
 * nothing does. What a deletion leaves is the site with its installations
 * (#848) and empty rows the rest of the business points at.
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
const technician = person('tom', ['technician'])

// The day each test begins on: one taken once for the whole file went stale
// past midnight, while the deadlines ran on the clock of the moment
// (opengewerk#1182).
let today = berlinClock(new Date()).day

beforeEach(() => {
  today = berlinClock(new Date()).day
})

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

/** A statement of the application role, in the business of the north as a person. */
function asApplication(statement: string, userId = 'lena') {
  return database.forTenant({ tenantId: north, userId }, (tx) => tx.execute(sql.raw(statement)))
}

/**
 * Whoever leads blacks out by itself whose the removed records were, a value
 * the log shows with the name of the customer or the number of the document.
 */
function blackOutTies(ties: readonly string[]) {
  return asApplication(`
    insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
      select tenant_id, id, 'old', 'Auf Wunsch', 'lena' from audit_entries
       where table_name in ('dunning_holds', 'maintenance_contracts', 'offer_declines') and operation = 'delete'
         and field in ('customer_id', 'document_id') and old_value = any('{${ties.join(',')}}')`)
}

/** The same of a contract in every entry of its, so that only its offer tells whose it was. */
function blackOutCustomerOf(contract: string) {
  return asApplication(`
    insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
      select tenant_id, id, side, 'Auf Wunsch', 'lena'
        from audit_entries, lateral (values ('old', old_value), ('new', new_value)) as value (side, held)
       where table_name = 'maintenance_contracts' and field = 'customer_id' and held is not null
         and record_id in (select record_id from audit_entries
                            where table_name = 'maintenance_contracts' and field = 'number' and new_value = '${contract}')`)
}

interface Fixture {
  /** The family name of this one, unlike every other test's. */
  readonly family: string
  readonly customer: string
  readonly site: string
  readonly job: string
  readonly invoice: string
  readonly report: string
  readonly attachment: string
  readonly installation: string
}

const hex = (letter: string) => letter.repeat(64)

/**
 * A customer of 2019 with something in every table a deletion reaches, its
 * name and address in each: Ingrid Vossberg, Quittenweg, Vossdorf. Its last
 * invoice is of 2017 and its last report, a booking voucher as well (#1019), of
 * the same year, so that nothing is kept
 * any more; whatever a test needs to hold it, it adds.
 */
async function vossberg(): Promise<Fixture> {
  const family = `Vossberg${newId<'customer'>().slice(-6)}`
  const customer = newId<'customer'>()
  const site = newId<'site'>()
  const job = newId<'job'>()
  const invoice = newId<'document'>()
  const report = newId<'document'>()
  const attachment = newId<'attachment'>()
  const installation = newId<'installation'>()
  const access = newId<'site-access'>()
  const request = newId<'early-start-request'>()
  const pdf = newId<'file'>()
  const payment = newId<'payment'>()

  await admin.query(
    `begin;
     set local app.user_id = 'bruno';
     insert into customers (id, tenant_id, kind, name, email, phone, street, house_number, postal_code, city, notes, created_at)
       values ('${customer}', '${north}', 'private', 'Ingrid ${family}', 'ingrid@${family.toLowerCase()}.example', '040 111 222',
               'Quitten${family}', '3', '21111', 'Dorf${family}', 'Frau ${family} mag keine Anrufe', '2019-02-01');
     insert into sites (id, tenant_id, customer_id, designation, street, house_number, city, notes)
       values ('${site}', '${north}', '${customer}', 'Quitten${family} 3', 'Quitten${family}', '3', 'Dorf${family}', 'Hund der ${family}s im Garten');
     insert into installations (id, tenant_id, site_id, kind, designation)
       values ('${installation}', '${north}', '${site}', 'meter_cabinet', 'Zählerschrank Keller');
     insert into contacts (tenant_id, customer_id, given_name, family_name, email)
       values ('${north}', '${customer}', 'Ingrid', '${family}', 'ingrid@${family.toLowerCase()}.example');
     insert into contacts (tenant_id, site_id, given_name, family_name, phone)
       values ('${north}', '${site}', 'Kurt', '${family}', '040 333');
     insert into communications (tenant_id, customer_id, kind, text, happened_at)
       values ('${north}', '${customer}', 'note', 'Rückruf bei ${family} wegen Angebot', '2019-03-01');
     insert into prospects (tenant_id, name, source, last_contact_on, customer_id, site_id, converted_at)
       values ('${north}', 'Ingrid ${family}', 'referral', '2019-01-15', '${customer}', '${site}', '2019-02-01');
     insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation, description, created_at, closed_at)
       values ('${job}', '${north}', '${customer}', '${site}', 'project', 'completed', 'Küche ${family}',
               'Bei ${family} die Küche', '2019-03-01', '2019-05-01');
     insert into job_notes (tenant_id, job_id, text, written_at)
       values ('${north}', '${job}', 'Frau ${family} öffnet', '2019-04-01');
     insert into appointments (tenant_id, job_id, starts_at, ends_at, note)
       values ('${north}', '${job}', '2019-04-01 08:00+02', '2019-04-01 12:00+02', 'Bei ${family} klingeln');
     insert into tasks (tenant_id, title, notes, due_on, assignee_user_id, customer_id)
       values ('${north}', '${family} anrufen', 'Wegen der Küche ${family}', '2019-04-02', 'bruno', '${customer}');
     insert into site_accesses (id, tenant_id, site_id, designation, hint)
       values ('${access}', '${north}', '${site}', 'Schlüssel ${family}', 'unter der Matte');
     insert into secrets (tenant_id, purpose, sealed, record_id)
       values ('${north}', 'site_access', 'versiegelt', '${access}');
     insert into documents (id, tenant_id, customer_id, job_id, kind, status, number, document_date, subject, intro_text)
       values ('${invoice}', '${north}', '${customer}', '${job}', 'final_invoice', 'draft', 'RE-2017-0001', '2017-06-01',
               'Rechnung ${family}', 'Sehr geehrte Frau ${family}');
     insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit, unit_price_cents, net_cents)
       values ('${north}', '${invoice}', 1, 'Steckdose bei ${family}', 1000, 'piece', 2400, 2400);
     update documents set status = 'issued' where id = '${invoice}';
     insert into documents (id, tenant_id, customer_id, job_id, kind, status, document_date, subject)
       values ('${report}', '${north}', '${customer}', '${job}', 'time_and_material_report', 'draft', '2017-02-01',
               'Bericht ${family}');
     insert into document_snapshots (tenant_id, document_id, content)
       values ('${north}', '${invoice}', '{"recipient": "Ingrid ${family}, Quitten${family} 3"}');
     insert into files (id, tenant_id, sha256, size_bytes, media_type)
       values ('${pdf}', '${north}', '${hex('a')}', 10, 'application/pdf'),
              (default, '${north}', '${hex('b')}', 10, 'image/jpeg');
     insert into document_files (tenant_id, document_id, purpose, file_id)
       values ('${north}', '${invoice}', 'pdf', '${pdf}');
     insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
       values ('${payment}', '${north}', '${customer}', 2856, '2017-06-20', 'outside');
     insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
       values ('${north}', '${payment}', 'invoice', '${invoice}', 2856, '2017-06-20');
     insert into attachments (id, tenant_id, customer_id, title)
       values ('${attachment}', '${north}', '${customer}', 'Foto bei ${family}');
     insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
       values ('${north}', '${attachment}', '${hex('b')}', '${family.toLowerCase()}.jpg', 'image/jpeg', 10);
     insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, document_id)
       values ('${north}', 'document', 'document:${invoice}', 'Elektro Nord', 'ingrid@${family.toLowerCase()}.example', 'Ingrid ${family}',
               'Ihre Rechnung', 'Hallo Frau ${family}', '${invoice}');
     -- Reminders name no document, job or deadline (opengewerk#896): one that
     -- keeps its customer, and one written before that, its customer only in
     -- its cause.
     insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, customer_id)
       values ('${north}', 'customer_reminder', 'kept-with-its-customer:${customer}', 'Elektro Nord',
               'ingrid@${family.toLowerCase()}.example', 'Ingrid ${family}', 'Ihre Prüfung', 'Hallo Frau ${family}', '${customer}'),
              ('${north}', 'customer_reminder', 'customer_reminder:e_check:${customer}:before:2018-01-01', 'Elektro Nord',
               'ingrid@${family.toLowerCase()}.example', 'Ingrid ${family}', 'Ihre Prüfung', 'Hallo Frau ${family}', null);
     -- The mail of a task due hangs on the task alone (GHSA-vjv2-xvpr-pp34).
     insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
       select '${north}', 'task_due', 'task_due:' || id || ':2019-04-02', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
              'Fällig: ${family} anrufen', 'Kunde: Ingrid ${family}', id
         from tasks where title = '${family} anrufen';
     commit;`,
  )
  // Closed in 2019; the trigger that stamps the day a job closes knows only today.
  await admin.query(
    `begin; set local session_replication_role = replica;
     update jobs set closed_at = '2019-05-01' where id = '${job}'; commit;`,
  )
  // Signed on the device in 2017; what the trigger of the signature does is
  // not the subject here.
  await admin.query(
    `begin; set local session_replication_role = replica;
     insert into early_start_requests (id, tenant_id, job_id, signer_name, signed_at, path, content_fingerprint)
       values ('${request}', '${north}', '${job}', 'Ingrid ${family}', '2019-03-02', 'M1,1L2,2', '${hex('c')}');
     insert into document_signatures (tenant_id, document_id, signer_name, signed_at, path, content_fingerprint)
       values ('${north}', '${report}', 'Ingrid ${family}', '2017-02-01', 'M1,1L2,2', '${hex('d')}');
     update documents set status = 'signed' where id = '${report}';
     commit;`,
  )

  return { family, customer, site, job, invoice, report, attachment, installation }
}

/**
 * Every place the name, the mail or the street of the customer still stands,
 * by table and column, but for the street of the site, which stays (#848).
 */
async function tracesOf(family: string): Promise<string[]> {
  const { rows } = await admin.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type in ('text', 'jsonb', 'character varying')
        and table_name in (select tablename from pg_tables where schemaname = 'public')`,
  )
  const found: string[] = []

  for (const row of rows) {
    const hit = await admin.query(
      `select 1 from "${row.table_name}" where "${row.column_name}"::text ~* $1 limit 1`,
      [family],
    )

    if (hit.rowCount === 1) {
      found.push(`${row.table_name}.${row.column_name}`)
    }
  }

  return found.sort()
}

function record(customer: string, values: Record<string, unknown> = {}, who = office) {
  return http()
    .post('/privacy/requests')
    .set('x-test-identity', who)
    .send({ customerId: customer, receivedOn: today, channel: 'email', ...values })
}

interface RequestView {
  request: {
    id: string
    status: string
    answerDueOn: string
    receivedOn: string
    createdBy: string
  }
  customerName: string
  holds: { kind: string; until: string | null }[]
  answer: string | null
  dueOn: string | null
}

function erase(customer: string, who = owner) {
  return http()
    .post('/privacy/erasures')
    .set('x-test-identity', who)
    .send({ kind: 'customer', ids: [customer] })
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
       ($1, 'technician', 'Monteur', $5, false, false), ($2, 'owner', 'Inhaber', $3, true, false)`,
    // Their rights as well: a task goes only to whoever may read what it names.
    [north, south, roles.owner.permissions, roles.office.permissions, roles.technician.permissions],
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

  await readyToInvoice(admin, north)

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from audit_redactions; delete from erasures; delete from erasure_requests; delete from sync_conflicts;
     delete from erasure_automations; delete from mail_outbox; delete from deadlines; delete from tasks;
     delete from payment_allocations; delete from payments; delete from document_files; delete from document_snapshots;
     delete from document_signatures; delete from document_lines; delete from documents;
     delete from attachment_versions; delete from attachments; delete from files;
     delete from early_start_requests; delete from job_notes; delete from appointments; delete from jobs;
     delete from communications; delete from prospects; delete from secrets; delete from site_accesses;
     delete from contacts; delete from installations; delete from sites; delete from customers;
     delete from deadline_settings; delete from article_imports; delete from suppliers; commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a request for deletion (#845)', () => {
  it('is recorded by whoever may change customers, its answer due a month later', async () => {
    const { customer, family } = await vossberg()
    const answer = await record(customer, { receivedOn: '2026-10-31', channel: 'letter' }).expect(
      201,
    )
    const view = answer.body as RequestView

    expect(view.request).toMatchObject({
      status: 'open',
      receivedOn: '2026-10-31',
      answerDueOn: '2026-11-30',
      createdBy: 'bruno',
    })
    expect(view.customerName).toBe(`Ingrid ${family}`)
    expect(view.answer).toBe('erase')

    await record(customer, {}, technician).expect(403)
  })

  it('runs one at a time per customer, and comes neither from the future nor for nobody', async () => {
    const { customer } = await vossberg()

    await record(customer).expect(201)
    expect(refusal(await record(customer).expect(409))).toBe(
      'Für diesen Kunden läuft schon eine Löschanfrage.',
    )
    expect(refusal(await record(customer, { receivedOn: '2999-01-01' }).expect(422))).toContain(
      'Zukunft',
    )
    await record(newId<'customer'>()).expect(404)
  })

  it('is proposed for an answer by a deadline that names nobody', async () => {
    const { customer } = await vossberg()

    await record(customer, { receivedOn: today })
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{
      source_label: string
      due_on: string
      customer_id: string
    }>(
      "select source_label, due_on::text, customer_id from deadlines where kind = 'privacy.erasure_request'",
    )

    expect(rows).toEqual([
      {
        source_label: `Löschanfrage vom ${today.slice(8, 10)}.${today.slice(5, 7)}.${today.slice(0, 4)}`,
        due_on: addMonths(today as IsoDate, 1),
        // On no customer: its task would reach the devices of whoever works
        // for the customer (GHSA-pp52-55hm-2pv7).
        customer_id: null,
      },
    ])
  })

  it('puts its task on no customer, so that it reaches no device of whoever works for them', async () => {
    const { customer } = await vossberg()

    // Came in 25 days ago: due within the week, so the task is made now.
    await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ title: string; customer_id: string | null }>(
      `select t.title, t.customer_id from tasks t join deadlines d on d.task_id = t.id
        where d.kind = 'privacy.erasure_request'`,
    )

    expect(rows).toHaveLength(1)
    expect(rows[0]?.customer_id).toBeNull()
  })

  /** The state of the task of a request for deletion, by the request. */
  async function taskOf(request: string): Promise<string | undefined> {
    const { rows } = await admin.query<{ status: string }>(
      `select t.status from tasks t join deadlines d on d.task_id = t.id
        where d.kind = 'privacy.erasure_request' and d.source_id = $1`,
      [request],
    )

    return rows[0]?.status
  }

  it('has its task done when it is answered by restricting the customer', async () => {
    const { customer } = await vossberg()

    // A document still has to be kept, so the answer is to restrict.
    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, status, number, document_date)
       values ($1, $2, 'final_invoice', 'issued', 'RE-2026-0011', $3)`,
      [north, customer, today],
    )

    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(await taskOf(view.request.id)).toBe('open')

    await http()
      .post(`/privacy/requests/${view.request.id}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    expect(await taskOf(view.request.id)).toBe('done')
  })

  it('has its task done by the next pass when the answer came without it', async () => {
    const { customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(await taskOf(view.request.id)).toBe('open')

    // Answered while the task was not yet at its deadline, in the same pass
    // or before an update: only the request says so.
    await admin.query(
      "update erasure_requests set status = 'restricted', restricted_at = now() where id = $1",
      [view.request.id],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(await taskOf(view.request.id)).toBe('done')
  })

  it('takes the customer off a task the version before made during the update', async () => {
    const { customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    // As the version before 0169 makes it while the update runs: on the customer.
    await admin.query(
      `update tasks set customer_id = $2 where id = (select task_id from deadlines
        where kind = 'privacy.erasure_request' and source_id = $1)`,
      [view.request.id, customer],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ customer_id: string | null; moves: number }>(
      `select t.customer_id,
              (select count(*)::int from audit_entries a
                where a.table_name = 'tasks' and a.record_id = t.id and a.field = 'customer_id'
                  and a.old_value is not null) as moves
         from tasks t join deadlines d on d.task_id = t.id
        where d.kind = 'privacy.erasure_request' and d.source_id = $1`,
      [view.request.id],
    )

    // Off the customer, and logged as a move, so that a device lets it go.
    expect(rows).toEqual([{ customer_id: null, moves: 1 }])
  })

  it('takes the customer off a deadline of the update window that dropped with the answer', async () => {
    const { customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    // Made on the customer by the version before, and answered before a pass
    // of this version took its values over: it drops with the customer on it.
    await admin.query(
      `update deadlines set customer_id = $2
        where kind = 'privacy.erasure_request' and source_id = $1`,
      [view.request.id, customer],
    )
    await admin.query(
      "update erasure_requests set status = 'restricted', restricted_at = now() where id = $1",
      [view.request.id],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ status: string; customer_id: string | null }>(
      `select status, customer_id from deadlines
        where kind = 'privacy.erasure_request' and source_id = $1`,
      [view.request.id],
    )

    expect(rows).toEqual([{ status: 'dropped', customer_id: null }])
  })

  it('leaves a task opened again open while its request runs', async () => {
    const { customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    // Ticked off by mistake: the next pass takes the deadline as done too.
    await admin.query(
      `update tasks set status = 'done' where id = (select task_id from deadlines
        where kind = 'privacy.erasure_request' and source_id = $1)`,
      [view.request.id],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    // Opened again, while the request still waits for its answer.
    await admin.query(
      `update tasks set status = 'open' where id = (select task_id from deadlines
        where kind = 'privacy.erasure_request' and source_id = $1)`,
      [view.request.id],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(await taskOf(view.request.id)).toBe('open')
  })

  it('tells of requests nowhere to whoever reads customers but records no requests', async () => {
    const { customer } = await vossberg()

    await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const reader = JSON.stringify({
      userId: 'gerd',
      tenantId: north,
      roles: ['office'],
      rights: ['customer.read', 'settings.read', 'deadline.read'],
    })
    const overview = await http().get('/privacy').set('x-test-identity', reader).expect(200)
    const kinds = (
      (await http().get('/deadlines?status=all').set('x-test-identity', reader).expect(200))
        .body as { rows: { kind: string }[] }
    ).rows.map((row) => row.kind)

    expect((overview.body as { requests: unknown }).requests).toBeNull()
    expect(kinds).not.toContain('privacy.erasure_request')
    // Whoever leads the business, but here without the right to change
    // customers: no customer of hers is due to go, since that names requests.
    const leading = JSON.stringify({
      userId: 'lena',
      tenantId: north,
      roles: ['owner'],
      rights: ['customer.read', 'settings.read', 'deadline.read'],
    })
    const refused = await http()
      .post('/privacy/erasures')
      .set('x-test-identity', leading)
      .send({ kind: 'customer', ids: [customer] })
      .expect(403)

    expect(JSON.stringify(refused.body)).toContain('Kunden ändern')

    // Nor does she switch the kind on to go by itself, or answer a request.
    await http().put('/privacy/automations/customer').set('x-test-identity', leading).expect(403)

    const running = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { requests: { request: { id: string } }[] }

    await http()
      .post(`/privacy/requests/${running.requests[0]?.request.id ?? ''}/restriction`)
      .set('x-test-identity', leading)
      .expect(403)

    // The office, which records them, sees them.
    const office = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { requests: unknown[] }

    expect(office.requests).toHaveLength(1)
  })

  it('shows the request that runs only to whoever records requests', async () => {
    const { customer } = await vossberg()

    await record(customer).expect(201)
    await http()
      .get(`/privacy/requests?customerId=${customer}`)
      .set('x-test-identity', technician)
      .expect(403)
    await http()
      .get(`/privacy/requests?customerId=${customer}`)
      .set('x-test-identity', office)
      .expect(200)
  })

  it('moves only forwards, and is done only with the deletion of its customer', async () => {
    const { customer } = await vossberg()
    const view = (await record(customer).expect(201)).body as RequestView

    expect(
      await refusedWith(
        asApplication(
          `update erasure_requests set status = 'erased', erased_at = now() where id = '${view.request.id}'`,
        ),
      ),
    ).toContain('erledigt ist sie erst mit dem Löschen ihres Kunden')
    // Somebody who does not lead finds no request to answer.
    await asApplication(
      `update erasure_requests set status = 'restricted', restricted_at = now() where id = '${view.request.id}'`,
      'bruno',
    )
    expect(
      (await admin.query('select status from erasure_requests where id = $1', [view.request.id]))
        .rows,
    ).toEqual([{ status: 'open' }])
  })
})

describe('restricting a customer (#845)', () => {
  it('is the answer while documents still have to be kept, and only for whoever leads', async () => {
    const { customer } = await vossberg()

    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, status, number, document_date)
       values ($1, $2, 'final_invoice', 'issued', 'RE-2026-0009', $3)`,
      [north, customer, today],
    )

    const view = (await record(customer).expect(201)).body as RequestView
    const year = Number(today.slice(0, 4))

    expect(view.answer).toBe('restrict')
    expect(view.holds).toEqual([{ kind: 'retention', until: `${String(year + 8)}-12-31` }])
    expect(view.dueOn).toBe(`${String(year + 9)}-01-01`)

    await http()
      .post(`/privacy/requests/${view.request.id}/restriction`)
      .set('x-test-identity', office)
      .expect(403)

    const restricted = await http()
      .post(`/privacy/requests/${view.request.id}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    expect((restricted.body as RequestView).request.status).toBe('restricted')
  })

  it('is refused while nothing holds the customer or a job is still open', async () => {
    const { customer, job } = await vossberg()
    const view = (await record(customer).expect(201)).body as RequestView

    expect(
      refusal(
        await http()
          .post(`/privacy/requests/${view.request.id}/restriction`)
          .set('x-test-identity', owner)
          .expect(409),
      ),
    ).toContain('gelöscht, nicht gesperrt')

    await admin.query("update jobs set status = 'active' where id = $1", [job])

    expect(
      refusal(
        await http()
          .post(`/privacy/requests/${view.request.id}/restriction`)
          .set('x-test-identity', owner)
          .expect(409),
      ),
    ).toContain('Auftrag offen')
  })

  it('takes the customer and what hangs on it off every device and out of the list', async () => {
    const { customer, site, invoice, installation } = await vossberg()
    // A file that hangs on an appliance of its site alone (#817).
    const appliance = newId<'appliance'>()
    const cord = newId<'attachment'>()

    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, status, number, document_date)
       values ($1, $2, 'final_invoice', 'issued', 'RE-2026-0010', $3)`,
      [north, customer, today],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class)
       values ($1, $2, $3, 'Heizlüfter', 'I')`,
      [appliance, north, site],
    )
    await admin.query(
      "insert into attachments (id, tenant_id, appliance_id, title) values ($1, $2, $3, 'Anschlussleitung')",
      [cord, north, appliance],
    )

    const before = await http().get('/sync?since=0').set('x-test-identity', owner).expect(200)
    const view = (await record(customer).expect(201)).body as RequestView

    await http()
      .post(`/privacy/requests/${view.request.id}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    const after = await http().get('/sync?since=0').set('x-test-identity', owner).expect(200)
    const held = (answer: { body: unknown }, entity: string) =>
      (answer.body as { changes: { entity: string; rows: { id: string }[] }[] }).changes
        .filter((change) => change.entity === entity)
        .flatMap((change) => change.rows.map((row) => row.id))
    const narrowed = (answer: { body: unknown }) =>
      (answer.body as { narrowed: Record<string, string> }).narrowed

    expect(held(before, 'customers')).toContain(customer)
    expect(held(after, 'customers')).not.toContain(customer)
    expect(held(after, 'sites')).not.toContain(site)
    expect(held(after, 'documents')).not.toContain(invoice)
    expect(held(after, 'installations')).not.toContain(installation)
    expect(held(before, 'attachments')).toContain(cord)
    expect(held(after, 'attachments')).not.toContain(cord)
    expect(narrowed(after)['customers']).not.toBe(narrowed(before)['customers'])
    expect(narrowed(after)['on_call_shifts']).toBe(narrowed(before)['on_call_shifts'])

    const listed = await http().get('/customers').set('x-test-identity', owner).expect(200)

    expect((listed.body as { id: string }[]).map((entry) => entry.id)).not.toContain(customer)
  })

  it('narrows every entity a device holds that hangs on a customer', async () => {
    // A column that ties a row to a customer, directly or through what
    // belongs to one; a table a device holds with such a column is either
    // narrowed by a restriction or says here why not (security review of #849).
    const keys = [
      'customer_id',
      'site_id',
      'job_id',
      'document_id',
      'source_document_id',
      'installation_id',
      'appliance_id',
      'defect_id',
      'appointment_id',
      'attachment_id',
      'distribution_board_id',
      'circuit_id',
      'inverter_id',
      'pv_string_id',
      'form_record_id',
    ]
    const { rows } = await admin.query<{ table_name: string }>(
      `select distinct table_name from information_schema.columns
        where table_schema = 'public' and column_name = any($1)`,
      [keys],
    )
    const held = new Set<string>(syncEntities)
    const restricted = { customerIds: [newId<'customer'>()], value: 'restricted:x' }
    const left = rows
      .map((row) => row.table_name)
      .filter((table) => held.has(table) && restrictedOut(restricted, table) === undefined)
      .sort()

    // Two hold no more of a customer than the key of a job, whose row stays
    // off the device: the bookings of a vehicle's stock (#298), and the
    // working time of the staff, which is theirs and goes with #846.
    expect(left).toEqual(['stock_movements', 'time_entries'])
  })

  it('sends the customer no mail any more', async () => {
    // Two customers with an invoice issued the way the office issues one: the
    // one free gets its mail, which shows that the way works, the one
    // restricted gets none.
    const invoiceOf = async (name: string) => {
      const customer = (
        (
          await http()
            .post('/customers')
            .set('x-test-identity', office)
            .send({ kind: 'private', name, ...invoiceable, email: 'post@example.org' })
            .expect(201)
        ).body as { id: string }
      ).id
      const document = (
        (
          await http()
            .post('/documents')
            .set('x-test-identity', office)
            .send({
              customerId: customer,
              kind: 'final_invoice',
              documentDate: today,
              serviceFrom: today,
              serviceUntil: today,
            })
            .expect(201)
        ).body as { id: string }
      ).id

      await http()
        .post(`/documents/${document}/lines`)
        .set('x-test-identity', office)
        .send({
          designation: 'Steckdose',
          quantityMilli: 1000,
          unit: 'piece',
          unitPriceCents: 2400,
        })
        .expect(201)
      await http().post(`/documents/${document}/issue`).set('x-test-identity', owner).expect(201)

      return { customer, document }
    }
    const mailFor = (documentId: string) =>
      documentToCustomer(database, north, {
        kind: 'document',
        documentId,
        request: 'office',
        to: { address: 'post@example.org', name: 'Kunde' },
        attachment: 'pdf',
        requestedBy: 'lena',
      } as never)
    const free = await invoiceOf('Kai Frei')
    const held = await invoiceOf('Ute Gehalten')
    const view = (await record(held.customer).expect(201)).body as RequestView

    await http()
      .post(`/privacy/requests/${view.request.id}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    expect(await mailFor(free.document)).toHaveLength(1)
    expect(await mailFor(held.document)).toEqual([])
  })
})

describe('what is due (#845)', () => {
  it('is a customer with whom nothing runs, three years after its last contact', async () => {
    const { customer, family } = await vossberg()

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ source_label: string; due_on: string }>(
      "select source_label, due_on::text from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    // The last contact is the job closed in May 2019.
    expect(rows).toEqual([
      { source_label: 'Privatkunde, letzter Kontakt 01.05.2019', due_on: '2022-05-01' },
    ])

    const seen = await http().get('/privacy').set('x-test-identity', office).expect(200)

    expect((seen.body as { due: { recordId: string; name: string }[] }).due).toEqual([
      expect.objectContaining({ recordId: customer, name: `Ingrid ${family}` }),
    ])
  })

  it('is no customer with a job open, nor before its documents and its warranty let it go', async () => {
    const { customer, job } = await vossberg()

    await admin.query("update jobs set status = 'active' where id = $1", [job])
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(
      (
        await admin.query(
          "select 1 from deadlines where kind = 'privacy.customer_erasure' and status = 'open'",
        )
      ).rowCount,
    ).toBe(0)

    await admin.query("update jobs set status = 'completed' where id = $1", [job])
    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, status, number, document_date)
       values ($1, $2, 'quote', 'issued', 'AN-2024-0001', '2024-05-01')`,
      [north, customer],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    // Not before the day: the list of deadlines holds no customer years ahead.
    expect(
      (
        await admin.query(
          "select 1 from deadlines where kind = 'privacy.customer_erasure' and status = 'open'",
        )
      ).rowCount,
    ).toBe(0)

    // A quote is a business letter, kept six years from the end of 2024.
    const view = (await record(customer).expect(201)).body as RequestView

    expect(view.holds).toEqual([{ kind: 'retention', until: '2030-12-31' }])
    expect(view.dueOn).toBe('2031-01-01')
  })

  it('is no customer with a credit still owed, and a payment and its refund count as contact (#327)', async () => {
    const { customer } = await vossberg()
    const payment = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
       values ($1, $2, $3, 5000, '2021-03-01', 'outside')`,
      [payment, north, customer],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(
      (
        await admin.query(
          "select 1 from deadlines where kind = 'privacy.customer_erasure' and status = 'open' and source_id = $1",
          [customer],
        )
      ).rowCount,
    ).toBe(0)

    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
       values ($1, $2, 'refund', 5000, '2021-04-01')`,
      [north, payment],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ source_label: string; due_on: string }>(
      "select source_label, due_on::text from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    expect(rows).toEqual([
      { source_label: 'Privatkunde, letzter Kontakt 01.04.2021', due_on: '2024-04-01' },
    ])

    // A payment reversed as a mistake was no contact.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at)
       values ($1, $2, $3, 1000, '2021-06-01', 'outside', '2021-06-01', now())`,
      [newId<'payment'>(), north, customer],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows: still } = await admin.query<{ source_label: string }>(
      "select source_label from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    expect(still).toEqual([{ source_label: 'Privatkunde, letzter Kontakt 01.04.2021' }])

    // What was paid back of one and stayed when it was reversed is money he
    // got (#1319); covered since, it holds nothing up.
    const kept = newId<'payment'>()
    const covering = newId<'payment'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
         values ('${kept}', '${north}', '${customer}', 2000, '2021-05-01', 'outside', '2021-07-02', now(), true),
                ('${covering}', '${north}', '${customer}', 1000, '2021-05-01', 'outside', null, null, false);
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${north}', '${kept}', 'refund', 1000, '2021-07-01');
       insert into payment_allocations (tenant_id, payment_id, kind, claim_payment_id, amount_cents, allocated_on)
         values ('${north}', '${covering}', 'claim', '${kept}', 1000, '2021-07-02');
       commit;`,
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows: later } = await admin.query<{ source_label: string }>(
      "select source_label from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    expect(later).toEqual([{ source_label: 'Privatkunde, letzter Kontakt 01.07.2021' }])
  })

  it('counts a line of the cash book that names the customer as contact, unless it was reversed (#1291)', async () => {
    const { customer } = await vossberg()
    const line = (number: number, on: string, reverses: string | null = null) =>
      admin.query<{ id: string }>(
        `insert into cash_entries (tenant_id, number, kind, "on", amount_cents, customer_id, reverses_id)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [
          north,
          number,
          reverses === null ? 'contribution' : 'reversal',
          on,
          reverses === null ? 100 : -100,
          reverses === null ? customer : null,
          reverses,
        ],
      )

    await line(9_001, '2021-05-03')

    const wrong = (await line(9_002, '2021-08-01')).rows[0]?.id ?? null

    await line(9_003, '2021-08-02', wrong)
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ source_label: string }>(
      "select source_label from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    expect(rows).toEqual([{ source_label: 'Privatkunde, letzter Kontakt 03.05.2021' }])
  })

  it('moves with the months the business sets', async () => {
    const { customer } = await vossberg()

    await admin.query(
      `insert into deadline_settings (tenant_id, kind, interval_months)
       values ($1, 'privacy.customer_erasure', 12)`,
      [north],
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ due_on: string }>(
      "select due_on::text from deadlines where kind = 'privacy.customer_erasure' and source_id = $1",
      [customer],
    )

    expect(rows).toEqual([{ due_on: '2020-05-01' }])
  })
})

describe('deleting a customer (#845)', () => {
  it('empties it and everything of it, keeps the site, and leaves its name nowhere', async () => {
    const { family, customer, site, job, invoice, report, installation } = await vossberg()
    // The same kind of rows of somebody else, which nothing of this touches.
    const neighbour = newId<'customer'>()
    const theirs = newId<'maintenance-contract'>()
    const removed = newId<'maintenance-contract'>()
    const ofTheOffer = newId<'maintenance-contract'>()

    // A customer of the business, the notice on the objection confirmed (#1026).
    await admin.query(
      `update customers set reminder_ground = 'existing_customer', reminder_ground_on = '2024-03-12',
         objection_notice_address = 'vossberg@example.com' where id = $1`,
      [customer],
    )
    // The Mahnwesen (#328): an issued reminder that names her, a hold whose
    // reason does, and the way she is dunned.
    const reminder = newId<'document'>()
    const offer = newId<'document'>()
    const nextDoor = newId<'document'>()

    await admin.query(`
      insert into documents (id, tenant_id, customer_id, kind, status, document_date)
        values ('${reminder}', '${north}', '${customer}', 'dunning_notice', 'draft', '2017-08-01');
      insert into dunning_notices (tenant_id, document_id, level_position, level_name, pay_until, text)
        values ('${north}', '${reminder}', 1, 'Zahlungserinnerung', '2017-08-08',
                'Sehr geehrte Frau ${family}, bitte zahlen Sie bis zum genannten Tag.');
      insert into dunning_notice_invoices (tenant_id, document_id, invoice_id)
        values ('${north}', '${reminder}', '${invoice}');
      update documents set status = 'issued', number = 'MA-2017-0001' where id = '${reminder}';
      insert into dunning_holds (tenant_id, document_id, reason)
        values ('${north}', '${invoice}', 'Frau ${family} war im Urlaub');
      delete from dunning_holds where document_id = '${invoice}';
      insert into dunning_holds (tenant_id, document_id, reason)
        values ('${north}', '${invoice}', 'Frau ${family} bestreitet die Rechnung');
      insert into customer_dunning (tenant_id, customer_id, mode) values ('${north}', '${customer}', 'none');
      -- An offer she declined and wanted after all, and a contract that never
      -- ran: gone as rows before she is, with what they said of her.
      insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
        values ('${offer}', '${north}', '${customer}', 'quote', 'issued', 'AN-2017-0001', '2017-01-15');
      insert into offer_declines (tenant_id, document_id, declined_on, reason)
        values ('${north}', '${offer}', '2017-01-20', 'Frau ${family} ist es zu teuer');
      delete from offer_declines where document_id = '${offer}';
      insert into customers (id, tenant_id, kind, name) values ('${neighbour}', '${north}', 'private', 'Nachbar');
      insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
        values ('${nextDoor}', '${north}', '${neighbour}', 'quote', 'issued', 'AN-2017-0002', '2017-01-15');
      insert into maintenance_contracts (id, tenant_id, customer_id, quote_id, number, designation, starts_on,
                                         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind)
        select each.id::uuid, '${north}', each.customer::uuid, each.quote::uuid, each.number, each.designation,
               '2017-02-01', '2017-02-01', 12, 12, 'none', 1, 'effort'
          from (values ('${removed}', '${customer}', '${offer}', 'WV-2017-0001', 'Wartung bei ${family}'),
                       ('${theirs}', '${neighbour}', '${nextDoor}', 'WV-2017-0002', 'Wartung nebenan'))
            as each (id, customer, quote, number, designation);
      delete from maintenance_contracts where id in ('${removed}', '${theirs}');
      insert into maintenance_contracts (id, tenant_id, customer_id, quote_id, number, designation, starts_on,
                                         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind)
        values ('${ofTheOffer}', '${north}', '${customer}', '${offer}', 'WV-2017-0009', 'Wartung im Haus ${family}',
                '2017-02-01', '2017-02-01', 12, 12, 'none', 1, 'effort');
      delete from maintenance_contracts where id = '${ofTheOffer}';
    `)
    await blackOutTies([customer, invoice, offer])
    await blackOutCustomerOf('WV-2017-0009')
    await record(customer).expect(201)

    const answer = await erase(customer).expect(201)

    expect(
      (
        await admin.query<{ n: number }>(
          `select (select count(*) from dunning_notices where document_id = $1)
                + (select count(*) from dunning_notice_invoices where document_id = $1)
                + (select count(*) from dunning_holds where document_id = $2)
                + (select count(*) from customer_dunning where customer_id = $3) as n`,
          [reminder, invoice, customer],
        )
      ).rows[0]?.n,
    ).toBe('0')
    expect(answer.body).toEqual([
      expect.objectContaining({
        kind: 'customer',
        label: expect.stringMatching(/^Privatkunde auf Löschanfrage vom /) as unknown,
        erasedBy: 'lena',
        automatic: false,
      }),
    ])
    expect((answer.body as { redactions: number }[])[0]?.redactions).toBeGreaterThan(20)

    // The site and its installation stay (#848), without anything of the customer.
    expect(await tracesOf(family)).toEqual(['sites.city', 'sites.designation', 'sites.street'])
    expect(
      (await admin.query('select designation, notes from sites where id = $1', [site])).rows,
    ).toEqual([{ designation: `Quitten${family} 3`, notes: null }])
    expect(
      (await admin.query('select 1 from installations where id = $1', [installation])).rowCount,
    ).toBe(1)

    expect(
      (
        await admin.query<{ operation: string; said: string | null }>(
          `select operation, coalesce(new_value, old_value) as said from audit_entries
            where table_name = 'maintenance_contracts' and record_id = $1 and field = 'designation'
            order by sequence`,
          [theirs],
        )
      ).rows,
    ).toEqual([
      { operation: 'insert', said: 'Wartung nebenan' },
      { operation: 'delete', said: 'Wartung nebenan' },
    ])

    // What travels is an empty row marked as deleted.
    const marked = await admin.query<{ name: string; deleted: boolean }>(
      'select name, deleted_at is not null as deleted from customers where id = $1',
      [customer],
    )

    expect(marked.rows).toEqual([{ name: 'Gelöschter Kunde', deleted: true }])
    expect(
      (
        await admin.query(
          'select reminder_ground, objection_notice_address from customers where id = $1',
          [customer],
        )
      ).rows,
    ).toEqual([{ reminder_ground: null, objection_notice_address: null }])
    expect(
      (
        await admin.query(
          'select count(*)::int as n from documents where id = any($1) and deleted_at is not null',
          [[invoice, report]],
        )
      ).rows,
    ).toEqual([{ n: 2 }])
    expect((await admin.query('select designation from jobs where id = $1', [job])).rows).toEqual([
      { designation: 'Gelöschter Auftrag' },
    ])

    // What stays on the server goes, the files of its documents and its own.
    for (const table of [
      'communications',
      'document_snapshots',
      'document_files',
      'payment_allocations',
      'payments',
      'attachment_versions',
      'files',
      'secrets',
      'prospects',
    ]) {
      expect([table, (await admin.query(`select 1 from ${table}`)).rowCount]).toEqual([table, 0])
    }

    // The outbox is the foundation's: the mail stays, empty, and goes nowhere.
    expect(
      (await admin.query('select recipient_address, subject, status from mail_outbox')).rows,
    ).toEqual(
      Array.from({ length: 4 }, () => ({ recipient_address: '', subject: '', status: 'failed' })),
    )

    // The request is done, and the chain of the log checks out.
    expect(
      (await admin.query('select status from erasure_requests where customer_id = $1', [customer]))
        .rows,
    ).toEqual([{ status: 'erased' }])

    const chain = await admin.query<{ problem: string | null }>(
      'select problem from verify_audit_chain($1)',
      [north],
    )

    expect(chain.rows.filter((row) => row.problem !== null)).toEqual([])
  })

  it('keeps a line of the cash book that names the customer, which holds nobody (#1291)', async () => {
    const { customer } = await vossberg()

    await admin.query(
      `insert into cash_entries (tenant_id, number, kind, "on", amount_cents, customer_id)
       values ($1, 9101, 'contribution', '2021-05-03', 100, $2)`,
      [north, customer],
    )
    await record(customer).expect(201)
    // Emptied, and the line stays as a book does.
    await erase(customer).expect(201)

    const { rows: kept } = await admin.query<{ name: string; lines: number }>(
      `select c.name, (select count(*)::int from cash_entries e where e.customer_id = c.id) as lines
         from customers c where c.id = $1`,
      [customer],
    )

    expect(kept).toEqual([{ name: 'Gelöschter Kunde', lines: 1 }])
  })

  // A file named by a value and not by a key (opengewerk#911): the files of a
  // price list import, and the logo in what a document of another customer
  // wrote. The keys onto `files` do not hold them.
  async function namedByValues(pdf: string, photo: string): Promise<string> {
    const { rows: suppliers } = await admin.query<{ id: string }>(
      `insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id`,
      [north],
    )
    const { rows: others } = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'business', 'Logo GmbH') returning id`,
      [north],
    )
    const { rows: documents } = await admin.query<{ id: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date)
       values ($1, $2, 'quote', '2026-10-01') returning id`,
      [north, others[0]?.id],
    )

    await admin.query(
      'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
      [
        north,
        documents[0]?.id,
        JSON.stringify({
          issuer: { logo: { fileId: newId(), sha256: photo, mediaType: 'image/jpeg' } },
        }),
      ],
    )

    return (
      await admin.query<{ id: string }>(
        `insert into article_imports (tenant_id, supplier_id, files, valid_from)
         values ($1, $2, $3, '2026-10-01') returning id`,
        [north, suppliers[0]?.id, JSON.stringify([{ name: 'preise.001', sha256: pdf, bytes: 10 }])],
      )
    ).rows[0]?.id as string
  }

  it('keeps a file of its documents or its own that an import or another document still names by a value', async () => {
    const { customer } = await vossberg()

    await namedByValues(hex('a'), hex('b'))
    await record(customer).expect(201)
    await erase(customer).expect(201)

    // The PDF of its invoice, named by the import, and the photo of its
    // archive, named as the logo of another document.
    expect(
      (
        await admin.query('select sha256 from files where sha256 = any($1) order by sha256', [
          [hex('a'), hex('b')],
        ])
      ).rows,
    ).toEqual([{ sha256: hex('a') }, { sha256: hex('b') }])
  })

  it('is for whoever leads the business, at the route and in the database', async () => {
    const { customer } = await vossberg()

    await record(customer).expect(201)
    await erase(customer, office).expect(403)

    expect(
      await refusedWith(
        asApplication(
          `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
           values ('${north}', 'customer', '${customer}', 'Privatkunde', false, 0, 'bruno')`,
          'bruno',
        ),
      ),
    ).toContain('row-level security')
  })

  it('goes where a payment of it was put to a transaction of the bank, which stays settled and tells nothing (#333)', async () => {
    const { customer } = await vossberg()
    const [payment, account, statement, transaction] = [
      newId<'payment'>(),
      newId<'bank-account'>(),
      newId<'bank-statement'>(),
      newId<'bank-transaction'>(),
    ]

    // The statement in a transaction of its own: the log knows its rows by
    // themselves then, as those read in before 0213.
    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${payment}', '${north}', '${customer}', 5000, '2019-03-01', 'outside');
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${north}', '${payment}', 'refund', 5000, '2019-03-02');
       insert into bank_accounts (id, tenant_id, iban, name)
         values ('${account}', '${north}', 'DE02120300000000202051', 'Girokonto');
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${'b'.repeat(64)}', 10, 'application/xml') on conflict do nothing;
       insert into bank_statements (id, tenant_id, file_sha256, file_name, made_on)
         values ('${statement}', '${north}', '${'b'.repeat(64)}', 'auszug.xml', current_date);
       commit;
       insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, partner_iban, purpose)
         values ('${transaction}', '${north}', '${account}', '${statement}', '${'c'.repeat(64)}', '2019-03-01', 5000, 'Karla Vossberg', 'DE89370400440532013000', 'Anzahlung Vossberg');
       insert into bank_links (tenant_id, transaction_id, amount_cents, made, payment_id)
         values ('${north}', '${transaction}', 5000, false, '${payment}');`,
    )

    // One of which the bank knows the refund alone, the payment came in cash.
    const [repaid, refund, out] = [
      newId<'payment'>(),
      newId<'payment-allocation'>(),
      newId<'bank-transaction'>(),
    ]

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${repaid}', '${north}', '${customer}', 3000, '2019-02-01', 'outside');
       insert into payment_allocations (id, tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${refund}', '${north}', '${repaid}', 'refund', 3000, '2019-02-02');
       insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, partner_iban, purpose)
         values ('${out}', '${north}', '${account}', '${statement}', '${'d'.repeat(64)}', '2019-02-02', -3000, 'Karla Vossberg', 'DE89370400440532013000', 'Zurück an Vossberg');
       insert into bank_links (tenant_id, transaction_id, amount_cents, made, allocation_id)
         values ('${north}', '${out}', -3000, false, '${refund}');`,
    )

    // Of a payment reversed: put to it by mistake, one belongs to somebody else, with what was
    // paid back of it; what was paid back and stays so is still the customer's.
    const reversed = async (day: string, amount: number, name: string, kept = false) => {
      const [of, back, id] = [
        newId<'payment'>(),
        newId<'payment-allocation'>(),
        newId<'bank-transaction'>(),
      ]
      const [cents, refund] = [Math.abs(amount), amount < 0]

      await admin.query(
        `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
           values ('${of}', '${north}', '${customer}', ${String(cents)}, '${day}', 'outside', '${day}', '${day}T09:00:00Z', ${String(kept)});
         insert into payment_allocations (id, tenant_id, payment_id, kind, amount_cents, allocated_on)
           values ('${back}', '${north}', '${of}', 'refund', ${String(cents)}, '${day}');
         insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, purpose)
           values ('${id}', '${north}', '${account}', '${statement}', '${id.replaceAll('-', '').repeat(2)}', '${day}', ${String(amount)}, '${name}', 'Betrag ${name}');
         insert into bank_links (tenant_id, transaction_id, amount_cents, made, payment_id, allocation_id)
           values ('${north}', '${id}', ${String(amount)}, false, ${refund ? 'null' : `'${of}'`}, ${refund ? `'${back}'` : 'null'});`,
      )

      if (kept) {
        // Covered by another payment, or the claim on it would hold the customer.
        const covering = newId<'payment'>()

        await admin.query(
          `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
             values ('${covering}', '${north}', '${customer}', ${String(cents)}, '${day}', 'outside');
           insert into payment_allocations (tenant_id, payment_id, kind, claim_payment_id, amount_cents, allocated_on)
             values ('${north}', '${covering}', 'claim', '${of}', ${String(cents)}, '${day}');`,
        )
      }

      return id
    }
    const theirs = [
      await reversed('2019-01-05', 700, 'Ottokar Lindner'),
      await reversed('2019-01-04', -600, 'Ottokar Lindner'),
    ]
    const stays = await reversed('2019-01-03', -500, 'Karla Vossberg', true)
    // And two booked by hand on the customer, one of them reversed.
    const byHand = async (day: string, cents: number, name: string, undone = false) => {
      const [entry, id] = [newId<'journal-entry'>(), newId<'bank-transaction'>()]
      const booked = (number: number, columns: string, values: string) =>
        `insert into journal_entries (tenant_id, chart, year, number, booked_on, document_date, text, ${columns})
           values ('${north}', 'skr03', 2019, ${String(number)}, '${day}', '${day}', 'Vortrag Vossberg', ${values});`

      await admin.query(
        `begin; set local session_replication_role = replica;
         ${booked(undone ? 9_001 : 9_003, 'id, kind, customer_id', `'${entry}', 'opening', '${customer}'`)}
         ${undone ? booked(9_002, 'kind, reverses_id', `'reversal', '${entry}'`) : ''}
         commit;`,
      )
      await admin.query(
        `insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, purpose)
           values ('${id}', '${north}', '${account}', '${statement}', '${id.replaceAll('-', '').repeat(2)}', '${day}', ${String(cents)}, '${name}', 'Betrag ${name}');
         insert into bank_links (tenant_id, transaction_id, amount_cents, made, journal_entry_id)
           values ('${north}', '${id}', ${String(cents)}, false, '${entry}');`,
      )

      return id
    }
    const opened = await byHand('2019-01-02', 400, 'Karla Vossberg')

    theirs.push(await byHand('2019-01-01', 300, 'Ottokar Lindner', true))

    const logged = async (id: string) =>
      JSON.stringify(
        (
          await admin.query(
            `select field, old_value, new_value from audit_entries
              where table_name = 'bank_transactions' and record_id = $1`,
            [id],
          )
        ).rows,
      )
    const read = async () =>
      (
        await request(app.getHttpServer())
          .get('/bank?show=all&page=0')
          .set('x-test-identity', owner)
          .expect(200)
      ).body as { openTotal: number; transactions: Record<string, unknown>[] }

    expect((await read()).transactions).toMatchObject([
      {
        partnerName: 'Karla Vossberg',
        partnerIban: 'DE89370400440532013000',
        purpose: 'Anzahlung Vossberg',
      },
      { partnerName: 'Karla Vossberg', purpose: 'Zurück an Vossberg' },
      { partnerName: 'Ottokar Lindner' },
      { partnerName: 'Ottokar Lindner' },
      { partnerName: 'Karla Vossberg' },
      { partnerName: 'Karla Vossberg' },
      { partnerName: 'Ottokar Lindner' },
    ])
    expect(await logged(transaction)).toContain('Karla Vossberg')
    expect(await logged(out)).toContain('Zurück an Vossberg')
    await record(customer).expect(201)

    const gone = await erase(customer)

    expect([gone.status, gone.body]).toEqual([201, expect.anything()])

    const bank = await read()

    // Open again are those that belong to somebody else.
    expect(bank.openTotal).toBe(3)
    // Each by its id: emptied, one looks like the other.
    expect(bank.transactions).toMatchObject([
      { id: transaction, partnerName: null, partnerIban: null, purpose: '', openCents: 0 },
      { id: out, partnerName: null, partnerIban: null, purpose: '', openCents: 0 },
      { id: theirs[0], partnerName: 'Ottokar Lindner', openCents: 700 },
      { id: theirs[1], partnerName: 'Ottokar Lindner', openCents: -600 },
      { id: stays, partnerName: null, purpose: '', openCents: 0 },
      { id: opened, partnerName: null, purpose: '', openCents: 0 },
      { id: theirs[2], partnerName: 'Ottokar Lindner', openCents: 300 },
    ])
    // Nor in what it was put to.
    expect(JSON.stringify(bank)).not.toContain('Vossberg')

    // Nor after letting go of what only was put to it, which is refused.
    for (const each of bank.transactions.filter((one) => one['partnerName'] === null)) {
      const [link] = each['links'] as { id: string; hidden: boolean }[]

      expect(link?.hidden).toBe(true)
      await request(app.getHttpServer())
        .delete(`/bank/transactions/${String(each['id'])}/links/${link?.id ?? ''}`)
        .set('x-test-identity', owner)
        .expect(422)
    }

    expect(await read()).toEqual(bank)

    // Nor in the change log, also of what nobody has booked anew.
    for (const id of [transaction, out, stays, opened, ...theirs]) {
      expect(await logged(id)).not.toMatch(/Vossberg|Lindner|DE89370400440532013000/)
    }
  })

  it('leaves of what the bank told only what is booked for others as a whole (#333)', async () => {
    const { customer } = await vossberg()
    const [other, account, statement] = [
      newId<'customer'>(),
      newId<'bank-account'>(),
      newId<'bank-statement'>(),
    ]

    await admin.query(
      `begin; set local app.user_id = 'test';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Rosa Bleibt');
       insert into bank_accounts (id, tenant_id, iban, name)
         values ('${account}', '${north}', 'DE27100777770209299700', 'Zweitkonto');
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${north}', '${'e'.repeat(64)}', 10, 'application/xml') on conflict do nothing;
       insert into bank_statements (id, tenant_id, file_sha256, file_name, made_on)
         values ('${statement}', '${north}', '${'e'.repeat(64)}', 'zwei.xml', current_date);
       commit;`,
    )

    let number = 9_100
    /** A part of a transaction: the column of its link, and the row made for it. */
    const paid = (whose: string, cents: number, reversed = false) => {
      const id = newId<'payment'>()

      return {
        column: 'payment_id',
        id,
        cents,
        // Paid back as far as it counts, or the credit would hold the customer.
        sql: `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at)
                values ('${id}', '${north}', '${whose}', ${String(cents)}, '2019-04-01', 'outside', ${reversed ? "'2019-04-02', '2019-04-02T09:00:00Z'" : 'null, null'});
              ${reversed ? '' : `insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on) values ('${north}', '${id}', 'refund', ${String(cents)}, '2019-04-02');`}`,
      }
    }
    const refunded = (whose: string, cents: number) => {
      const [of, id] = [paid(whose, cents, true), newId<'payment-allocation'>()]

      return {
        column: 'allocation_id',
        id,
        cents: -cents,
        sql: `${of.sql} insert into payment_allocations (id, tenant_id, payment_id, kind, amount_cents, allocated_on)
                values ('${id}', '${north}', '${of.id}', 'refund', ${String(cents)}, '2019-04-02');`,
      }
    }
    // Its invoice is not needed here, and the keys do not look.
    const toSupplier = (cents: number) => {
      const id = newId<'incoming-payment'>()

      return {
        column: 'incoming_payment_id',
        id,
        cents: -cents,
        sql: `insert into incoming_payments (id, tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
                values ('${id}', '${north}', '${newId()}', '2019-04-01', ${String(cents)}, 0, '${newId()}');`,
      }
    }
    const byHand = (whose: string | null, cents: number) => {
      const id = newId<'journal-entry'>()

      number += 1

      return {
        column: 'journal_entry_id',
        id,
        cents,
        sql: `insert into journal_entries (id, tenant_id, chart, year, number, kind, booked_on, document_date, text, customer_id)
                values ('${id}', '${north}', 'skr03', 2019, ${String(number)}, 'opening', '2019-04-01', '2019-04-01', 'Von Hand', ${whose === null ? 'null' : `'${whose}'`});`,
      }
    }
    // What it is put to, and whether the page and the log tell of it after the erasure.
    const cases = [
      ['Neben anderem', 1_000, [paid(customer, 400), paid(other, 600)], false, false],
      ['Ganz auf andere', 1_000, [paid(customer, 1_000, true), paid(other, 1_000)], true, true],
      ['An Lieferanten', -1_000, [refunded(customer, 1_000), toSupplier(1_000)], true, true],
      ['Von Hand', 1_000, [paid(customer, 1_000, true), byHand(other, 1_000)], true, true],
      ['Auf ein Konto', 1_000, [paid(customer, 1_000, true), byHand(null, 1_000)], false, false],
      ['Ohne Buchung', 1_000, [paid(customer, 1_000, true)], false, false],
      [
        'Ein Teil auf ein Konto',
        1_000,
        [paid(customer, 400, true), byHand(null, 400), paid(other, 600)],
        false,
        false,
      ],
      // Somebody has to book it, on an account perhaps, and the log would tell of it for ever.
      ['Noch offen', 1_000, [paid(customer, 1_000, true)], true, false],
      ['Nie dort', 1_000, [paid(other, 1_000)], true, true],
    ] as const
    const made = new Map<string, string>()

    for (const [name, cents, parts] of cases) {
      const id = newId<'bank-transaction'>()

      made.set(name, id)
      await admin.query(
        `begin; set local session_replication_role = replica; ${parts.map((each) => each.sql).join('\n')} commit;`,
      )
      await admin.query(
        `insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, partner_iban, purpose, ignored)
           values ('${id}', '${north}', '${account}', '${statement}', '${id.replaceAll('-', '').repeat(2)}', '2019-04-01', ${String(cents)}, '${name}', 'DE89370400440532013000', 'Betrag', ${String(name === 'Ohne Buchung')});
         ${parts
           .map(
             (each) =>
               `insert into bank_links (tenant_id, transaction_id, amount_cents, made, ${each.column})
                  values ('${north}', '${id}', ${String(each.cents)}, false, '${each.id}');`,
           )
           .join('\n')}`,
      )
    }

    const told = async () => {
      const page = (
        await request(app.getHttpServer())
          .get('/bank?show=all&page=0')
          .set('x-test-identity', owner)
          .expect(200)
      ).body as {
        transactions: {
          id: string
          partnerName: string | null
          partnerIban: string | null
          purpose: string
        }[]
      }
      const { rows } = await admin.query<{ record_id: string; field: string }>(
        `select distinct record_id, field from audit_entries
          where table_name = 'bank_transactions'
            and field in ('partner_name', 'partner_iban', 'purpose')
            and (old_value is not null or new_value is not null)
            and record_id = any($1)
          order by field`,
        [[...made.values()]],
      )

      // Each has to be there, emptied or not: the statement of the bank keeps it.
      return cases.map(([name]) => {
        const row = page.transactions.find((each) => each.id === made.get(name))

        return [
          name,
          row && [row.partnerName, row.partnerIban, row.purpose],
          rows.filter((each) => each.record_id === made.get(name)).map(({ field }) => field),
        ]
      })
    }
    const asOf = (name: string, shown: boolean) =>
      shown ? [name, 'DE89370400440532013000', 'Betrag'] : [null, null, '']
    const inLog = (kept: boolean) => (kept ? ['partner_iban', 'partner_name', 'purpose'] : [])

    expect(await told()).toEqual(cases.map(([name]) => [name, asOf(name, true), inLog(true)]))
    await record(customer).expect(201)

    const gone = await erase(customer)

    expect([gone.status, gone.body]).toEqual([201, expect.anything()])
    expect(await told()).toEqual(
      cases.map(([name, , , page, log]) => [name, asOf(name, page), inLog(log)]),
    )
  })

  it('lets a question about a document of it wait while it goes, and refuses it then (#326)', async () => {
    const { customer, invoice } = await vossberg()

    await record(customer).expect(201)

    const stopped = holdQuery((statement) => /delete from inquiries/i.test(statement))
    const gone = erase(customer).then((answer) => answer)

    await stopped.reached

    const asked = request(app.getHttpServer())
      .post('/inquiries')
      .set('x-test-identity', owner)
      .send({ subject: 'document', id: invoice, body: 'Zahlt Ingrid Vossberg?' })
      .then((answer) => answer)

    await waitingForProcess(admin, stopped.holder(), asked)
    stopped.release()
    expect([(await gone).status, (await asked).status]).toEqual([201, 422])
    expect((await admin.query('select 1 from inquiries')).rowCount).toBe(0)
  })

  it('refuses a customer that something holds or that is not due, and deletes none of those asked for', async () => {
    const { family, customer, job } = await vossberg()

    expect(refusal(await erase(customer).expect(409))).toBe(
      'Ein ausgewählter Kunde ist noch nicht zum Löschen fällig.',
    )

    await record(customer).expect(201)
    await admin.query("update jobs set status = 'active' where id = $1", [job])

    expect(refusal(await erase(customer).expect(409))).toBe(
      'Ein ausgewählter Kunde bleibt noch: Ein Auftrag ist noch offen.',
    )
    expect(
      (await admin.query('select name from customers where id = $1', [customer])).rows,
    ).toEqual([{ name: `Ingrid ${family}` }])
  })

  it('refuses a customer somebody had contact with after the last pass of the deadlines, unless it asked (#1330)', async () => {
    const { family, customer } = await vossberg()

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    await admin.query(
      `insert into cash_entries (tenant_id, number, kind, "on", amount_cents, customer_id)
       values ($1, 9100, 'contribution', $2, 100, $3)`,
      [north, today, customer],
    )

    expect(refusal(await erase(customer).expect(409))).toBe(
      'Ein ausgewählter Kunde ist noch nicht zum Löschen fällig.',
    )
    expect(
      (await admin.query('select name from customers where id = $1', [customer])).rows,
    ).toEqual([{ name: `Ingrid ${family}` }])

    await record(customer).expect(201)
    expect((await erase(customer)).status).toBeLessThan(300)
    // The protocol names the day it went by: that of the request, and not the one kept before.
    expect(
      (
        await admin.query('select due_on::text as due from erasures where record_id = $1', [
          customer,
        ])
      ).rows,
    ).toEqual([{ due: today }])
  })

  it('lets nobody who does not lead open the locks for a customer', async () => {
    const { customer, invoice } = await vossberg()

    // One transaction, as a deletion would run: the line of the protocol is
    // refused, and with it everything after it.
    const attempt = database.forTenant({ tenantId: north, userId: 'bruno' }, async (tx) => {
      await tx.execute(
        sql.raw(`insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
                 values ('${north}', 'customer', '${customer}', 'Privatkunde', false, 0, 'bruno')`),
      )
      await tx.execute(sql.raw(`delete from communications where customer_id = '${customer}'`))
      await tx.execute(sql.raw(`update documents set subject = 'x' where id = '${invoice}'`))
    })

    expect(await refusedWith(attempt)).toContain('row-level security')
    expect(
      await refusedWith(
        asApplication(`delete from communications where customer_id = '${customer}'`, 'bruno'),
      ),
    ).toContain('Eintrag im Verlauf')
    expect(
      (
        await admin.query('select count(*)::int as n from communications where customer_id = $1', [
          customer,
        ])
      ).rows,
    ).toEqual([{ n: 1 }])
    expect(
      (await admin.query('select subject from documents where id = $1', [invoice])).rows,
    ).toEqual([{ subject: expect.stringMatching(/^Rechnung /) as unknown }])
  })

  it('opens the locks for nothing else: outside a deletion they hold as before', async () => {
    const { customer, invoice } = await vossberg()

    for (const [statement, sentence] of [
      [`delete from communications where customer_id = '${customer}'`, 'Eintrag im Verlauf'],
      [`update job_notes set text = 'x'`, 'Notiz am Auftrag'],
      [`update early_start_requests set signer_name = 'x'`, 'früheren Beginn'],
      [`update document_signatures set signer_name = 'x'`, 'Unterschrift'],
      [`delete from document_files where document_id = '${invoice}'`, 'festgeschriebenen Beleg'],
      [
        `delete from document_snapshots where document_id = '${invoice}'`,
        'festgeschriebenen Beleg',
      ],
      [
        `update document_lines set designation = 'x' where document_id = '${invoice}'`,
        'Positionen',
      ],
      [`update documents set subject = 'x' where id = '${invoice}'`, 'festgeschriebener Beleg'],
    ] as const) {
      expect([statement, await refusedWith(asApplication(statement))]).toEqual([
        statement,
        expect.stringContaining(sentence),
      ])
    }
  })

  it('keeps its protocol: the count is set in its own transaction and never after', async () => {
    const { customer } = await vossberg()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(await refusedWith(asApplication('update erasures set redactions = 0'))).toContain(
      'wird nicht geändert',
    )
  })

  it('closes the locks again once the deletion is done', async () => {
    const { customer, invoice } = await vossberg()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(
      await refusedWith(
        asApplication(`update documents set subject = 'x' where id = '${invoice}'`),
      ),
    ).toContain('festgeschriebener Beleg')
  })

  it('goes by itself when the business set it to, in the name of who did', async () => {
    const { family, customer } = await vossberg()

    await http().put('/privacy/automations/customer').set('x-test-identity', owner).expect(200)
    // What a deadline does waits for the morning of its day: the pass runs at noon.
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    const { rows } = await admin.query<{ automatic: boolean; created_by: string }>(
      "select automatic, created_by from erasures where kind = 'customer' and record_id = $1",
      [customer],
    )

    expect(rows).toEqual([{ automatic: true, created_by: 'lena' }])
    expect(await tracesOf(family)).toEqual(['sites.city', 'sites.designation', 'sites.street'])
  })

  /** How often a customer went by itself; the row stays, emptied: invoices of his are still to be kept. */
  const goneByItself = async (customer: string) =>
    (
      await admin.query(
        "select 1 from erasures where kind = 'customer' and record_id = $1 and automatic",
        [customer],
      )
    ).rowCount

  it('tries a customer again that a job kept from going by itself, once the job is gone (#1330)', async () => {
    const { customer } = await vossberg()
    const job = newId<'job'>()
    // His row stays, emptied: invoices of his are still to be kept.
    const deleted = async () =>
      (
        await admin.query(
          "select 1 from erasures where kind = 'customer' and record_id = $1 and automatic",
          [customer],
        )
      ).rowCount

    await http().put('/privacy/automations/customer').set('x-test-identity', owner).expect(200)

    // Between the list of what is due and the lock of the customer.
    const locking = holdQuery(
      (text, values) =>
        text.startsWith('select id from customers where id =') && values.includes(customer),
    )
    const pass = runDeadlinesOf({ database }, north, inTheMorningOf(today)).then(
      () => 'went through',
      (error: unknown) => String(error),
    )

    await locking.reached
    await admin.query(
      `begin; set local app.user_id = 'bruno';
       insert into jobs (id, tenant_id, customer_id, kind, designation)
         values ('${job}', '${north}', '${customer}', 'project', 'Doch noch etwas');
       commit;`,
    )
    locking.release()
    // Once it holds him, the pass asks again what is due (#1310), and leaves alone what is not.
    expect(await pass).toBe('went through')
    expect(await deleted()).toBe(0)

    await admin.query(
      `begin; set local session_replication_role = replica; delete from jobs where id = '${job}'; commit;`,
    )
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    expect(await deleted()).toBe(1)
  })

  it('goes by itself for a customer a job kept when the business switched it on, once the job is gone (#1335)', async () => {
    const { customer } = await vossberg()
    const job = newId<'job'>()
    const pass = () => runDeadlinesOf({ database }, north, inTheMorningOf(today))

    // Proposed, and then kept by a new job: his deadline drops.
    await pass()
    await admin.query(
      `begin; set local app.user_id = 'bruno';
       insert into jobs (id, tenant_id, customer_id, kind, designation)
         values ('${job}', '${north}', '${customer}', 'project', 'Doch noch etwas');
       commit;`,
    )
    await pass()
    expect(
      (await admin.query('select status from deadlines where source_id = $1', [customer])).rows,
    ).toEqual([{ status: 'dropped' }])

    await http().put('/privacy/automations/customer').set('x-test-identity', owner).expect(200)
    await admin.query(
      `begin; set local session_replication_role = replica; delete from jobs where id = '${job}'; commit;`,
    )
    await pass()
    expect(await goneByItself(customer)).toBe(1)
  })

  it('goes by itself for a customer whose deadline was done when the business switched it on, once it is open again (#1335)', async () => {
    const { customer } = await vossberg()
    const pass = () => runDeadlinesOf({ database }, north, inTheMorningOf(today))

    await pass()

    const { rows } = await admin.query<{ id: string; due_on: string }>(
      'select id, due_on::text from deadlines where source_id = $1',
      [customer],
    )
    const deadline = `/deadlines/${String(rows[0]?.id)}`

    await http()
      .post(`${deadline}/done`)
      .set('x-test-identity', owner)
      .send({ dueOn: rows[0]?.due_on })
      .expect(201)
    await http().put('/privacy/automations/customer').set('x-test-identity', owner).expect(200)
    await pass()
    expect(await goneByItself(customer)).toBe(0)

    await http().post(`${deadline}/reopen`).set('x-test-identity', owner).expect(201)
    await pass()
    expect(await goneByItself(customer)).toBe(1)
  })

  /** Until a statement waits for the one held, and for no other. */
  const heldUpBy = (held: HeldQuery) =>
    vi.waitFor(async () => {
      const waiting = await admin.query(
        'select 1 from pg_stat_activity where $1 = any (pg_blocking_pids(pid))',
        [held.holder()],
      )

      expect(waiting.rowCount).toBe(1)
    })

  it('is switched on while somebody deletes a customer by hand, and neither fails (#1335)', async () => {
    const { customer } = await vossberg()

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    // The line of the protocol is written, and with it the write locks are taken.
    const held = holdQuery((text) =>
      /^update "?deadlines"? set "?source_label"?/i.test(text.trim()),
    )
    const deleted = http()
      .post('/privacy/erasures')
      .set('x-test-identity', owner)
      .send({ kind: 'customer', ids: [customer] })
      .then((answer) => answer.status)

    await held.reached

    const switched = http()
      .put('/privacy/automations/customer')
      .set('x-test-identity', owner)
      .then((answer) => answer.status)

    await heldUpBy(held).finally(held.release)
    expect(await deleted).toBe(201)
    expect(await switched).toBe(200)
  })

  it('is switched on while a pass is about to claim a deadline, and neither fails (#1335)', async () => {
    const { customer } = await vossberg()
    const pass = () => runDeadlinesOf({ database }, north, inTheMorningOf(today))

    // The deadlines first, at an hour before any is claimed.
    await runDeadlinesOf({ database }, north, new Date(`${today}T02:00:00Z`))

    const held = holdQuery((text) => /^update "deadlines" set "reminded_for"/.test(text))
    const switched = http()
      .put('/privacy/automations/customer')
      .set('x-test-identity', owner)
      .then((answer) => answer.status)

    await held.reached

    const going = pass().then(
      () => 'went through',
      (error: unknown) => String(error),
    )

    await heldUpBy(held).finally(held.release)
    expect(await switched).toBe(200)
    expect(await going).toBe('went through')
    await pass()
    expect(await goneByItself(customer)).toBe(1)
  })

  // A mail to the customer checks its key onto him with a share lock and then
  // waits for the write locks of the business. The pass claimed the deadline
  // of the deletion with those, and would then wait for the customer
  // (opengewerk#1174). It locks him first, as a deletion by hand does.
  it('goes by itself without a deadlock against a mail to the customer that is being written (#1174)', async () => {
    const { customer } = await vossberg()

    await http().put('/privacy/automations/customer').set('x-test-identity', owner).expect(200)

    const mailing = await admin.connect()
    let broken = false

    try {
      await mailing.query('begin')
      // The pass looks for a deadlock first, so that it is the one broken off.
      await mailing.query("set local deadlock_timeout = '10s'")
      await mailing.query("select set_config('app.tenant_id', $1, true)", [north])
      await mailing.query('select id from customers where id = $1 for key share', [customer])

      const running = runDeadlinesOf({ database }, north, inTheMorningOf(today))

      await untilWaiting(admin, running)
      await mailing.query('select public.file_naming_lock($1::uuid)', [north])
      await mailing.query('commit')
      await running
    } catch (error) {
      await mailing.query('rollback').catch(() => {
        broken = true
      })

      throw error
    } finally {
      mailing.release(broken)
    }

    expect(
      (
        await admin.query<{ automatic: boolean }>(
          "select automatic from erasures where kind = 'customer' and record_id = $1",
          [customer],
        )
      ).rows,
    ).toEqual([{ automatic: true }])
  })

  // A conflict of the sync keeps what a device wanted to write, what it had
  // seen and what the server had, values of its record as well
  // (GHSA-6c73-4mm5-wv3m): the deletion empties those about what it empties,
  // open or resolved, and leaves the others.
  it('empties the conflicts of the sync about what it empties, and leaves the others', async () => {
    const { family, customer, site, job, invoice } = await vossberg()
    const neighbourFamily = `Nachbar${newId<'customer'>().slice(-6)}`
    const neighbour = newId<'customer'>()

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name)
         values ('${neighbour}', '${north}', 'private', 'Ingrid ${neighbourFamily}');
       commit;`,
    )
    const conflict = async (entity: string, recordId: string, named: string, resolved = false) => {
      const id = newId()

      await admin.query(
        `insert into sync_conflicts (id, tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at, resolved_at)
           values ($1, $2, uuidv7(), $3, $4, 'changed_elsewhere', '{name}', $5, $6, $7,
                   'telefon-tom', 'tom', now(), case when $8::boolean then now() end)`,
        [
          id,
          north,
          entity,
          recordId,
          JSON.stringify({ name: `Ingrid ${named} neu` }),
          JSON.stringify({ name: `Ingrid ${named}` }),
          JSON.stringify({ name: `Ingrid ${named}, Quitten${named} 3` }),
          resolved,
        ],
      )

      return id
    }
    const emptied = [
      await conflict('customers', customer, family),
      await conflict('jobs', job, family),
      await conflict('documents', invoice, family, true),
      await conflict('sites', site, family),
    ]
    const others = [
      await conflict('customers', neighbour, neighbourFamily),
      // The record of another table under the key of one it empties.
      await conflict('jobs', customer, family),
    ]
    const before = await admin.query(
      'select id, fields, wanted, seen, found from sync_conflicts where id = any($1)',
      [others],
    )

    await record(customer).expect(201)
    await erase(customer).expect(201)

    const { rows } = await admin.query<{
      id: string
      fields: string[]
      wanted: unknown
      seen: unknown
      found: unknown
    }>(
      'select id, fields, wanted, seen, found from sync_conflicts where id = any($1) order by id',
      [emptied],
    )

    expect(rows).toEqual(
      [...emptied].sort().map((id) => ({ id, fields: [], wanted: {}, seen: {}, found: {} })),
    )
    expect(
      (
        await admin.query(
          'select id, fields, wanted, seen, found from sync_conflicts where id = any($1)',
          [others],
        )
      ).rows,
    ).toEqual(before.rows)
    expect(JSON.stringify(before.rows)).toContain(family)
    expect(
      JSON.stringify(
        (
          await admin.query('select wanted, seen, found from sync_conflicts where id = any($1)', [
            emptied,
          ])
        ).rows,
      ),
    ).not.toContain(family)
  })

  /** A conflict about a record the phone of Tom wanted to create and the server refused. */
  async function refused(
    entity: string,
    wanted: Readonly<Record<string, string>>,
    recordId: string = newId(),
  ) {
    await asApplication(
      `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                   wanted, seen, found, device_id, user_id, recorded_at)
         values ('${north}', uuidv7(), '${entity}', '${recordId}', 'record_missing', '{name}',
                 '${JSON.stringify(wanted)}', '{}', '{}', 'telefon-tom', 'tom', now())
       returning id`,
      'tom',
    )

    return recordId
  }

  // Such a record has no row the deletion could touch: what the device wanted to
  // write names the customer, or another record that never came to be and does
  // (GHSA-9fqg-2836-72wm).
  it('empties a conflict that came before the one of what it names, over more than one step', async () => {
    const { family, customer } = await vossberg()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    const [photo, job] = [newId(), newId()]
    const version = await refused('attachment_versions', {
      attachmentId: photo,
      fileName: `${family}.jpg`,
    })
    const neighbours = await refused('attachment_versions', {
      attachmentId: newId(),
      fileName: 'Nachbar.jpg',
    })

    await refused('attachments', { jobId: job, name: family }, photo)
    expect((await keptOf(version, 'attachment_versions'))[0]?.kept).toContain(family)

    // Only the job names the customer, and came last.
    await refused('jobs', { customerId: customer, name: family }, job)

    for (const [recordId, entity] of [
      [version, 'attachment_versions'],
      [photo, 'attachments'],
      [job, 'jobs'],
    ] as const) {
      expect(await keptOf(recordId, entity), entity).toEqual([{ fields: [], kept: '{}{}{}' }])
    }
    expect((await keptOf(neighbours, 'attachment_versions'))[0]?.kept).toContain('Nachbar')
  })

  it('empties every change to a record that never came to be, whichever came first', async () => {
    const { family, customer, job } = await vossberg()
    const changed = async () => {
      const [note, later] = [newId(), newId()]

      // The second change names nothing by itself.
      await refused('job_notes', { jobId: job, text: family }, note)
      await refused('job_notes', { text: `Dann ${family}` }, note)
      await refused('job_notes', { text: `Dann ${family}` }, later)
      await refused('job_notes', { jobId: job, text: family }, later)

      return [note, later]
    }
    const neighbours = await refused('job_notes', { text: 'Nachbar' })
    const before = await changed()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    for (const note of [...before, ...(await changed())]) {
      expect(await keptOf(note, 'job_notes')).toEqual([
        { fields: [], kept: '{}{}{}' },
        { fields: [], kept: '{}{}{}' },
      ])
    }
    expect((await keptOf(neighbours, 'job_notes'))[0]?.kept).toContain('Nachbar')
  })

  it('leaves the change of a protocol that names an installation there is, whatever another one names', async () => {
    const { customer, site } = await vossberg()
    const installation = (
      await admin.query<{ id: string }>('select id from installations where site_id = $1', [site])
    ).rows[0]?.id
    const values = async () => {
      const protocol = newId()
      const job = await refused('jobs', { customerId: customer })

      await refused(
        'form_records',
        { installationId: installation ?? '', note: 'Messwert' },
        protocol,
      )
      await refused('form_records', { jobId: job }, protocol)

      return protocol
    }
    const before = await values()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    for (const protocol of [before, await values()]) {
      const kept = (await keptOf(protocol, 'form_records')).map((conflict) => conflict.kept)

      expect(kept.toSorted()).toEqual([expect.stringContaining('Messwert'), '{}{}{}'])
    }
  })

  it('empties the conflicts about records that never came to be and name what it empties, before and after it', async () => {
    const { family, customer, site, job } = await vossberg()
    const neighbour = newId<'customer'>()
    const handedOn = newId<'site'>()
    const access = newId()

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name)
         values ('${neighbour}', '${north}', 'private', 'Ingrid Nachbar');
       insert into sites (id, tenant_id, customer_id, designation)
         values ('${handedOn}', '${north}', '${customer}', 'Gartenhaus');
       insert into site_accesses (id, tenant_id, site_id, designation)
         values ('${access}', '${north}', '${site}', 'Kellertür');
       commit;`,
    )

    const refusedOnes = async () => {
      const photo = await refused('attachments', { jobId: job, name: `Keller ${family}` })
      const [moved, followed] = [newId(), newId()]

      await admin.query(
        `begin;
         set local app.user_id = 'bruno';
         insert into jobs (id, tenant_id, customer_id, kind, status, designation)
           values ('${moved}', '${north}', '${neighbour}', 'project', 'active', 'Garage'),
                  ('${followed}', '${north}', '${neighbour}', 'project', 'active', 'Garage');
         commit;`,
      )

      return {
        gone: [
          [photo, 'attachments'],
          [
            await refused('attachment_versions', {
              attachmentId: photo,
              fileName: `${family}.jpg`,
            }),
            'attachment_versions',
          ],
          [await refused('contacts', { customerId: customer, familyName: family }), 'contacts'],
          // At his site, which stands on without them.
          [await refused('contacts', { siteId: site, familyName: family }), 'contacts'],
          [await refused('site_accesses', { siteId: site, hint: family }), 'site_accesses'],
          [await refused('tasks', { siteId: site, title: family }), 'tasks'],
          [await refused('jobs', { customerId: customer, name: family }, moved), 'jobs'],
        ],
        stay: [
          // One there is goes with its own customer.
          [await refused('jobs', { predecessorJobId: job, name: 'Nachbar' }, followed), 'jobs'],
          // The site stands on, and may go to another customer.
          [await refused('attachments', { siteId: site, name: 'Dach' }), 'attachments'],
          [await refused('contacts', { customerId: neighbour, familyName: 'Nachbar' }), 'contacts'],
          // Who saw a way in stays until the site goes.
          [
            await refused('site_access_reveals', { siteAccessId: access, name: 'Dach' }),
            'site_access_reveals',
          ],
          // A text somebody wrote names nothing, whatever it reads.
          [
            await refused('contacts', {
              customerId: neighbour,
              givenName: customer,
              familyName: 'Nachbar',
            }),
            'contacts',
          ],
        ],
      } as const
    }
    const before = await refusedOnes()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    const after = await refusedOnes()

    // The site went to somebody else meanwhile, and so do its contacts.
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       update sites set customer_id = '${neighbour}' where id = '${handedOn}';
       commit;`,
    )

    const ofNeighbour = await refused('contacts', { siteId: handedOn, familyName: 'Nachbar' })

    expect(await keptOf(ofNeighbour, 'contacts')).toEqual([
      { fields: ['name'], kept: expect.stringContaining('Nachbar') as string },
    ])

    for (const [recordId, entity] of [...before.gone, ...after.gone]) {
      expect(await keptOf(recordId, entity), entity).toEqual([{ fields: [], kept: '{}{}{}' }])
    }
    for (const [recordId, entity] of [...before.stay, ...after.stay]) {
      expect(await keptOf(recordId, entity), entity).toEqual([
        { fields: ['name'], kept: expect.stringMatching(/Dach|Nachbar/) as string },
      ])
    }
  })

  // Every kind a device holds that points at a customer or a job: a new one is
  // named here, on the side the deletion of the customer puts its records.
  it('leaves the conflicts of the kinds whose records stand after the customer, before and after it', async () => {
    const { customer, job } = await vossberg()
    const { rows } = await admin.query<{ entity: string; names: string; field: string }>(
      `select distinct k.conrelid::regclass::text as entity, k.confrelid::regclass::text as names,
              a.attname as field
         from pg_constraint k
         join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey)
        where k.contype = 'f' and k.confrelid in ('customers'::regclass, 'jobs'::regclass)
          and a.attname <> 'tenant_id'`,
    )
    const held = new Set<string>(syncEntities)
    const kinds = rows.filter(({ entity }) => held.has(entity))
    const refusedOnes = () =>
      Promise.all(
        kinds.map(async ({ entity, names, field }) => ({
          entity,
          named: names === 'jobs' ? job : customer,
          recordId: await refused(entity, {
            [field.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())]:
              names === 'jobs' ? job : customer,
          }),
        })),
      )
    const before = await refusedOnes()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    for (const conflicts of [before, await refusedOnes()]) {
      const stays = new Set<string>()
      const goes = new Set<string>()

      for (const { entity, named, recordId } of conflicts) {
        const rows = await keptOf(recordId, entity)

        expect(rows, entity).toHaveLength(1)

        if (rows[0]?.kept === '{}{}{}') {
          goes.add(entity)
        } else {
          expect(rows[0]?.kept, entity).toContain(named)
          stays.add(entity)
        }
      }

      expect([...stays].sort()).toEqual([
        'cash_notes',
        'defects',
        'form_records',
        'job_assignments',
        'stock_movements',
        'time_entries',
      ])
      expect([...goes].sort()).toEqual([
        'appointments',
        'attachments',
        'contacts',
        'customer_tags',
        'documents',
        'early_start_requests',
        'job_notes',
        'jobs',
        'sites',
        'tasks',
      ])
    }
  })

  // The job somebody made on call was refused, and with it the protocol and the
  // defect: those at an installation there is stay with that one.
  it('leaves a protocol at an installation whose job never came to be, and takes one at nothing else', async () => {
    const { customer, site } = await vossberg()
    const installation = newId<'installation'>()
    const defects = [newId(), newId()]

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${installation}', '${north}', '${site}', 'meter_cabinet', 'Zählerschrank');
       insert into defects (id, tenant_id, installation_id, description, reported_at)
         values ('${defects.join(`', '${north}', '${installation}', 'Abdeckung fehlt', now()), ('`)}',
                 '${north}', '${installation}', 'Abdeckung fehlt', now());
       commit;`,
    )

    const refusedOnes = async () => {
      const jobId = await refused('jobs', { customerId: customer })

      return {
        stay: [
          [await refused('form_records', { jobId, installationId: installation }), 'form_records'],
          [await refused('defects', { jobId, installationId: installation }), 'defects'],
          // One there is, which was to go to the job: only what changes is sent.
          [await refused('defects', { jobId, title: installation }, defects.pop()), 'defects'],
        ],
        gone: [
          [await refused('form_records', { jobId }), 'form_records'],
          [await refused('defects', { jobId, installationId: newId() }), 'defects'],
          // Named in a text alone.
          [await refused('defects', { jobId, title: installation }), 'defects'],
        ],
      } as const
    }
    const before = await refusedOnes()

    await record(customer).expect(201)
    await erase(customer).expect(201)

    for (const { stay, gone } of [before, await refusedOnes()]) {
      for (const [recordId, entity] of stay) {
        expect((await keptOf(recordId, entity))[0]?.kept, entity).toContain(installation)
      }
      for (const [recordId, entity] of gone) {
        expect((await keptOf(recordId, entity))[0]?.kept, entity).toBe('{}{}{}')
      }
    }
  })

  /** A conflict of the phone of Tom about a record, written as a transmission writes it. */
  function conflictOf(recordId: string, entity = 'customers', named = 'Ingrid Vossberg') {
    return asApplication(
      `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                   wanted, seen, found, device_id, user_id, recorded_at)
         values ('${north}', uuidv7(), '${entity}', '${recordId}', 'changed_elsewhere', '{name}',
                 '{"name":"${named} neu"}', '{"name":"${named}"}', '{"name":"${named}, Quittenweg 3"}',
                 'telefon-tom', 'tom', now())
       returning id`,
      'tom',
    )
  }

  async function keptOf(recordId: string, entity = 'customers') {
    return (
      await admin.query<{ fields: string[]; kept: string }>(
        `select fields, wanted::text || seen::text || found::text as kept
           from sync_conflicts where record_id = $1 and entity = $2`,
        [recordId, entity],
      )
    ).rows
  }

  // A device that was away sends its change to the customer after the
  // deletion: the conflict it meets keeps nothing of him (GHSA-6c73-4mm5-wv3m).
  // One about a customer whose value somebody blacked out by hand keeps its
  // values, as that customer does, and so does one under another table with
  // the key of the customer, and one about a record of that key a deletion
  // emptied in another business.
  it('keeps a conflict that comes after it without fields and values, and leaves one about another customer', async () => {
    const { family, customer, job } = await vossberg()
    const other = newId<'customer'>()
    const west = newId<'tenant'>()
    const elsewhere = newId<'customer'>()
    const westEntry = newId()

    await admin.query(
      `begin;
       set local session_replication_role = replica;
       insert into tenants (id, name) values ('${west}', 'Elektro West GmbH');
       insert into audit_entries (id, tenant_id, change_id, table_name, record_id, operation, field,
                                  new_value, sequence, hash, database_role)
         values ('${westEntry}', '${west}', uuidv7(), 'customers', '${elsewhere}', 'insert', 'name',
                 '"Ingrid Fern"', 1, 'hash', 'opengewerk_app');
       insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
         values ('${west}', '${westEntry}', 'new', '${erasureKindWords.customer.reason}', 'lena');
       commit;`,
    )

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Ingrid Nachbar');
       commit;`,
    )
    await admin.query(
      `begin;
       set local session_replication_role = replica;
       insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
         select tenant_id, id, 'new', 'Auskunft der Person', 'lena' from audit_entries
          where table_name = 'customers' and record_id = '${other}' and field = 'name';
       commit;`,
    )
    await record(customer).expect(201)
    await erase(customer).expect(201)

    await conflictOf(customer, 'customers', `Ingrid ${family}`)
    await conflictOf(job, 'jobs', `Ingrid ${family}`)
    await conflictOf(other, 'customers', 'Ingrid Nachbar')
    await conflictOf(customer, 'jobs', `Ingrid ${family}`)
    await conflictOf(elsewhere, 'customers', 'Ingrid Fern')

    try {
      expect(await keptOf(customer)).toEqual([{ fields: [], kept: '{}{}{}' }])
      expect(await keptOf(job, 'jobs')).toEqual([{ fields: [], kept: '{}{}{}' }])

      for (const [recordId, entity, named] of [
        [other, 'customers', 'Ingrid Nachbar'],
        [customer, 'jobs', `Ingrid ${family}`],
        [elsewhere, 'customers', 'Ingrid Fern'],
      ] as const) {
        expect(await keptOf(recordId, entity)).toEqual([
          { fields: ['name'], kept: expect.stringContaining(`${named}, Quittenweg 3`) as string },
        ])
      }
    } finally {
      await admin.query(
        `begin;
         set local session_replication_role = replica;
         delete from audit_redactions where tenant_id = '${west}';
         delete from audit_entries where tenant_id = '${west}';
         delete from tenants where id = '${west}';
         commit;`,
      )
    }
  })

  // A transmission that read the customer before the deletion reached him
  // writes its conflict while the deletion runs, which does not see it: the
  // conflict waits until the deletion is through and keeps nothing of him.
  it('lets a conflict written while it runs wait, and keeps it without fields and values', async () => {
    const { customer } = await vossberg()
    let release = (): void => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let opened = (): void => undefined
    const open = new Promise<void>((resolve) => {
      opened = resolve
    })

    await record(customer).expect(201)

    // The deletion, held open once it is done.
    const erasing = database.forTenant(
      { tenantId: north, userId: 'lena', reason: erasureReason },
      async (tx) => {
        await eraseRecords(tx, {
          tenantId: north,
          userId: 'lena',
          kind: 'customer',
          ids: [customer],
          automatic: false,
          today,
        })
        opened()
        await released
      },
    )

    try {
      await Promise.race([open, erasing])

      const writing = conflictOf(customer)
      let finished = false

      void writing.then(() => {
        finished = true
      })
      await untilWaiting(admin, writing)

      // Still waiting while the deletion runs.
      expect(finished).toBe(false)

      release()
      await erasing
      await writing

      expect(await keptOf(customer)).toEqual([{ fields: [], kept: '{}{}{}' }])
    } finally {
      release()
      await erasing.catch(() => undefined)
    }
  })

  // A transmission that holds a letter of the customer, as one holds the
  // letter of the lines it brings (`lockDocumentsOf`), and then writes a
  // conflict, waits for the counter the deletion holds, while the deletion
  // waits for the letter. PostgreSQL breaks the deletion off, which says so in
  // a sentence, and the transmission goes through.
  it('answers a deletion that meets a transmission with a conflict in a deadlock as busy, and the transmission goes through', async () => {
    const { customer, invoice } = await vossberg()

    await record(customer).expect(201)

    const client = await admin.connect()
    let broken = false

    try {
      await client.query('begin')
      // PostgreSQL breaks off the session that looks for the deadlock first,
      // and each looks after its own deadlock_timeout. This one looks last, so
      // that it is the deletion, as the test means.
      await client.query("set local deadlock_timeout = '10s'")
      await client.query('select id from documents where id = $1 for no key update', [invoice])

      const asked = erase(customer).then((answer) => answer)

      await untilWaiting(admin, asked)
      await client.query(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ($1, uuidv7(), 'documents', $2, 'record_is_fixed', '{subject}',
                   '{}', '{}', '{}', 'telefon-tom', 'tom', now())`,
        [north, invoice],
      )
      await client.query('commit')

      const answer = await asked

      expect(answer.status).toBe(409)
      expect(refusal(answer)).toContain('gleichzeitig wurde ein Eintrag dafür geschrieben')
      expect(
        (await admin.query("select count(*)::int as n from erasures where kind = 'customer'")).rows,
      ).toEqual([{ n: 0 }])
      expect(
        (
          await admin.query('select count(*)::int as n from sync_conflicts where record_id = $1', [
            invoice,
          ])
        ).rows,
      ).toEqual([{ n: 1 }])
    } catch (error) {
      await client.query('rollback').catch(() => {
        broken = true
      })

      throw error
    } finally {
      client.release(broken)
    }
  })

  // A transmission that changes a task of the customer locks it before its
  // first write (#1208), and writes after. The deletion locks the tasks it
  // empties before its own first write as well, and waits for it.
  it('locks the tasks it empties before it writes, beside a transmission that holds one (#1208)', async () => {
    const { family, customer } = await vossberg()

    await record(customer).expect(201)

    const [task] = (
      await admin.query<{ id: string }>('select id from tasks where title = $1', [
        `${family} anrufen`,
      ])
    ).rows
    const device = await admin.connect()
    let broken = false
    let erasing: Promise<{ status: number }> | undefined

    try {
      await device.query('begin')
      await device.query("set local deadlock_timeout = '10s'")
      await device.query("select set_config('app.tenant_id', $1, true)", [north])
      await device.query('select id from tasks where id = $1 for no key update', [task?.id])

      erasing = Promise.resolve(erase(customer)).then((answer) => ({ status: answer.status }))

      await whileWaiting(admin, erasing, device)
      // The first write of the transmission.
      await device.query('select public.file_naming_lock($1::uuid)', [north])
      await device.query('commit')

      expect(await erasing).toEqual({ status: 201 })
    } finally {
      await device.query('rollback').catch(() => {
        broken = true
      })
      device.release(broken)
      await erasing?.catch(() => undefined)
    }
  })

  // A deletion done before 0170 by somebody who no longer leads: 0170 left
  // its mails as they were, and whoever leads now finishes it in their own
  // name (#1171). Made here by putting back what the deletion emptied, and
  // the deletion in the name of the office.
  it('is finished in the name of whoever leads now, where somebody who no longer leads did it (#1171)', async () => {
    const { family, customer } = await vossberg()
    // A mail to him that failed: the mail server's answer names his address,
    // and the deletion leaves none of it (opengewerk#1214).
    const bounced = newId<'mail'>()
    const bouncedDocument = newId<'document'>()
    const bouncedJob = newId<'job'>()
    const bouncedAppointment = newId<'appointment'>()
    const bouncedRequest = newId<'early-start-request'>()

    await record(customer).expect(201)
    await admin.query(
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, customer_id)
       values ($1, $2, 'document', $3, 'Elektro Nord', 'ingrid@vossberg.example', 'Ingrid ${family}', 'Ihr Angebot',
               'Guten Tag', 'failed', '550 5.1.1 <ingrid@vossberg.example>: Recipient address rejected', $4)`,
      [bounced, north, `document:${bounced}`, customer],
    )
    await erase(customer).expect(201)

    expect(
      (
        await admin.query('select recipient_address, last_error from mail_outbox where id = $1', [
          bounced,
        ])
      ).rows,
    ).toEqual([{ recipient_address: '', last_error: 'Kunde gelöscht' }])

    const mails = (
      await admin.query<{ id: string }>(
        `select id from mail_outbox where kind = 'task_due' and task_id in (select id from tasks where customer_id = $1)`,
        [customer],
      )
    ).rows.map((row) => row.id)

    expect(mails).toHaveLength(1)
    await admin.query(
      `begin; set local session_replication_role = replica;
       update mail_outbox set recipient_address = 'bruno@nord.example', subject = 'Fällig: ${family} anrufen',
              body = 'Kunde: Ingrid ${family}', status = 'pending', last_error = null
        where id = any($1::uuid[]);
       delete from audit_redactions where entry_id in
         (select id from audit_entries where table_name = 'mail_outbox' and record_id = any($1::uuid[]));
       update erasures set created_by = 'bruno' where kind = 'customer' and record_id = $2;
       update mail_outbox set last_error = '550 5.1.1 <ingrid@vossberg.example>: Recipient address rejected'
        where id = '${bounced}';
       -- Three more to him from before #896, which named him only by a document
       -- or a job of his, or a reminder by its cause.
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${bouncedDocument}', '${north}', $2, 'delivery_note', 'issued', 'LS-${bouncedDocument.slice(-6)}', '${today}');
       insert into jobs (id, tenant_id, customer_id, kind, designation)
         values ('${bouncedJob}', '${north}', $2, 'service', 'Gelöscht');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, document_id, job_id, created_at)
         select '${north}', 'document', 'document:' || m.cause, 'Elektro Nord', '', null, '', '', 'failed',
                '550 5.1.1 <ingrid@vossberg.example>: Recipient address rejected', m.document, m.job,
                e.created_at - interval '1 day'
           from erasures e
          cross join (values ('${bouncedDocument}', '${bouncedDocument}'::uuid, null::uuid),
                             ('${bouncedJob}', null::uuid, '${bouncedJob}'::uuid)) as m (cause, document, job)
          where e.kind = 'customer' and e.record_id = $2;
       -- And two that named him only by an appointment or an early start of his job.
       insert into appointments (id, tenant_id, job_id, starts_at, ends_at)
         values ('${bouncedAppointment}', '${north}', '${bouncedJob}', now() - interval '10 days',
                 now() - interval '10 days' + interval '1 hour');
       insert into early_start_requests (id, tenant_id, job_id, signer_name, signed_at, path, content_fingerprint)
         values ('${bouncedRequest}', '${north}', '${bouncedJob}', 'Gelöscht', now() - interval '10 days', 'M1,1L2,2', 'gone');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, appointment_id, early_start_request_id, created_at)
         select '${north}', 'appointment_confirmation', 'appointment:' || m.cause, 'Elektro Nord', '', null, '', '',
                'failed', '550 5.1.1 <ingrid@vossberg.example>: Recipient address rejected', m.appointment, m.request,
                e.created_at - interval '1 day'
           from erasures e
          cross join (values ('${bouncedAppointment}', '${bouncedAppointment}'::uuid, null::uuid),
                             ('${bouncedRequest}', null::uuid, '${bouncedRequest}'::uuid)) as m (cause, appointment, request)
          where e.kind = 'customer' and e.record_id = $2;
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, created_at)
         select '${north}', 'customer_reminder', 'customer_reminder:maintenance:' || $2 || ':' || gen_random_uuid() || ':${today}',
                'Elektro Nord', '', null, '', '', 'failed',
                '550 5.1.1 <ingrid@vossberg.example>: Recipient address rejected', e.created_at - interval '2 days'
           from erasures e where e.kind = 'customer' and e.record_id = $2;
       insert into deadlines (tenant_id, kind, source_id, source_label, customer_id, anchor_on, due_on, created_at)
         select tenant_id, 'installation.inspection', gen_random_uuid(), 'Gelöscht', record_id, '${today}', '${today}',
                created_at - interval '1 day'
           from erasures where kind = 'customer' and record_id = $2;
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                deadline_id, created_at)
         select d.tenant_id, 'deadline_due', 'deadline_due:' || d.id || ':' || m.at, 'Elektro Nord', 'bruno@nord.example',
                'Bruno', 'Frist am ${today}: Prüfung, ' || m.source, 'Kunde: ' || m.source, d.id, e.created_at + m.at::interval
           from deadlines d
           join erasures e on e.kind = 'customer' and e.record_id = d.customer_id
          cross join (values ('-1 hour', 'Haus ${family}'), ('1 minute', 'Haus ${family}'),
                             ('2 minutes', 'Gelöscht'), ('1 day', 'Haus ${family}')) as m (at, source)
          where d.customer_id = $2 and d.source_label = 'Gelöscht';
       commit;`
        .replaceAll('$1', `'{${mails.join(',')}}'`)
        .replaceAll('$2', `'${customer}'`),
    )

    const listed = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { unfinished: { kind: string; mails: number }[] }

    // With two reminders of a deadline of his, one from before the deletion and
    // one of a run that crossed it; not one written from what the deletion left
    // (it says "Gelöscht"), nor one of a later day. And the mail to him whose
    // failure still names his address, and five older ones like it.
    expect(listed.unfinished).toEqual([expect.objectContaining({ kind: 'customer', mails: 9 })])

    // Only whoever leads blacks out, and the route says so before the database refuses.
    const refused = await http()
      .post('/privacy/unfinished-erasures')
      .set('x-test-identity', office)
      .expect(403)

    expect(refusal(refused)).toBe(finishingLeadersOnly)

    // Nor are they emptied by whoever confirmed only what the change log tells.
    const others = await http()
      .post('/privacy/unfinished-erasures/confirmed')
      .set('x-test-identity', owner)
      .send({ mails: false, records: true })
      .expect(201)

    expect(others.body).toEqual({ emptied: 0, records: 0 })

    // A page opened before the update empties them at the address it knows.
    const done = await http()
      .post('/privacy/unfinished-erasures')
      .set('x-test-identity', owner)
      .expect(201)

    expect(done.body).toEqual({ emptied: 9, records: 0 })
    expect(
      (await admin.query('select last_error from mail_outbox where id = $1', [bounced])).rows,
    ).toEqual([{ last_error: 'Kunde gelöscht' }])
    expect(
      (
        await admin.query(
          'select recipient_address, subject, body, status from mail_outbox where id = any($1::uuid[])',
          [mails],
        )
      ).rows,
    ).toEqual([{ recipient_address: '', subject: '', body: '', status: 'failed' }])

    const redactions = await admin.query<{ redacted_by: string }>(
      `select distinct redacted_by from audit_redactions where entry_id in
         (select id from audit_entries where table_name = 'mail_outbox' and record_id = any($1::uuid[]))`,
      [mails],
    )

    expect(redactions.rows).toEqual([{ redacted_by: 'lena' }])
    expect(
      (
        (await http().get('/privacy').set('x-test-identity', owner).expect(200)).body as {
          unfinished: unknown[]
        }
      ).unfinished,
    ).toEqual([])
    // Nothing left: a second time empties nothing.
    expect(
      (
        await http()
          .post('/privacy/unfinished-erasures/confirmed')
          .set('x-test-identity', owner)
          .send({ mails: true, records: true })
          .expect(201)
      ).body,
    ).toEqual({ emptied: 0, records: 0 })
  })

  it('blacks out what was removed of a customer before a deletion that left it in the log', async () => {
    const [gone, neighbour] = [newId<'customer'>(), newId<'customer'>()]
    const [offer, nextDoor, invoice] = [
      newId<'document'>(),
      newId<'document'>(),
      newId<'document'>(),
    ]
    const family = 'Rosenkranz'
    const contract = (customer: string, quote: string, number: string, designation: string) => `
      insert into maintenance_contracts (tenant_id, customer_id, quote_id, number, designation, starts_on,
                                         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind)
        values ('${north}', '${customer}', '${quote}', '${number}', '${designation}', '2017-02-01', '2017-02-01', 12, 12,
                'none', 1, 'effort');
      delete from maintenance_contracts where number = '${number}';`
    // Both begin before anything is removed, so their times say the wrong order.
    const [removal, deletion] = [await connect(), await connect()]

    await removal.query('begin; select now()')
    await deletion.query(`begin; select now(), set_config('app.user_id', 'bruno', true)`)

    const unfinished = async () =>
      (
        (await http().get('/privacy').set('x-test-identity', owner).expect(200)).body as {
          unfinished: { label: string; mails: number; records: number }[]
        }
      ).unfinished.filter((row) => row.label === 'Privatkunde von damals')
    const logged = async (words: string) =>
      (
        await admin.query('select 1 from audit_entries where old_value ~ $1 or new_value ~ $1', [
          words,
        ])
      ).rowCount

    await admin.query(`
      insert into customers (id, tenant_id, kind, name)
        values ('${gone}', '${north}', 'private', 'Gelöschter Kunde'), ('${neighbour}', '${north}', 'private', 'Nachbar');
      insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
        values ('${offer}', '${north}', '${gone}', 'quote', 'issued', 'AN-2017-0003', '2017-01-15'),
               ('${nextDoor}', '${north}', '${neighbour}', 'quote', 'issued', 'AN-2017-0004', '2017-01-15'),
               ('${invoice}', '${north}', '${gone}', 'final_invoice', 'issued', 'RE-2017-0003', '2017-01-15');
      insert into offer_declines (tenant_id, document_id, declined_on, reason)
        values ('${north}', '${offer}', '2017-01-20', 'Frau ${family} ist es zu teuer'),
               ('${north}', '${nextDoor}', '2017-01-20', 'Nebenan zu teuer');
      delete from offer_declines where document_id in ('${offer}', '${nextDoor}');
      insert into dunning_holds (tenant_id, document_id, reason)
        values ('${north}', '${invoice}', 'Frau ${family} war im Urlaub');
      delete from dunning_holds where document_id = '${invoice}';
      ${contract(gone, offer, 'WV-2017-0003', `Wartung bei ${family}`)}
      ${contract(gone, offer, 'WV-2017-0006', `Wartung im Haus ${family}`)}
      ${contract(neighbour, nextDoor, 'WV-2017-0004', 'Wartung gegenüber')}
    `)
    // Deleted by a version that left those, and an emptied contract removed since.
    await deletion.query(
      `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
         values ('${north}', 'customer', '${gone}', 'Privatkunde von damals', false, 0, 'bruno');
       commit;`,
    )
    await removal.query(`${contract(gone, offer, 'WV-2017-0005', 'Gelöscht')} commit;`)
    await Promise.all([deletion.end(), removal.end()])
    // Whose they were was blacked out at their removal by itself; what else
    // the log says of them still tells (GHSA-j5j6-vv34-2hwf).
    await blackOutTies([gone, offer, invoice])
    await blackOutCustomerOf('WV-2017-0006')

    expect(await unfinished()).toEqual([expect.objectContaining({ mails: 0, records: 4 })])
    expect(await logged(family)).toBeGreaterThan(0)

    const done = await http()
      .post('/privacy/unfinished-erasures/confirmed')
      .set('x-test-identity', owner)
      .send({ mails: true, records: true })
      .expect(201)

    expect(done.body).toEqual({ emptied: 0, records: 4 })
    expect(await unfinished()).toEqual([])
    expect(await logged(family)).toBe(0)
    // Of somebody else nothing, neither what they had nor that it was removed.
    expect(await logged('Wartung gegenüber')).toBe(2)
    expect(await logged('Nebenan zu teuer')).toBe(2)
  })

  // Deletions only grow, and every visit to the privacy settings asks what is
  // left of them (#1171): three hundred of them with ten mails each, of which
  // ten still name somebody, are answered in moments, not one pass over all
  // mails per deletion; three thousand reminders from before 0136, named by
  // their cause alone, as well. Made without their customers, so without the
  // checks.
  // The same with the log written as the application writes it and jobs
  // moved to other customers (opengewerk#1215): two hundred deletions, each
  // with a job that went to the next customer and two tasks with a mail from
  // before, are answered in moments, the history read by hashing.
  it('finds what is left over moved jobs of hundreds of deletions in moments (#1215)', async () => {
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       create temporary table movers (n int, customer uuid, kept uuid, moved uuid) on commit drop;
       insert into movers select n, gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
         from generate_series(1, 200) as n;
       insert into customers (id, tenant_id, kind, name) select customer, '${north}', 'private', 'Umzug ' || n from movers;
       insert into jobs (id, tenant_id, customer_id, kind, designation)
         select id, '${north}', customer, 'service', 'Auftrag ' || n
           from movers, lateral (values (kept), (moved)) as j (id);
       insert into tasks (tenant_id, title, due_on, assignee_user_id, job_id)
         select '${north}', 'Umzug ' || n, '${today}', 'bruno', moved from movers, generate_series(1, 2);
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
         select '${north}', 'task_due', 'task_due:moved:' || t.id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: ' || t.title, 'Kunde: ' || t.title, t.id
           from tasks t join movers m on t.job_id = m.moved;
       create table moved_jobs as select * from movers;
       commit;`,
    )
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       update jobs j set customer_id = (select customer from moved_jobs where n = m.n % 200 + 1)
         from moved_jobs m where j.id = m.moved;
       commit;
       begin; set local session_replication_role = replica;
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
         select '${north}', 'customer', customer, 'Umzug ' || n, false, 0, 'bruno' from moved_jobs;
       drop table moved_jobs;
       commit;`,
    )

    const started = Date.now()
    const listed = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { unfinished: { label: string; mails: number }[] }

    expect(Date.now() - started).toBeLessThan(3_000)
    expect(
      listed.unfinished
        .filter((row) => row.label.startsWith('Umzug '))
        .reduce((sum, row) => sum + row.mails, 0),
    ).toBe(400)
  })

  it('finds what is left of hundreds of deletions in moments (#1171)', async () => {
    await admin.query(
      `begin; set local session_replication_role = replica;
       create temporary table many (n int, customer uuid) on commit drop;
       insert into many select n, gen_random_uuid() from generate_series(1, 300) as n;
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
         select '${north}', 'customer', customer, 'Kunde ' || n, false, 0, 'bruno', now() - interval '1 day'
           from many;
       insert into tasks (tenant_id, title, due_on, assignee_user_id, customer_id, deleted_at, created_at)
         select '${north}', 'Gelöscht', '${today}', 'bruno', customer, now() - interval '2 days', now() - interval '3 days'
           from many, generate_series(1, 10) as k;
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, task_id, created_at)
         select '${north}', 'task_due', 'task_due:' || t.id, 'Elektro Nord',
                case when row_number() over (order by t.id) <= 10 then 'bruno@nord.example' else '' end,
                null, '', '', 'failed', 'Kunde gelöscht', t.id, now() - interval '3 days'
           from tasks t where t.title = 'Gelöscht' and t.customer_id in (select customer from many);
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, created_at)
         select '${north}', 'customer_reminder',
                'customer_reminder:maintenance:' || case when k <= 5 then customer else gen_random_uuid() end
                  || ':' || gen_random_uuid() || ':${today}',
                'Elektro Nord', '', null, '', '', 'failed', 'Kunde gelöscht', now() - interval '3 days'
           from many, generate_series(1, 10) as k;
       commit;`,
    )

    const started = Date.now()
    const listed = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { unfinished: { mails: number }[] }

    expect(Date.now() - started).toBeLessThan(10_000)
    expect(listed.unfinished.reduce((sum, row) => sum + row.mails, 0)).toBe(10)
  })

  // Thousands of deletions before it and an outbox of twenty thousand mails,
  // none a reminder from before 0136: one more is confirmed in moments. Its
  // mails are asked for once and by its own line, and neither it nor the page
  // of what is left reads the outbox again for every deletion there ever was
  // (opengewerk#1215).
  it('confirms a deletion after thousands in moments (#1215)', async () => {
    const { customer } = await vossberg()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
         select '${north}', kind, gen_random_uuid(), 'Früher ' || n, false, 0, 'bruno', now() - interval '1 day'
           from generate_series(1, 2500) as n, (values ('customer'::erasure_kind), ('site')) as k (kind);
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, created_at)
         select '${north}', 'task_due', 'task_due:load:' || n, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig', 'Text', 'sent', now() - interval '2 days'
           from generate_series(1, 20000) as n;
       commit;`,
    )
    await record(customer).expect(201)

    const started = Date.now()

    await erase(customer).expect(201)

    expect(Date.now() - started).toBeLessThan(2_000)

    // And the page that lists what is left asks for the mails of every one.
    const listing = Date.now()

    await http().get('/privacy').set('x-test-identity', owner).expect(200)

    expect(Date.now() - listing).toBeLessThan(2_000)
  })

  // His site and his job went to another customer before he was deleted: a
  // mail written about them while they were his names him, one written since
  // names the other (opengewerk#1215).
  it('empties the mails about what was his before it moved to another customer, and no later one (#1215)', async () => {
    const { family, customer, site, job } = await vossberg()
    const other = {
      customer: newId<'customer'>(),
      family: `Lindner${newId<'customer'>().slice(-6)}`,
    }
    const task = newId<'task'>()

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name)
         values ('${other.customer}', '${north}', 'private', 'Paul ${other.family}');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${task}', '${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         values ('${north}', 'task_due', 'task_due:${task}:before', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                 'Fällig: Zähler bei ${family}', 'Objekt: Quitten${family} 3', '${task}', now());
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                job_id, created_at)
         values ('${north}', 'job_instructions', 'job_instructions:${job}:before', 'Elektro Nord',
                 'ingrid@${family.toLowerCase()}.example', 'Ingrid ${family}', 'Ihr Auftrag', 'Guten Tag Ingrid ${family}',
                 '${job}', now());
       commit;`,
    )
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       update sites set customer_id = '${other.customer}' where id = '${site}';
       update jobs set customer_id = '${other.customer}' where id = '${job}';
       commit;`,
    )
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         values ('${north}', 'task_due', 'task_due:${task}:after', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                 'Fällig: Zähler bei ${other.family}', 'Objekt: Quitten${family} 3', '${task}', now());
       commit;`,
    )

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(
      (
        await admin.query(
          `select cause, subject, status from mail_outbox where cause like '%:${task}:%' or cause like '%:${job}:%'
            order by cause`,
        )
      ).rows,
    ).toEqual([
      { cause: `job_instructions:${job}:before`, subject: '', status: 'failed' },
      {
        cause: `task_due:${task}:after`,
        subject: `Fällig: Zähler bei ${other.family}`,
        status: 'pending',
      },
      { cause: `task_due:${task}:before`, subject: '', status: 'failed' },
    ])

    // Their values in the log are gone, blacked out with the reason of the
    // deletion, those of the mail from after it are still there, and its line
    // counts every value it blacked out.
    const reason = erasureKindWords.customer.reason
    const log = await admin.query<{ cause: string; open: number; redacted: number }>(
      `select o.cause,
              count(*) filter (where a.old_value is not null or a.new_value is not null)::int as open,
              count(old_side.entry_id) filter (where old_side.reason = $1)::int
                + count(new_side.entry_id) filter (where new_side.reason = $1)::int as redacted
         from mail_outbox o
         join audit_entries a on a.table_name = 'mail_outbox' and a.record_id = o.id
         left join audit_redactions old_side on old_side.entry_id = a.id and old_side.side = 'old'
         left join audit_redactions new_side on new_side.entry_id = a.id and new_side.side = 'new'
        where o.cause like '%:${task}:%' or o.cause like '%:${job}:%'
        group by o.id, o.cause order by o.cause`,
      [reason],
    )

    // Every mail of the test has its entries: none can slip through by having none.
    expect(log.rows.map((row) => row.cause)).toEqual([
      `job_instructions:${job}:before`,
      `task_due:${task}:after`,
      `task_due:${task}:before`,
    ])

    for (const row of log.rows) {
      if (row.cause.endsWith(':after')) {
        expect([row.cause, row.redacted]).toEqual([row.cause, 0])
        expect(row.open).toBeGreaterThan(0)
      } else {
        expect([row.cause, row.open]).toEqual([row.cause, 0])
        expect(row.redacted).toBeGreaterThan(0)
      }
    }

    const counted = await admin.query<{ redactions: number; total: number }>(
      `select e.redactions, (select count(*)::int from audit_redactions r where r.reason = $1 and r.created_at = e.created_at) as total
         from erasures e where e.kind = 'customer' and e.record_id = $2`,
      [reason, customer],
    )

    expect(counted.rows).toHaveLength(1)
    expect(counted.rows[0]?.redactions).toBe(counted.rows[0]?.total)
  })

  // A job came to him from another customer before he was deleted: the
  // mails about it from before name the other and stay, one written since
  // names him (opengewerk#1217).
  it('leaves the mails from before a job came to him, and empties the one since (#1217)', async () => {
    const { customer } = await vossberg()
    const other = newId<'customer'>()
    const job = newId<'job'>()
    const step = (statements: string) =>
      admin.query(`begin; set local app.user_id = 'bruno'; ${statements}; commit;`)
    const mail = (cause: string) =>
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                job_id)
       values ('${north}', 'job_instructions', 'job_instructions:${job}:${cause}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Auftrag: ${cause}', 'Auftrag: ${cause}', '${job}')`

    await step(
      `insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Carla Vorher');
       insert into jobs (id, tenant_id, customer_id, kind, status, designation, created_at, closed_at)
         values ('${job}', '${north}', '${other}', 'service', 'completed', 'Wallbox', '2019-03-01', '2019-05-01');
       ${mail('vorher')}`,
    )
    await step(`update jobs set customer_id = '${customer}' where id = '${job}'; ${mail('seiner')}`)

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(
      (
        await admin.query(
          `select split_part(cause, ':', 3) as cause, subject from mail_outbox where job_id = $1 order by 1`,
          [job],
        )
      ).rows,
    ).toEqual([
      { cause: 'seiner', subject: '' },
      { cause: 'vorher', subject: 'Auftrag: vorher' },
    ])
  })

  // A mail goes with whom its links named when it was written, not with its
  // time: one written after a move by a transaction that began before it is
  // the new customer's, one written before it the old one's, however close
  // their times lie (opengewerk#1215).
  it('takes whom a mail was about from its links when it was written, not from its time (#1215)', async () => {
    const [first, third] = [newId<'customer'>(), newId<'customer'>()]
    const task = newId<'task'>()
    const [before, after] = [newId(), newId()]
    const [firstErasure, thirdErasure] = [newId<'erasure'>(), newId<'erasure'>()]
    const step = (statements: string) =>
      admin.query(`begin; set local app.user_id = 'bruno'; ${statements}; commit;`)
    const mail = (id: string, at: string) =>
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, task_id, created_at)
       values ('${id}', '${north}', 'task_due', 'task_due:${id}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
               'Fällig: Anrufen', 'Kunde', '${task}', ${at})`

    await step(
      `insert into customers (id, tenant_id, kind, name) values
         ('${first}', '${north}', 'private', 'Erste'), ('${third}', '${north}', 'private', 'Dritte');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id)
         values ('${task}', '${north}', 'Anrufen', '${today}', 'bruno', '${first}');
       ${mail(before, 'now()')}`,
    )
    await step(`update tasks set customer_id = '${third}' where id = '${task}'`)
    // Written after the move, as by a transaction that began an hour before it.
    await step(mail(after, "now() - interval '1 hour'"))
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by)
         values ('${firstErasure}', '${north}', 'customer', '${first}', 'Erste', false, 0, 'bruno'),
                ('${thirdErasure}', '${north}', 'customer', '${third}', 'Dritte', false, 0, 'bruno');
       commit;`,
    )

    const reader = await admin.connect()
    let found: { erasure_id: string; mail_id: string }[]
    let broken: Error | undefined

    try {
      await reader.query('begin')
      await reader.query("select set_config('app.tenant_id', $1, true)", [north])
      found = (
        await reader.query<{ erasure_id: string; mail_id: string }>(
          'select erasure_id, mail_id from erasure_mails() where erasure_id in ($1, $2) order by 1',
          [firstErasure, thirdErasure],
        )
      ).rows
      await reader.query('commit')
    } catch (error) {
      broken = error as Error
      // A connection that cannot even roll back is not handed back.
      await reader.query('rollback').catch((failed: unknown) => {
        broken = failed as Error
      })
      throw error
    } finally {
      reader.release(broken)
    }

    expect(found).toEqual(
      [
        { erasure_id: firstErasure, mail_id: before },
        { erasure_id: thirdErasure, mail_id: after },
      ].sort((one, other) => one.erasure_id.localeCompare(other.erasure_id)),
    )
  })

  // His site went to a customer deleted before him, after a task had left
  // it: that deletion blacked out the history of the site in the change log,
  // and his own still finds the mail from his time, from what the mail was
  // about when it was written (opengewerk#1215, decided by Moritz on
  // 07.12.2026).
  it('finds a mail over two steps after a deletion blacked out the step between (#1215)', async () => {
    const { customer, site } = await vossberg()
    const later = newId<'customer'>()
    const third = newId<'customer'>()
    const elsewhere = newId<'site'>()
    const task = newId<'task'>()
    const step = (statements: string) =>
      admin.query(`begin; set local app.user_id = 'bruno'; ${statements}; commit;`)

    await step(
      `insert into customers (id, tenant_id, kind, name) values
         ('${later}', '${north}', 'private', 'Erna Später'), ('${third}', '${north}', 'private', 'Otto Dritter');
       insert into sites (id, tenant_id, customer_id, designation) values ('${elsewhere}', '${north}', '${third}', 'Anderswo 2');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${task}', '${north}', 'Zähler', '${today}', 'bruno', '${site}');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
         values ('${north}', 'task_due', 'task_due:${task}:damals', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                 'Fällig: damals', 'Kunde: damals', '${task}')`,
    )
    await step(`update tasks set site_id = '${elsewhere}' where id = '${task}'`)
    await step(`update sites set customer_id = '${later}' where id = '${site}'`)

    await record(later).expect(201)
    await erase(later).expect(201)

    // That deletion left the mail: it was never the later customer's.
    expect(
      (await admin.query('select subject from mail_outbox where task_id = $1', [task])).rows,
    ).toEqual([{ subject: 'Fällig: damals' }])

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(
      (await admin.query('select subject from mail_outbox where task_id = $1', [task])).rows,
    ).toEqual([{ subject: '' }])
  })

  // A task that was his only for a while, and one that left his site before
  // the site itself went to another customer: a mail names him where every
  // link to him held when it was written, and nobody else's goes with him
  // (opengewerk#1215).
  it('keeps to the time a task was his, over a site that moved after it (#1215)', async () => {
    const { family, customer, site } = await vossberg()
    const before = newId<'customer'>()
    const after = newId<'customer'>()
    const elsewhere = newId<'site'>()
    const passing = newId<'task'>()
    const leaving = newId<'task'>()
    const arriving = newId<'task'>()
    const step = (statements: string) =>
      admin.query(`begin; set local app.user_id = 'bruno'; ${statements}; commit;`)
    const mail = (task: string, cause: string) =>
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
       values ('${north}', 'task_due', 'task_due:${task}:${cause}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
               'Fällig: ${cause}', 'Kunde: ${cause}', '${task}')`

    await step(
      `insert into customers (id, tenant_id, kind, name) values
         ('${before}', '${north}', 'private', 'Erna Vorher'), ('${after}', '${north}', 'private', 'Otto Nachher');
       insert into sites (id, tenant_id, customer_id, designation) values ('${elsewhere}', '${north}', '${before}', 'Anderswo 1');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id)
         values ('${passing}', '${north}', 'Anrufen', '${today}', 'bruno', '${before}');
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${leaving}', '${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}'),
                ('${arriving}', '${north}', 'Anderswo prüfen', '${today}', 'bruno', '${elsewhere}');
       ${mail(passing, 'vorher')}; ${mail(leaving, 'damals')}; ${mail(arriving, 'anderswo')}`,
    )
    await step(`update tasks set customer_id = '${customer}' where id = '${passing}'`)
    await step(
      `${mail(passing, 'seiner')}; update tasks set site_id = '${elsewhere}' where id = '${leaving}'`,
    )
    await step(`update tasks set customer_id = '${after}' where id = '${passing}'`)
    await step(
      `${mail(passing, 'nachher')}; update sites set customer_id = '${after}' where id = '${site}'`,
    )
    // Onto his old site only after it went to another: nothing of it was his,
    // neither from before it came nor from after.
    await step(`update tasks set site_id = '${site}' where id = '${arriving}'`)
    await step(mail(arriving, 'angekommen'))

    await record(customer).expect(201)
    await erase(customer).expect(201)

    expect(
      (
        await admin.query(
          `select split_part(cause, ':', 3) as cause, subject from mail_outbox
            where task_id in ($1, $2, $3) order by 1`,
          [passing, leaving, arriving],
        )
      ).rows.map((row: { cause: string; subject: string }) => [row.cause, row.subject]),
    ).toEqual([
      ['anderswo', 'Fällig: anderswo'],
      ['angekommen', 'Fällig: angekommen'],
      ['damals', ''],
      ['nachher', 'Fällig: nachher'],
      ['seiner', ''],
      ['vorher', 'Fällig: vorher'],
    ])
  })

  it('reaches every device as an empty row marked as deleted', async () => {
    const { customer } = await vossberg()
    const cursor = (
      (await http().get('/sync?since=0').set('x-test-identity', owner).expect(200)).body as {
        cursor: number
      }
    ).cursor

    await record(customer).expect(201)
    await erase(customer).expect(201)

    const pulled = await http()
      .get(`/sync?since=${String(cursor)}`)
      .set('x-test-identity', owner)
      .expect(200)
    const row = (
      pulled.body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
    ).changes
      .find((change) => change.entity === 'customers')
      ?.rows.find((entry) => entry['id'] === customer)

    expect(row).toMatchObject({ name: 'Gelöschter Kunde', email: null })
    expect(row?.['deletedAt']).not.toBeNull()
  })

  it('does not reach into another business', async () => {
    const { family, customer } = await vossberg()

    await record(customer).expect(201)
    await erase(customer, person('sven', ['owner'], south)).expect(409)
    expect(
      (await admin.query('select name from customers where id = $1', [customer])).rows,
    ).toEqual([{ name: `Ingrid ${family}` }])
  })
})

describe('restricting a customer while a credit comes in (#327)', () => {
  async function restrictable(): Promise<{ customer: string; request: string }> {
    const { customer } = await vossberg()

    // A document to keep, so that the answer is to restrict.
    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, status, number, document_date)
       values ($1, $2, 'final_invoice', 'issued', $3, $4)`,
      [north, customer, `RE-2026-${newId<'document'>().slice(-6)}`, today],
    )

    const view = (await record(customer).expect(201)).body as RequestView

    expect(view.answer).toBe('restrict')

    return { customer, request: view.request.id }
  }

  // A credit from before the open items (#327, migration 0167) of a customer
  // restricted since: the business owes it to him. Listed, marked and only
  // paid back; his invoices stay out of the list (#1169).
  it('lists the credit of a restricted customer, marked, and only lets it be paid back (#1169)', async () => {
    const { customer, request } = await restrictable()

    await http()
      .post(`/privacy/requests/${request}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    // A payment of 50 euros, 20 of them on his invoice, 30 left as credit.
    const paidInvoice = newId<'document'>()
    const payment = newId<'payment'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${paidInvoice}', '${north}', '${customer}', 'final_invoice', 'issued', 'RE-2026-${paidInvoice.slice(-6)}', '${today}');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${payment}', '${north}', '${customer}', 5000, '${today}', 'outside');
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ('${north}', '${payment}', 'invoice', '${paidInvoice}', 2000, '${today}');
       commit;`,
    )

    const listed = (
      await http().get('/payments/open-items').set('x-test-identity', owner).expect(200)
    ).body as {
      invoices: { customerId: string }[]
      credits: {
        paymentId: string
        restricted: boolean
        creditCents: number
        onInvoice: boolean
        keptByFinal: boolean
        spread: { invoices: unknown[] }
      }[]
    }

    // Marked, with no number of his invoices, which stay out of the list.
    expect(listed.credits.filter((credit) => credit.paymentId === payment)).toEqual([
      expect.objectContaining({
        restricted: true,
        creditCents: 3000,
        onInvoice: true,
        keptByFinal: false,
        spread: expect.objectContaining({ invoices: [] }),
      }),
    ])
    expect(listed.invoices.filter((invoice) => invoice.customerId === customer)).toEqual([])

    const setOff = await http()
      .post(`/payments/${payment}/set-offs`)
      .set('x-test-identity', owner)
      .send({ documentId: newId<'document'>(), amountCents: 1000, on: today })

    expect([setOff.status, refusal(setOff)]).toEqual([
      422,
      'Der Kunde ist nach einer Löschanfrage gesperrt. Sein Guthaben wird zurückgezahlt oder mit einer Forderung an ihn verrechnet, nicht mit einer Rechnung.',
    ])

    await http()
      .post(`/payments/${payment}/refunds`)
      .set('x-test-identity', owner)
      .send({ amountCents: 3000, on: today })
      .expect(201)

    const after = (
      await http().get('/payments/open-items').set('x-test-identity', owner).expect(200)
    ).body as { credits: { paymentId: string }[] }

    expect(after.credits.filter((credit) => credit.paymentId === payment)).toEqual([])

    // A payment of his that holds no credit, all of it on his invoice, is
    // reversed as before: an entry made wrong is corrected.
    const invoice = newId<'document'>()
    const allOnInvoice = newId<'payment'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${invoice}', '${north}', '${customer}', 'final_invoice', 'issued', 'RE-2026-${invoice.slice(-6)}', '${today}');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${allOnInvoice}', '${north}', '${customer}', 5000, '${today}', 'outside');
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ('${north}', '${allOnInvoice}', 'invoice', '${invoice}', 5000, '${today}');
       commit;`,
    )
    await http()
      .post(`/payments/${allOnInvoice}/reversal`)
      .set('x-test-identity', owner)
      .send({})
      .expect(200)

    // A payment of his on no invoice at all, an entry made twice for one
    // that came once: reversed, it opens nothing and takes no money from the
    // bank that never came (decided by Moritz on 07.12.2026).
    const madeTwice = newId<'payment'>()

    await admin.query(
      `insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
       values ($1, $2, $3, 5000, $4, 'outside')`,
      [madeTwice, north, customer, today],
    )
    await http()
      .post(`/payments/${madeTwice}/reversal`)
      .set('x-test-identity', owner)
      .send({})
      .expect(200)

    // One that went on his invoice in part and left the rest as credit, an
    // entry made twice from before the open items (0167): reversed as well,
    // its invoice open again and its credit gone (decided by Moritz on
    // 07.12.2026).
    const mixed = newId<'payment'>()
    const partly = newId<'document'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${partly}', '${north}', '${customer}', 'final_invoice', 'issued', 'RE-2026-${partly.slice(-6)}', '${today}');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${mixed}', '${north}', '${customer}', 5000, '${today}', 'outside');
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ('${north}', '${mixed}', 'invoice', '${partly}', 2000, '${today}');
       commit;`,
    )
    await http()
      .post(`/payments/${mixed}/reversal`)
      .set('x-test-identity', owner)
      .send({ creditCents: 3000 })
      .expect(200)

    const left = (
      await http().get('/payments/open-items').set('x-test-identity', owner).expect(200)
    ).body as { credits: { paymentId: string }[] }

    expect(left.credits.filter((credit) => credit.paymentId === mixed)).toEqual([])
  })

  // A final invoice takes off what the payment paid on his progress invoice:
  // the list says so without naming either, and the reversal stays refused
  // (#1169).
  it('says of the credit of a restricted customer that a final invoice keeps it, naming no invoice (#1169)', async () => {
    const { customer, request } = await restrictable()

    await http()
      .post(`/privacy/requests/${request}/restriction`)
      .set('x-test-identity', owner)
      .expect(201)

    const progress = newId<'document'>()
    const final = newId<'document'>()
    const payment = newId<'payment'>()
    const number = `AR-2026-${progress.slice(-6)}`

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${progress}', '${north}', '${customer}', 'progress_invoice', 'issued', '${number}', '${today}');
       insert into documents (id, tenant_id, customer_id, kind, status, number, document_date)
         values ('${final}', '${north}', '${customer}', 'final_invoice', 'issued', 'SR-2026-${final.slice(-6)}', '${today}');
       insert into document_snapshots (tenant_id, document_id, content)
         values ('${north}', '${final}', '{"deductions": [{"number": "${number}"}]}');
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal)
         values ('${payment}', '${north}', '${customer}', 5000, '${today}', 'outside');
       insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ('${north}', '${payment}', 'invoice', '${progress}', 2000, '${today}');
       commit;`,
    )

    const listed = (
      await http().get('/payments/open-items').set('x-test-identity', owner).expect(200)
    ).body as {
      credits: {
        paymentId: string
        keptByFinal: boolean
        restricted: boolean
        onInvoice: boolean
        spread: { invoices: unknown[] }
      }[]
    }

    expect(listed.credits.filter((credit) => credit.paymentId === payment)).toEqual([
      expect.objectContaining({
        restricted: true,
        keptByFinal: true,
        onInvoice: true,
        spread: expect.objectContaining({ invoices: [] }),
      }),
    ])
    await http()
      .post(`/payments/${payment}/reversal`)
      .set('x-test-identity', owner)
      .send({ creditCents: 3000 })
      .expect(422)
  })

  it('waits for a payment that writes a credit, and then counts the credit', async () => {
    const { customer, request } = await restrictable()
    let release = (): void => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let opened = (): void => undefined
    const open = new Promise<void>((resolve) => {
      opened = resolve
    })
    // A payment for the customer, all of it credit, held open once written.
    const paying = database.forTenant({ tenantId: north, userId: 'bruno' }, async (tx) => {
      await recordPayment(
        tx,
        north,
        { customerId: customer, amountCents: 1_000, receivedOn: today, shares: [] },
        today,
      )
      opened()
      await released
    })

    try {
      await Promise.race([open, paying])

      const restricting = Promise.resolve(
        http().post(`/privacy/requests/${request}/restriction`).set('x-test-identity', owner),
      )
      let finished = false

      void restricting.then(() => {
        finished = true
      })
      await untilWaiting(admin, restricting)

      // Still waiting while the payment holds the customer.
      expect(finished).toBe(false)

      release()
      await paying

      const answer = await restricting

      expect(answer.status).toBe(409)
      expect(refusal(answer)).toContain('Guthaben')
    } finally {
      release()
      await paying.catch(() => undefined)
    }
  })

  it('makes a payment wait, which then finds the customer restricted', async () => {
    const { customer, request } = await restrictable()
    const count = async () =>
      (
        await admin.query<{ payments: number }>(
          'select count(*)::int as payments from payments where customer_id = $1',
          [customer],
        )
      ).rows[0]?.payments
    const before = await count()
    const restricting = await admin.connect()

    try {
      // What the restriction does first: lock the customer, then answer.
      await restricting.query('begin')
      await restricting.query("select set_config('app.user_id', 'lena', true)")
      await restricting.query('select 1 from customers where id = $1 for update', [customer])
      await restricting.query(
        "update erasure_requests set status = 'restricted', restricted_at = now() where id = $1",
        [request],
      )

      const paying = Promise.resolve(
        http()
          .post('/payments')
          .set('x-test-identity', office)
          .send({ customerId: customer, amountCents: 1_000, receivedOn: today, shares: [] }),
      )
      let finished = false

      void paying.then(() => {
        finished = true
      })
      await untilWaiting(admin, paying)

      expect(finished).toBe(false)

      await restricting.query('commit')

      const answer = await paying

      expect(answer.status).toBe(422)
      expect(await count()).toBe(before)
    } finally {
      await restricting.query('rollback').catch(() => undefined)
      restricting.release()
    }
  })
})

describe('deleting a customer whose payment is booked (#327)', () => {
  it('keeps the payment with its bookings, pointing at the emptied customer', async () => {
    // A business of its own that keeps a journal, so the payment books.
    const sven = person('sven', ['owner'], south)

    await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [south])

    const customer = (
      (
        await http()
          .post('/customers')
          .set('x-test-identity', sven)
          .send({ kind: 'private', name: 'Familie Vossberg', ...invoiceable })
          .expect(201)
      ).body as { id: string }
    ).id
    const recorded = await http()
      .post('/payments')
      .set('x-test-identity', sven)
      .send({ customerId: customer, amountCents: 5000, receivedOn: today, shares: [] })
      .expect(201)
    const paymentId = (recorded.body as { payment: { id: string } }).payment.id

    // Paid back, the credit holds the customer no more.
    await http()
      .post(`/payments/${paymentId}/refunds`)
      .set('x-test-identity', sven)
      .send({ amountCents: 5000, on: today })
      .expect(201)
    await record(customer, {}, sven).expect(201)
    await erase(customer, sven).expect(201)

    const { rows } = await admin.query<{
      payments: number
      allocations: number
      bookings: number
      name: string
    }>(
      `select (select count(*)::int from payments where id = $1) as payments,
              (select count(*)::int from payment_allocations where payment_id = $1) as allocations,
              (select count(*)::int from journal_entries where payment_id = $1) as bookings,
              (select name from customers where id = $2) as name`,
      [paymentId, customer],
    )

    expect(rows).toEqual([{ payments: 1, allocations: 1, bookings: 2, name: 'Gelöschter Kunde' }])
  })
})

describe('deleting a customer whose claim a credit covered (#1318)', () => {
  it('keeps both payments, so that the claim stays covered', async () => {
    const customer = (
      (
        await http()
          .post('/customers')
          .set('x-test-identity', owner)
          .send({ kind: 'private', name: 'Familie Ruland', ...invoiceable })
          .expect(201)
      ).body as { id: string }
    ).id
    const reversed = newId<'payment'>()
    const covering = newId<'payment'>()

    // Recorded before the journal, neither booked: a refund that stayed after
    // its payment was reversed, and a credit that covers it.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into payments (id, tenant_id, customer_id, amount_cents, received_on, journal, reversed_on, reversed_at, refunds_kept)
         values ('${reversed}', '${north}', '${customer}', 5000, '${today}', 'outside', '${today}', now(), true),
                ('${covering}', '${north}', '${customer}', 2000, '${today}', 'outside', null, null, false);
       insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
         values ('${north}', '${reversed}', 'refund', 2000, '${today}');
       insert into payment_allocations (tenant_id, payment_id, kind, claim_payment_id, amount_cents, allocated_on)
         values ('${north}', '${covering}', 'claim', '${reversed}', 2000, '${today}');
       commit;`,
    )

    await record(customer).expect(201)
    await erase(customer).expect(201)

    const { rows } = await admin.query<{ payments: number; kept: number; name: string }>(
      `select (select count(*)::int from payments where id = any($1)) as payments,
              (select count(*)::int from payments where id = any($1) and refunds_kept) as kept,
              (select name from customers where id = $2) as name`,
      [[reversed, covering], customer],
    )

    expect(rows).toEqual([{ payments: 2, kept: 1, name: 'Gelöschter Kunde' }])

    const allocations = await admin.query<{
      payment_id: string
      kind: string
      amount_cents: number
      claim_payment_id: string | null
    }>(
      `select payment_id, kind, amount_cents, claim_payment_id from payment_allocations
        where payment_id = any($1) order by kind`,
      [[reversed, covering]],
    )

    expect(allocations.rows).toEqual([
      { payment_id: covering, kind: 'claim', amount_cents: 2000, claim_payment_id: reversed },
      { payment_id: reversed, kind: 'refund', amount_cents: 2000, claim_payment_id: null },
    ])

    const items = (
      await http().get('/payments/open-items').set('x-test-identity', owner).expect(200)
    ).body as { claims: { paymentId: string }[] }

    expect(items.claims.filter((claim) => claim.paymentId === reversed)).toEqual([])
  })
})

describe('a request for deletion answered by erasing the customer (#845)', () => {
  // Last in the file: the erasure blacks out values of the business, and the
  // chain check of "deleting a customer" before it would find them without
  // their redaction, which every test empties.
  it('has its task done when it is answered by erasing the customer', async () => {
    const { customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(await taskStateOf(view.request.id)).toBe('open')

    await erase(customer).expect(201)

    expect(await taskStateOf(view.request.id)).toBe('done')
  })

  it('empties a mail its task got while it still hung on the customer (GHSA-vjv2-xvpr-pp34)', async () => {
    const { family, customer } = await vossberg()
    const view = (
      await record(customer, { receivedOn: addDays(today as IsoDate, -25) }).expect(201)
    ).body as RequestView

    await runDeadlinesOf({ database }, north, inTheMorningOf(today))
    // Written by a release before the task came off the customer, it names him.
    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
       select '${north}', 'task_due', 'task_due:' || d.task_id, 'Elektro Nord', 'lena@nord.example', 'Lena',
              'Fällig: Löschanfrage beantworten', 'Kunde: Ingrid ${family}', d.task_id
         from deadlines d where d.kind = 'privacy.erasure_request' and d.source_id = $1`,
      [view.request.id],
    )

    await erase(customer).expect(201)

    expect(
      (
        await admin.query(
          `select o.subject, o.body, o.status from mail_outbox o join deadlines d on d.task_id = o.task_id
            where d.source_id = $1`,
          [view.request.id],
        )
      ).rows,
    ).toEqual([{ subject: '', body: '', status: 'failed' }])
  })
})

/** The state of the task of a request for deletion, by the request. */
async function taskStateOf(request: string): Promise<string | undefined> {
  const { rows } = await admin.query<{ status: string }>(
    `select t.status from tasks t join deadlines d on d.task_id = t.id
      where d.kind = 'privacy.erasure_request' and d.source_id = $1`,
    [request],
  )

  return rows[0]?.status
}
