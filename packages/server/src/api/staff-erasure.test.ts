import { createHash } from 'node:crypto'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  addDays,
  berlinClock,
  type IsoDate,
  shippedRules,
  sicknessErasureDueOn,
  sicknessErasureLabel,
  type TenantId,
} from '@opengewerk/domain'
import { Database, newId, removedAddress } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlineCycle, runDeadlinesOf } from '../deadlines/engine.js'
import { gatherAccessReport } from '../privacy/access-report.js'
import { carryWithTheMonth, ErasureBusy } from '../privacy/erasure.js'
import { dueStaffYears, holdStaffYear, staffYearKey } from '../privacy/staff-erasure.js'
import { carryAccounts } from '../time-account/time-account.js'
import { ApiModule } from './api.module.js'
import { type HeldQuery, holdQuery, waitingFor } from './test-hold.js'
import { testIdentities as identities } from './test-identity.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'

/**
 * The staff under the deletion concept (#846, decided on 04.11.2026): a
 * sickness a year after its last day, the time and leave of a year eight years
 * after its end, the file of somebody who left three years after the end of
 * that year, its name with the last year kept. What stays of the person is an
 * empty file and the key of the account the rest of the business points at.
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
const technician = person('kurt', ['technician'])

const today = berlinClock(new Date()).day
const thisYear = Number(today.slice(0, 4))
/** A year whose time and leave are due: eight years after its end have passed (#1019). */
// Its last record, a correction, was entered on New Year's Day after it, so
// the year counts from the end of the next (#1033), and is due.
const oldYear = thisYear - 10
/** The year after it, which is not due yet. */
const nextYear = oldYear + 1
/** The day the person left, three years and more before the start of this year. */
const leftOn = `${String(thisYear - 4)}-06-30`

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

/** A statement of the application role, in the business of the north as whoever leads it. */
function asApplication(statement: string) {
  return database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
    tx.execute(sql.raw(statement)),
  )
}

interface Fixture {
  readonly family: string
  readonly person: string
  readonly certificate: string
  /** The certificate the qualification named before (opengewerk#802). */
  readonly earlierCertificate: string
  readonly dueSickness: string
  readonly freshSickness: string
  readonly oldSickness: string
  readonly vacation: string
  /** The last entry of the old year, and its correction made after New Year. */
  readonly lastEntry: string
  readonly correction: string
}

/**
 * Dennis Kraft, who left three years and more ago, with something in every
 * table a deletion of the staff reaches and the name of his family in each:
 * records of time, times on call, absences and days of leave of the old year
 * and the year after, a sickness that is due and one that is not, the
 * working time agreed, a qualification with its certificate and the one it
 * named before, an answer
 * about recording the place, and the account he signed in with.
 */
async function kraft(withLaterYears = true): Promise<Fixture> {
  const family = `Kraft${newId<'person'>().slice(-6)}`
  const id = newId<'person'>()
  const certificate = createHash('sha256').update(family).digest('hex')
  const earlierCertificate = createHash('sha256').update(`${family} vorher`).digest('hex')
  const dueSickness = newId<'absence'>()
  const freshSickness = newId<'absence'>()
  const oldSickness = newId<'absence'>()
  const vacation = newId<'absence'>()
  const lastEntry = newId<'time-entry'>()
  const correction = newId<'time-entry'>()
  const dueLast = addDays(today, -400)
  const freshLast = addDays(today, -100)
  const o = String(oldYear)
  const n = String(nextYear)
  // The year after was entered in January after its end, as the last days of
  // a year often are, and so it is not due yet although its own end is.
  const enteredAfter = `${String(nextYear + 1)}-01-15 09:00+01`

  await admin.query(
    `update auth_users set name = 'Dennis ${family}', email = 'dennis@${family.toLowerCase()}.example' where id = 'kurt';
     update memberships set last_day = '${leftOn}' where tenant_id = '${north}' and user_id = 'kurt';
     begin;
     set local app.user_id = 'kurt';
     insert into people (id, tenant_id, name, user_id, joined_on, left_on)
       values ('${id}', '${north}', 'Dennis ${family}', 'kurt', '${String(oldYear - 3)}-03-01', '${leftOn}');
     insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes)
       values ('${north}', '${id}', '${String(oldYear - 3)}-03-01', 480, 480);
     insert into person_work_states (tenant_id, person_id, state) values ('${north}', '${id}', 'DE-NW');
     insert into nights_away (tenant_id, person_id, night_of, created_at)
       values ('${north}', '${id}', '${String(oldYear)}-05-04', '${String(oldYear)}-05-05 09:00+02');
     insert into payroll_people (tenant_id, person_id, personnel_number) values ('${north}', '${id}', 4711);
     insert into files (tenant_id, sha256, size_bytes, media_type)
       values ('${north}', '${certificate}', 12, 'application/pdf'),
              ('${north}', '${earlierCertificate}', 12, 'application/pdf');
     insert into qualifications (tenant_id, person_id, kind_key, valid_until, note, certificate_sha256, certificate_name)
       values ('${north}', '${id}', 'electrician', '2030-01-01', 'Prüfung bei ${family}', '${earlierCertificate}', 'vorher-${family}.pdf');
     update qualifications set certificate_sha256 = '${certificate}', certificate_name = 'pruefung-${family}.pdf'
      where person_id = '${id}';
     insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day, note, created_at)
       values ('${vacation}', '${north}', '${id}', 'vacation', 'approved', '${o}-08-01', '${o}-08-14', 'Urlaub der ${family}s', '${o}-06-02 09:00+02'),
              ('${oldSickness}', '${north}', '${id}', 'sickness', 'approved', '${o}-05-06', '${o}-05-10', null, '${o}-05-06 08:00+02');
     insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days, created_at)
       values ('${north}', '${id}', ${o}, 60, 4, '${o}-01-02 09:00+01');
     insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, start_latitude_micro, start_longitude_micro, created_at)
       values ('${north}', 'kurt', 'work', '${o}-03-04 07:00+01', '${o}-03-04 15:30+01', 'Baustelle ${family}', 53550000, 9990000, '${o}-03-04 15:30+01');
     insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, created_at)
       values ('${lastEntry}', '${north}', 'kurt', 'work', '${o}-12-31 22:00+01', '${o}-12-31 23:30+01', 'Silvester bei ${family}', '${o}-12-31 23:30+01');
     insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id, created_at)
       values ('${correction}', '${north}', 'kurt', 'work', '${n}-01-01 00:10+01', '${n}-01-01 01:00+01', 'Silvester bei ${family}, berichtigt', '${lastEntry}', '${n}-01-01 01:00+01');
     insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note, created_at)
       values ('${north}', 'kurt', '${o}-05-01 16:00+02', '${o}-05-08 07:00+02', 'Bereitschaft ${family}', '${o}-05-08 07:00+02');
     insert into location_consents (tenant_id, user_id, given) values ('${north}', 'kurt', true);
     ${
       withLaterYears
         ? `insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day, note, created_at)
              values (gen_random_uuid(), '${north}', '${id}', 'vacation', 'approved', '${n}-07-01', '${n}-07-10', 'Urlaub der ${family}s', '${enteredAfter}'),
                     ('${dueSickness}', '${north}', '${id}', 'sickness', 'approved', '${addDays(dueLast, -4)}', '${dueLast}', null, default),
                     ('${freshSickness}', '${north}', '${id}', 'sickness', 'approved', '${addDays(freshLast, -4)}', '${freshLast}', null, default);
            insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days, created_at)
              values ('${north}', '${id}', ${n}, 60, 0, '${enteredAfter}');
            insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, created_at)
              values ('${north}', 'kurt', 'work', '${n}-02-02 07:00+01', '${n}-02-02 15:00+01', 'Baustelle ${family}', '${enteredAfter}');
            insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note, created_at)
              values ('${north}', 'kurt', '${n}-05-01 16:00+02', '${n}-05-08 07:00+02', 'Bereitschaft ${family}', '${enteredAfter}');`
         : ''
     }
     -- Last written when they were entered: the trigger stamps the moment of
     -- the insert, and what counts (#1033) is when they came to be.
     set local session_replication_role = replica;
     update absences set updated_at = created_at where person_id = '${id}';
     update leave_entitlements set updated_at = created_at where person_id = '${id}';
     update nights_away set updated_at = created_at where person_id = '${id}';
     update time_entries set updated_at = created_at where tenant_id = '${north}' and user_id = 'kurt';
     update on_call_shifts set updated_at = created_at where tenant_id = '${north}' and user_id = 'kurt';
     commit;`,
  )

  return {
    family,
    person: id,
    certificate,
    earlierCertificate,
    dueSickness,
    freshSickness,
    oldSickness,
    vacation,
    lastEntry,
    correction,
  }
}

/** Where the family name still stands, as table and column, in every text of the database. */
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

async function count(statement: string, values: unknown[] = []): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(statement, values)

  return Number(rows[0]?.n)
}

function erase(kind: string, ids: string[], who = owner) {
  return http().post('/privacy/erasures').set('x-test-identity', who).send({ kind, ids })
}

interface Due {
  kind: string
  recordId: string
  name: string
  detail: string
  dueOn: string
}

async function dueFor(who: string): Promise<Due[] | null> {
  const answer = await http().get('/privacy').set('x-test-identity', who).expect(200)

  return (answer.body as { due: Due[] | null }).due
}

/** The files that are due and stay, as the page lists them. */
async function heldFor(who: string): Promise<unknown> {
  const answer = await http().get('/privacy').set('x-test-identity', who).expect(200)

  return (answer.body as { held: unknown }).held
}

async function pass() {
  await noonPass()
}

/** A pass at night: the deadlines follow their sources, and nothing is done about them yet. */
async function nightPass() {
  await runDeadlinesOf({ database }, north, new Date(`${today}T01:00:00Z`))
}

/** A pass at noon, after the morning: what a deadline does is done. */
function noonPass() {
  return runDeadlinesOf({ database }, north, inTheMorningOf(today))
}

/** Switches a kind of erasure to go by itself, in the name of whoever leads. */
async function byItself(kind: string) {
  await admin.query(
    `begin; set local app.user_id = 'lena';
     insert into erasure_automations (tenant_id, kind, created_by) values ('${north}', '${kind}', 'lena');
     commit;`,
  )
}

/** What a pass failed with, one reason per reminder. */
function reasonsOf(error: unknown): unknown[] {
  return error instanceof AggregateError ? error.errors : [error]
}

/** Whether a pass failed, and for no other reason than that something else was under way. */
function onlyBusy(error: unknown): boolean {
  const reasons = reasonsOf(error)

  return reasons.length > 0 && reasons.every((reason) => reason instanceof ErasureBusy)
}

/**
 * What a deletion writes first, as drizzle sends it, and what takes the counter
 * of the business: the sum of a time account (#1329), or the line of the
 * protocol where every account is summed up already. All it holds it holds by then.
 */
const protocolLine = /^insert into "(time_account_carries|erasures)"/i

/**
 * A transaction of the test's own, ended and given back whatever happened:
 * rolled back, which after a commit changes nothing, and the connection
 * thrown away when even that fails.
 */
async function ownTransaction<Result>(work: (client: PoolClient) => Promise<Result>) {
  const client = await admin.connect()
  let broken = false

  try {
    await client.query('begin')

    return await work(client)
  } finally {
    await client.query('rollback').catch(() => {
      broken = true
    })
    client.release(broken)
  }
}

/**
 * Settles once the statement is held, and fails with the answer of the
 * request when that ended first, so that a test does not wait for its time
 * to run out over an answer it never sees.
 */
async function reachedBefore(
  stopped: HeldQuery,
  asked: Promise<{ readonly status: number; readonly body: unknown }>,
): Promise<void> {
  const ended = asked.then((answer) => {
    throw new Error(
      `The request ended with ${String(answer.status)} before the held statement: ${JSON.stringify(answer.body)}`,
    )
  })

  ended.catch(() => undefined)

  await Promise.race([stopped.reached, ended])
}

/**
 * Waits until a statement waits for a lock, of the kind `event` names or any,
 * and where `statement` is given, one whose text has it.
 */
async function untilWaiting(
  holder: number,
  event?: string,
  statement?: string,
  stop?: () => boolean,
  /** How many have to wait. */
  enough = 1,
): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    // Raced against work that may end first: then nobody waits for the
    // answer, and the watch ends with it rather than ask on into the next test.
    if (stop?.()) {
      return
    }

    // Only a statement that waits for `holder`: another session waiting for
    // the same kind of lock lets nothing go too early.
    const waiting =
      event === undefined
        ? await count(
            `select count(*) as n from pg_stat_activity
              where wait_event_type = 'Lock' and $1 = any(pg_blocking_pids(pid))`,
            [holder],
          )
        : await count(
            `select count(*) as n from pg_stat_activity
              where wait_event_type = 'Lock' and wait_event = $1 and query like $2
                and $3 = any(pg_blocking_pids(pid))`,
            [event, `%${statement ?? ''}%`, holder],
          )

    if (waiting >= enough) {
      return
    }

    await new Promise((done) => setTimeout(done, 50))
  }

  throw new Error('Nothing came to wait for a lock')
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
       ($1, 'owner', 'Inhaber', '{}', true, false), ($1, 'office', 'Büro', '{}', false, false),
       ($1, 'technician', 'Monteur', '{}', false, false), ($2, 'owner', 'Inhaber', '{}', true, false)`,
    [north, south],
  )
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('lena', 'Lena Leitung', 'lena@example.de'), ('bruno', 'Bruno Büro', 'bruno@example.de'),
       ('kurt', 'Dennis Kraft', 'dennis@example.de'), ('sven', 'Sven Süd', 'sven@example.de')`,
  )
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'lena', '{owner}'), ($1, 'bruno', '{office}'), ($1, 'kurt', '{technician}'),
       ($2, 'sven', '{owner}')`,
    [north, south],
  )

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
     delete from audit_redactions; delete from erasures; delete from erasure_automations; delete from sync_conflicts;
     delete from deadlines; delete from tasks; delete from time_entries; delete from on_call_shifts;
     delete from absences; delete from leave_entitlements; delete from location_consents;
     delete from replaced_certificates; delete from qualifications; delete from working_times;
     delete from person_work_states; delete from nights_away; delete from payroll_people;
     delete from time_account_carries; delete from overtime_payouts; delete from payroll_lines; delete from payroll_exports; delete from people; delete from files;
     delete from document_snapshots; delete from documents; delete from customers;
     delete from article_imports; delete from suppliers;
     commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('what of the staff is due (#846)', () => {
  it('is a sickness a year after its last day, a year eight years after its end and a file three years after leaving', async () => {
    const dennis = await kraft()

    await pass()

    const due = (await dueFor(owner)) ?? []

    expect(due.map((entry) => [entry.kind, entry.detail]).sort()).toEqual(
      [
        ['person', `Akte, Austritt 30.06.${String(thisYear - 4)}`],
        ['sickness', `Krankheit, letzter Tag ${germanDay(addDays(today, -400))}`],
        ['sickness', `Krankheit, letzter Tag 10.05.${String(oldYear)}`],
        ['staff_year', `Arbeitszeiten und Urlaub ${String(oldYear)}`],
      ].sort(),
    )
    expect(due.every((entry) => entry.name === `Dennis ${dennis.family}`)).toBe(true)
    expect(due.find((entry) => entry.kind === 'staff_year')?.recordId).toBe(
      staffYearKey(dennis.person, oldYear),
    )

    // The deadlines name nobody, and the key of a year is the database's as well.
    const { rows } = await admin.query<{ source_label: string; source_id: string }>(
      `select source_label, source_id::text from deadlines where kind like 'privacy.%'`,
    )

    expect(rows.every((row) => !row.source_label.includes(dennis.family))).toBe(true)
    expect(
      await count(`select count(*) as n from deadlines where source_id = staff_year_key($1, $2)`, [
        dennis.person,
        oldYear,
      ]),
    ).toBe(1)
  })

  it('keeps a year eight years after a correction to it was entered, also once it was found due (#1033)', async () => {
    const dennis = await kraft(false)

    await pass()

    // The correction of the last entry of the year, entered only this year,
    // after the pass had found the year due: deleting it is refused at once.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update time_entries set created_at = now(), updated_at = now() where id = '${dennis.correction}'; commit;`,
    )
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(409)
    await pass()

    const due = (await dueFor(owner)) ?? []

    expect(due.filter((entry) => entry.kind === 'staff_year')).toEqual([])
    // Nor is a deadline open for it: a year has one only once it is due.
    expect(
      await count("select count(*) as n from deadlines where source_id = $1 and status = 'open'", [
        staffYearKey(dennis.person, oldYear),
      ]),
    ).toBe(0)
  })

  it('keeps a year eight years after its days of leave were corrected in their row (#1033)', async () => {
    const dennis = await kraft(false)
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    expect(((await dueFor(owner)) ?? []).map((entry) => entry.recordId)).toContain(key)

    // The office corrects the leave of the old year this year. The row of the
    // entitlement changes in place and keeps the day it was entered.
    await http()
      .put(`/absences/people/${dennis.person}/entitlements/${String(oldYear)}`)
      .set('x-test-identity', owner)
      .send({ entitledHalfDays: 58, carriedHalfDays: 4 })
      .expect(200)
    await erase('staff_year', [key]).expect(409)
    // And the next pass no longer proposes it.
    await pass()

    expect(((await dueFor(owner)) ?? []).map((entry) => entry.recordId)).not.toContain(key)
  })

  it('reads a year again before deleting it, and a correction since the list makes it not due (#1033)', async () => {
    const dennis = await kraft(false)
    const lena = { tenantId: north, userId: 'lena' }

    await pass()

    // What the deletion found due when it read the list.
    const [year] = await database.forTenant(lena, (tx) =>
      dueStaffYears(tx, today, [staffYearKey(dennis.person, oldYear)]),
    )

    if (year === undefined) {
      throw new Error('The old year of the fixture is due')
    }

    const before = await database.forTenant(lena, (tx) => holdStaffYear(tx, year, today))

    // Counted from the end of the year after, when the correction after New
    // Year was entered, and eight years on.
    expect(before?.dueOn).toBe(`${String(oldYear + 10)}-01-01`)
    expect(before?.entitlements).toHaveLength(1)

    // Corrected after that reading: held again, it is not due.
    await http()
      .put(`/absences/people/${dennis.person}/entitlements/${String(oldYear)}`)
      .set('x-test-identity', owner)
      .send({ entitledHalfDays: 58, carriedHalfDays: 4 })
      .expect(200)

    expect(await database.forTenant(lena, (tx) => holdStaffYear(tx, year, today))).toBeNull()
  })

  it('refuses a year that a correction made not due while the deletion waited for it (#1033)', async () => {
    const dennis = await kraft(false)

    await pass()

    await ownTransaction(async (client) => {
      // A correction of the days of leave of the old year, written and not
      // committed yet: the deletion reads the list without it, finds the year
      // due and waits at the row.
      await client.query(
        'update leave_entitlements set carried_half_days = 5 where person_id = $1 and year = $2',
        [dennis.person, oldYear],
      )

      const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
        (answer) => answer,
      )

      await waitingFor(admin, client, asked)
      await client.query('commit')

      expect((await asked).status).toBe(409)
    })

    expect(
      await count('select count(*) as n from leave_entitlements where person_id = $1', [
        dennis.person,
      ]),
    ).toBe(1)
  })

  it('lets a record that comes into a year while it is deleted wait, and refuses it then (#1043)', async () => {
    const dennis = await kraft(false)
    const late = newId<'absence'>()
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // An absence of the old year that comes in while the deletion runs. It
    // waits for the lock of the year the deletion took first, and once the
    // deletion is through it would be a record that could never go.
    const added = admin
      .query(
        `insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day, note)
           values ($1, $2, $3, 'vacation', 'approved', $4, $5, 'nachgetragen')`,
        [late, north, dennis.person, `${String(oldYear)}-10-05`, `${String(oldYear)}-10-06`],
      )
      .then(
        () => 'went through',
        (error: unknown) => (error as Error).message,
      )

    await untilWaiting(stopped.holder(), 'advisory', 'insert into absences').finally(
      stopped.release,
    )

    expect((await asked).status).toBe(201)
    expect(await added).toBe(
      `Das Jahr ${String(oldYear)} dieser Person ist nach dem Löschkonzept gelöscht. ` +
        'Für dieses Jahr nimmt OpenGewerk nichts mehr an.',
    )
    expect(await count('select count(*) as n from absences where id = $1', [late])).toBe(0)
    expect(await count('select count(*) as n from erasures where record_id = $1', [key])).toBe(1)
  })

  it('keeps the file of somebody whose access opened again while the deletion read it (#1033)', async () => {
    const dennis = await kraft()

    await pass()

    expect(((await dueFor(owner)) ?? []).map((entry) => entry.recordId)).toContain(dennis.person)

    const stopped = holdQuery((statement) => /from memberships where user_id/i.test(statement))
    const asked = erase('person', [dennis.person]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    // The access opened again after the list was read, and before the
    // deletion reads it again.
    await admin
      .query(`update memberships set last_day = null where tenant_id = $1 and user_id = 'kurt'`, [
        north,
      ])
      .finally(stopped.release)

    expect((await asked).status).toBe(409)
    expect(
      await count(`select count(*) as n from working_times where person_id = $1`, [dennis.person]),
    ).toBe(1)
  })

  /**
   * The account read with the list is the one whose devices, feeds and name
   * go with the file. Taken off the person between the list and the hold, it
   * is not deleted: the file changed (#1045).
   */
  it('keeps the file of somebody whose account changed while the deletion read it (#1033)', async () => {
    const dennis = await kraft()

    await pass()

    const stopped = holdQuery((statement) => /from memberships where user_id/i.test(statement))
    const asked = erase('person', [dennis.person]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    await admin
      .query('update people set user_id = null where id = $1', [dennis.person])
      .finally(stopped.release)

    expect((await asked).status).toBe(409)
    expect(
      await count(`select count(*) as n from working_times where person_id = $1`, [dennis.person]),
    ).toBe(1)
  })

  it('holds the file, what of it a write can change and its access until the deletion is through (#1033)', async () => {
    const dennis = await kraft()
    const feed = createHash('sha256').update(`${dennis.family} Kalender`).digest('hex')

    await admin.query(
      `begin; set local app.user_id = 'kurt';
       insert into push_subscriptions (tenant_id, user_id, entry, label, endpoint, p256dh, auth)
         values ('${north}', 'kurt', 'site', 'Telefon', 'https://push.example/${dennis.family}', 'sealed-key', 'auth');
       insert into calendar_feeds (tenant_id, user_id, token_hash) values ('${north}', 'kurt', '${feed}');
       commit;`,
    )
    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('person', [dennis.person]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    try {
      // Opening the access again, a return, and a change of the working time,
      // a qualification, a device or a calendar feed all wait for the
      // deletion, and give up here after a moment: each would take its row
      // and then wait for the chain the deletion takes next.
      for (const statement of [
        `update memberships set last_day = null where tenant_id = '${north}' and user_id = 'kurt'`,
        `update people set left_on = null where id = '${dennis.person}'`,
        `update working_times set monday_minutes = 470 where person_id = '${dennis.person}'`,
        `update qualifications set note = 'berichtigt' where person_id = '${dennis.person}'`,
        `update push_subscriptions set label = 'Neues Telefon' where user_id = 'kurt'`,
        `update calendar_feeds set ended_at = now() where user_id = 'kurt'`,
      ]) {
        await ownTransaction(async (client) => {
          await client.query("set local lock_timeout = '300ms'")
          await expect(client.query(statement)).rejects.toThrow(/lock timeout/)
        })
      }

      // A new row that points at the file does not wait for it: it checks
      // the key once it took the counter, which the deletion waits for next.
      await ownTransaction(async (client) => {
        await client.query("set local lock_timeout = '300ms'")
        await client.query("select set_config('app.user_id', 'lena', true)")
        await client.query(
          `insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days)
           values ($1, $2, $3, 60, 0)`,
          [north, dennis.person, thisYear],
        )
      })
    } finally {
      stopped.release()
    }

    expect((await asked).status).toBe(201)
  })

  it('holds the file whose name goes with its last year before the first line of the protocol (#1033)', async () => {
    const dennis = await kraft(false)

    await pass()
    await erase('person', [dennis.person]).expect(201)

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
      (answer) => answer,
    )

    await reachedBefore(stopped, asked)

    try {
      await ownTransaction(async (client) => {
        await client.query("set local lock_timeout = '300ms'")
        await expect(
          client.query('update people set name = name where id = $1', [dennis.person]),
        ).rejects.toThrow(/lock timeout/)
      })
    } finally {
      stopped.release()
    }

    expect((await asked).status).toBe(201)
    expect(
      await count(`select count(*) as n from people where id = $1 and name like 'Dennis%'`, [
        dennis.person,
      ]),
    ).toBe(0)
  })

  it('holds the rows of a year it deletes against a correction until it is through (#1033)', async () => {
    const dennis = await kraft(false)

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
      (answer) => answer,
    )

    await reachedBefore(stopped, asked)

    try {
      // A correction of each kind that is corrected in its row waits for the
      // deletion, and gives up here after a moment.
      for (const statement of [
        `update leave_entitlements set carried_half_days = 5 where person_id = '${dennis.person}' and year = ${String(oldYear)}`,
        `update absences set note = 'berichtigt' where id = '${dennis.vacation}'`,
        `update on_call_shifts set note = 'berichtigt' where user_id = 'kurt' and extract(year from starts_at)::int = ${String(oldYear)}`,
      ]) {
        await ownTransaction(async (client) => {
          await client.query("set local lock_timeout = '300ms'")
          await expect(client.query(statement)).rejects.toThrow(/lock timeout/)
        })
      }
    } finally {
      stopped.release()
    }

    expect((await asked).status).toBe(201)
  })

  it('holds every sickness it deletes before the first line of the protocol (#1033)', async () => {
    const dennis = await kraft()

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('sickness', [dennis.oldSickness, dennis.dueSickness]).then(
      (answer) => answer,
    )

    await reachedBefore(stopped, asked)

    try {
      // Both are read again and held before the first line takes the chain of
      // the business: a deletion of the staff takes its rows first, as every
      // write of them does, and never waits for a row while it holds the
      // chain.
      for (const id of [dennis.oldSickness, dennis.dueSickness]) {
        await ownTransaction(async (client) => {
          await client.query("set local lock_timeout = '300ms'")
          await expect(
            // A sickness carries no note; a change that changes nothing
            // takes the row all the same.
            client.query('update absences set last_day = last_day where id = $1', [id]),
          ).rejects.toThrow(/lock timeout/)
        })
      }
    } finally {
      stopped.release()
    }

    expect((await asked).status).toBe(201)
  })

  it('lets a correction of time that comes while its year is deleted wait, and refuses it then (#1043)', async () => {
    const dennis = await kraft(false)
    const n = String(nextYear)
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    expect(((await dueFor(owner)) ?? []).map((entry) => entry.recordId)).toContain(key)

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // A correction of the correction after New Year, entered now: of the old
    // year, since its chain began there, and not among what the deletion read.
    const corrected = ownTransaction(async (client) => {
      // As the person whose time it is: the trigger takes the author from the
      // transaction.
      await client.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'kurt', true)",
        [north],
      )
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values ($1, 'kurt', 'work', $2, $3, 'noch einmal berichtigt', $4)`,
        [north, `${n}-01-01 00:20+01`, `${n}-01-01 01:00+01`, dennis.correction],
      )
      await client.query('commit')

      return 'went through'
    }).catch((error: unknown) => (error as Error).message)

    await untilWaiting(stopped.holder(), 'advisory', 'insert into time_entries').finally(
      stopped.release,
    )

    expect((await asked).status).toBe(201)
    expect(await corrected).toBe(
      `Das Jahr ${String(oldYear)} dieser Person ist nach dem Löschkonzept gelöscht. ` +
        'Für dieses Jahr nimmt OpenGewerk nichts mehr an.',
    )
    // The year went whole, and the correction it never took is not there.
    expect(
      await count(
        "select count(*) as n from time_entries where user_id = 'kurt' and chain_year = $1",
        [oldYear],
      ),
    ).toBe(0)
  })

  it('lets a record of the year be changed in its row while the deletion holds its year, ordered by its row (#1043)', async () => {
    const dennis = await kraft(false)
    const o = String(oldYear)
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    // Held after it took the lock of the year and before it holds any row of it.
    const stopped = holdQuery(
      (statement) =>
        /from on_call_shifts\s+where user_id/i.test(statement) &&
        /for no key update/i.test(statement),
    )
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // The office saves a time on call, an absence and days of leave of the
    // year as their forms send them, with the fields the year is read from.
    // A change in its year waits for no lock of the year and holds only its
    // row; the deletion, let go, waits for that row and not the other way
    // round, which would be a deadlock. Rolled back, the rows stay as they were.
    await ownTransaction(async (client) => {
      try {
        await client.query("set local lock_timeout = '300ms'")

        for (const statement of [
          `update on_call_shifts set starts_at = starts_at, note = 'berichtigt'
            where user_id = 'kurt' and extract(year from (starts_at at time zone 'Europe/Berlin'))::int = ${o}`,
          `update absences set first_day = first_day, note = 'berichtigt' where id = '${dennis.vacation}'`,
          `update leave_entitlements set year = year, carried_half_days = 5
            where person_id = '${dennis.person}' and year = ${o}`,
        ]) {
          await client.query(statement)
        }
      } finally {
        stopped.release()
      }

      await waitingFor(admin, client, asked)
    })

    expect((await asked).status).toBe(201)
  })

  it('answers a deletion that meets a transmission in a deadlock as busy, and the transmission goes through (#1043)', async () => {
    const dennis = await kraft(false)
    const n = String(nextYear)
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // A transmission that wrote a record of this year first, and so holds the
    // counter of the business, and then a correction into the year the
    // deletion holds. The deletion waits for the counter first, and so it is
    // the one PostgreSQL breaks off.
    const transmitted = ownTransaction(async (client) => {
      // Let go after the first write, and also when it fails: the request
      // waits for the held statement, and the test for the request.
      try {
        await client.query(
          "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'kurt', true)",
          [north],
        )
        // PostgreSQL breaks off the session that looks for the deadlock
        // first, and each looks after its own deadlock_timeout. This one looks
        // last, so that it is the deletion, as the test means.
        await client.query("set local deadlock_timeout = '10s'")
        await client.query(
          `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
             values ($1, 'kurt', 'work', $2, $3, 'heute')`,
          [north, `${String(thisYear)}-01-05 07:00+01`, `${String(thisYear)}-01-05 15:00+01`],
        )
      } finally {
        stopped.release()
      }
      await waitingFor(admin, client, asked)
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values ($1, 'kurt', 'work', $2, $3, 'noch einmal berichtigt', $4)`,
        [north, `${n}-01-01 00:20+01`, `${n}-01-01 01:00+01`, dennis.correction],
      )
      await client.query('commit')

      return 'went through'
    }).catch((error: unknown) => (error as Error).message)

    const answer = await asked

    expect(answer.status).toBe(409)
    expect(refusal(answer)).toContain('gleichzeitig wurde ein Eintrag dafür geschrieben')
    expect(await transmitted).toBe('went through')
    expect(await count('select count(*) as n from erasures where record_id = $1', [key])).toBe(0)
  })

  it('lets two writes into a year of the same person pass each other while nothing is deleted (#1043)', async () => {
    const dennis = await kraft(false)
    const y = String(thisYear)

    // A transmission that wrote a customer first, and so holds the counter of
    // the business; the office saves days of leave of the person meanwhile and
    // waits for the counter; then the transmission writes a record of time of
    // the same person and year. Each takes the lock of the year shared, so the
    // record of time waits for nobody, the transmission ends, and the office
    // goes on after it.
    const transmitted = ownTransaction(async (transmission) => {
      await transmission.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'kurt', true)",
        [north],
      )
      await transmission.query(
        "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Zähler')",
        [north],
      )

      const saved = ownTransaction(async (office) => {
        await office.query(
          "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'bruno', true)",
          [north],
        )
        await office.query(
          `insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days)
             values ($1, $2, $3, 60, 0)`,
          [north, dennis.person, thisYear],
        )
        await office.query('commit')

        return 'went through'
      }).catch((error: unknown) => (error as Error).message)

      await waitingFor(admin, transmission, saved)
      await transmission.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
           values ($1, 'kurt', 'work', $2, $3, 'heute')`,
        [north, `${y}-01-05 07:00+01`, `${y}-01-05 15:00+01`],
      )
      await transmission.query('commit')

      return saved
    }).catch((error: unknown) => (error as Error).message)

    expect(await transmitted).toBe('went through')
  })

  it('refuses to link a file to an account with records in a year of the file that went, and links one without (#1132)', async () => {
    const dennis = await kraft(false)
    const o = String(oldYear)
    const sentence =
      `Das Jahr ${o} dieser Person ist nach dem Löschkonzept gelöscht. ` +
      'Für dieses Jahr nimmt OpenGewerk nichts mehr an.'
    // As the application, in the name of whoever leads, as the page of the
    // files writes it.
    const linked = (userId: string) =>
      refusedWith(
        database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
          tx.execute(
            sql.raw(`update people set user_id = '${userId}' where id = '${dennis.person}'`),
          ),
        ),
      )

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    // The account of the office has a record of time of the old year, from
    // before any file named it.
    await admin.query(
      `begin; set local app.user_id = 'bruno';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
       values ('${north}', 'bruno', 'work', '${o}-03-02 07:00+01', '${o}-03-02 15:00+01', 'ohne Akte');
       commit;`,
    )

    expect(await linked('bruno')).toBe(sentence)
    // An account with nothing in that year is linked as before.
    expect(await linked('lena')).toBe('went through')
    expect(await linked('kurt')).toBe('went through')

    // A time on call of the old year counts the same way.
    await admin.query(
      `insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
       values ($1, 'lena', $2, $3, 'ohne Akte')`,
      [north, `${o}-07-03 16:00+02`, `${o}-07-04 07:00+02`],
    )

    expect(await linked('lena')).toBe(sentence)
  })

  it('lets a link and a record of the account that meet wait for each other, so that the year that went takes nothing (#1132)', async () => {
    const dennis = await kraft(false)
    const o = String(oldYear)
    const sentence =
      `Das Jahr ${o} dieser Person ist nach dem Löschkonzept gelöscht. ` +
      'Für dieses Jahr nimmt OpenGewerk nichts mehr an.'
    const as = (client: PoolClient, userId: string) =>
      client.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
        [north, userId],
      )
    const link = async (client: PoolClient, userId: string) => {
      await as(client, 'bruno')
      await client.query('update people set user_id = $1 where id = $2', [userId, dennis.person])
    }
    const record = async (client: PoolClient, userId: string) => {
      await as(client, userId)
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
           values ($1, $2, 'work', $3, $4, 'gleichzeitig')`,
        [north, userId, `${o}-04-07 07:00+02`, `${o}-04-07 15:00+02`],
      )
    }
    // `first` keeps its transaction open until `second` waits for it, and
    // ends it then; the answer is that of `second`.
    const meeting = (
      first: (client: PoolClient) => Promise<void>,
      second: (client: PoolClient) => Promise<void>,
    ) =>
      ownTransaction(async (holder) => {
        await first(holder)

        const waiting = ownTransaction(async (client) => {
          await second(client)
          await client.query('commit')

          return 'went through'
        }).catch((error: unknown) => (error as Error).message)

        await waitingFor(admin, holder, waiting)
        await holder.query('commit')

        return waiting
      })

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    // The file goes to an account without records, and the account writes
    // one of the old year meanwhile: it waits and finds the file.
    expect(
      await meeting(
        (client) => link(client, 'lena'),
        (client) => record(client, 'lena'),
      ),
    ).toBe(sentence)
    // The other way round: an account without a file writes a record of the
    // old year, and the link that comes meanwhile waits and finds it.
    expect(
      await meeting(
        (client) => record(client, 'bruno'),
        (client) => link(client, 'bruno'),
      ),
    ).toBe(sentence)
    // A time on call the office plans for the account meanwhile, the same.
    expect(
      await meeting(
        (client) => link(client, 'kurt'),
        async (client) => {
          await as(client, 'bruno')
          await client.query(
            `insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
               values ($1, 'kurt', $2, $3, 'gleichzeitig')`,
            [north, `${o}-07-03 16:00+02`, `${o}-07-04 07:00+02`],
          )
        },
      ),
    ).toBe(sentence)

    // The file is with the account of the last link, and nothing counts with
    // it in the year that went.
    expect(
      await count('select count(*) as n from people where id = $1 and user_id = $2', [
        dennis.person,
        'kurt',
      ]),
    ).toBe(1)
    expect(
      await count(
        `select (select count(*) from time_entries t where t.user_id = 'kurt' and t.chain_year = $1)
              + (select count(*) from on_call_shifts s where s.user_id = 'kurt'
                  and extract(year from (s.starts_at at time zone 'Europe/Berlin')) = $1) as n`,
        [oldYear],
      ),
    ).toBe(0)
  })

  it('answers a link that meets a transmission of the account in a ring with a sentence, and links nothing (#1132)', async () => {
    const dennis = await kraft(false)
    const y = String(thisYear)

    // A transmission that wrote a customer first, and so holds the counter of
    // the business; the link takes the lock of the account and waits for the
    // counter; then the transmission writes a record of time of that account
    // and waits for the lock. A ring, and PostgreSQL breaks one side off.
    const transmitted = ownTransaction(async (transmission) => {
      await transmission.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true)",
        [north],
      )
      // PostgreSQL breaks off the session that looks for the ring first, and
      // each looks after its own deadlock_timeout. This one looks last, so
      // that it is the link, as the test means.
      await transmission.query("set local deadlock_timeout = '10s'")
      await transmission.query(
        "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Ring')",
        [north],
      )

      const linked = http()
        .patch(`/people/${dennis.person}`)
        .set('x-test-identity', owner)
        .send({ userId: 'lena' })
        .then((answer) => answer)

      await waitingFor(admin, transmission, linked)
      await transmission.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
           values ($1, 'lena', 'work', $2, $3, 'im Ring')`,
        [north, `${y}-01-05 07:00+01`, `${y}-01-05 15:00+01`],
      )
      await transmission.query('commit')

      return linked
    })

    const answer = await transmitted

    expect(answer.status).toBe(503)
    expect(refusal(answer)).toBe(
      'Gleichzeitig wurde etwas anderes gespeichert. Geändert ist nichts, bitte noch einmal versuchen.',
    )
    expect(
      await count('select count(*) as n from people where id = $1 and user_id = $2', [
        dennis.person,
        'kurt',
      ]),
    ).toBe(1)
    expect(await count("select count(*) as n from time_entries where note = 'im Ring'")).toBe(1)
  })

  it('keeps a link that comes while the year goes waiting, and refuses it then (#1132)', async () => {
    // With the years after, so that the file stays and the deletion leaves
    // its row alone.
    const dennis = await kraft()
    const key = staffYearKey(dennis.person, oldYear)

    await pass()
    // An account without a file, with a record of the old year.
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
       values ('${north}', 'lena', 'work', '${String(oldYear)}-03-02 07:00+01', '${String(oldYear)}-03-02 15:00+01', 'ohne Akte');
       commit;`,
    )

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    const linked = refusedWith(
      database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
        tx.execute(sql`update people set user_id = 'lena' where id = ${dennis.person}`),
      ),
    )

    await untilWaiting(stopped.holder(), 'advisory', 'update').finally(stopped.release)

    expect((await asked).status).toBe(201)
    expect(await linked).toBe(
      `Das Jahr ${String(oldYear)} dieser Person ist nach dem Löschkonzept gelöscht. ` +
        'Für dieses Jahr nimmt OpenGewerk nichts mehr an.',
    )
  })

  it('leaves a year whose file was linked between the list and the lock for the next pass, which takes it whole (#1132)', async () => {
    const dennis = await kraft(false)
    const key = staffYearKey(dennis.person, oldYear)

    // Without an account when the list is read: the year is due through its
    // absences and days of leave, and the records of the account count with
    // no file.
    await admin.query(
      `begin; set local app.user_id = 'bruno';
       update people set user_id = null where id = '${dennis.person}';
       commit;`,
    )
    await pass()

    const stopped = holdQuery((_statement, values) =>
      values.some((value) => typeof value === 'string' && value.startsWith('staff-year:')),
    )
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    // Before the lock of the year, so the link goes through.
    expect(
      await refusedWith(
        database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
          tx.execute(sql`update people set user_id = 'kurt' where id = ${dennis.person}`),
        ),
      ),
    ).toBe('went through')
    stopped.release()

    const answer = await asked

    expect(answer.status).toBe(409)
    expect(refusal(answer)).toContain('nicht zum Löschen fällig')
    expect(await count('select count(*) as n from erasures where record_id = $1', [key])).toBe(0)

    // The next deletion reads the year with the account, and nothing of it
    // stays behind.
    await erase('staff_year', [key]).expect(201)
    expect(
      await count(
        `select (select count(*) from time_entries where user_id = 'kurt' and chain_year = $1)
              + (select count(*) from on_call_shifts where user_id = 'kurt'
                  and extract(year from (starts_at at time zone 'Europe/Berlin')) = $1) as n`,
        [oldYear],
      ),
    ).toBe(0)
  })

  it('holds the file whose name goes with its last year from the moment it reads its account again (#1132)', async () => {
    const dennis = await kraft(false)

    await pass()
    await erase('person', [dennis.person]).expect(201)

    // Held right after the account was read again, before the records of
    // the year: the account `takeName` takes along is the one read.
    const stopped = holdQuery((statement) => /select id, corrects_entry_id,/.test(statement))
    const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
      (answer) => answer,
    )

    await reachedBefore(stopped, asked)

    try {
      await ownTransaction(async (client) => {
        await client.query("set local lock_timeout = '300ms'")
        await expect(
          client.query("update people set user_id = 'lena' where id = $1", [dennis.person]),
        ).rejects.toThrow(/lock timeout/)
      })
    } finally {
      stopped.release()
    }

    expect((await asked).status).toBe(201)
  })

  it('refuses a record of time or a time on call outside the years 1970 to the next, and takes the year after this one (GHSA-9f85-85g8-g7w3)', async () => {
    const next = thisYear + 1
    const later = String(next + 1)
    const sentence = (year: number | string) =>
      `OpenGewerk nimmt Arbeitszeit und Rufbereitschaft für die Jahre 1970 bis ${String(next)} an, nicht für ${String(year)}.`
    const written = (statement: string) =>
      ownTransaction(async (client) => {
        await client.query("select set_config('app.user_id', 'kurt', true)")
        await client.query(statement)
        await client.query('commit')

        return 'went through'
      }).catch((error: unknown) => (error as Error).message)

    await kraft(false)

    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
         values ('${north}', 'kurt', 'work', '1969-06-02 07:00+01', '1969-06-02 15:00+01', 'zu früh')`),
    ).toBe(sentence(1969))
    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
         values ('${north}', 'kurt', 'work', '${later}-06-02 07:00+02', '${later}-06-02 15:00+02', 'zu spät')`),
    ).toBe(sentence(later))
    expect(
      await written(`insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
         values ('${north}', 'kurt', '1969-06-05 16:00+01', '1969-06-06 07:00+01', 'zu früh')`),
    ).toBe(sentence(1969))
    expect(
      await written(`insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
         values ('${north}', 'kurt', '${later}-06-05 16:00+02', '${later}-06-06 07:00+02', 'zu spät')`),
    ).toBe(sentence(later))

    // The year after this one stays open, for what is planned ahead, and 1970
    // is the first year taken.
    expect(
      await written(`insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
         values ('${north}', 'kurt', '${String(next)}-06-05 16:00+02', '${String(next)}-06-06 07:00+02', 'geplant')`),
    ).toBe('went through')
    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
         values ('${north}', 'kurt', 'work', '1970-06-02 07:00+01', '1970-06-02 15:00+01', 'früh genug')`),
    ).toBe('went through')

    // A correction is bound by its own year, not by the year of its chain: an
    // entry from before 0163 in a year outside the bound can still be put
    // right, and a correction into such a year is refused.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'kurt', 'work', '1500-03-02 07:00+01', '1500-03-02 15:00+01', 'vertippt', 1500);
       alter table time_entries enable trigger chain_year_of_time_entries;
       commit;`,
    )

    const { rows } = await admin.query<{ id: string }>(
      "select id from time_entries where note = 'vertippt'",
    )
    const typo = rows[0]?.id ?? ''
    const kept = await admin.query<{ id: string }>(
      "select id from time_entries where note = 'früh genug'",
    )

    // And it asks the year 1500 of its chain without the lock of that year:
    // all it holds is the lock of the account.
    const corrected = await ownTransaction(async (client) => {
      await client.query("select set_config('app.user_id', 'kurt', true)")
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values ($1, 'kurt', 'work', $2, $3, 'berichtigt', $4)`,
        [north, `${String(thisYear)}-03-02 07:00+01`, `${String(thisYear)}-03-02 15:00+01`, typo],
      )

      const { rows: held } = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks
          where locktype = 'advisory' and pid = pg_backend_pid()`,
      )

      await client.query('commit')

      return held[0]?.n
    })

    expect(corrected).toBe(1)
    expect(await count("select count(*) as n from time_entries where note = 'berichtigt'")).toBe(1)
    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
         values ('${north}', 'kurt', 'work', '1969-06-02 07:00+01', '1969-06-02 15:00+01', 'zurück', '${kept.rows[0]?.id ?? ''}')`),
    ).toBe(sentence(1969))

    // Two more from before: one is withdrawn with its own times, which stays
    // in the year of its chain, and one moved into another year outside.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'kurt', 'work', '1501-03-02 07:00+01', '1501-03-02 15:00+01', 'zweimal getippt', 1501),
              ('${north}', 'kurt', 'work', '1502-03-02 07:00+01', '1502-03-02 15:00+01', 'falsch getippt', 1502);
       alter table time_entries enable trigger chain_year_of_time_entries;
       commit;`,
    )

    const typed = async (note: string) =>
      (await admin.query<{ id: string }>('select id from time_entries where note = $1', [note]))
        .rows[0]?.id ?? ''

    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id, withdrawn)
         values ('${north}', 'kurt', 'work', '1501-03-02 07:00+01', '1501-03-02 15:00+01', 'doppelt', '${await typed('zweimal getippt')}', true)`),
    ).toBe('went through')
    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
         values ('${north}', 'kurt', 'work', '1499-03-02 07:00+01', '1499-03-02 15:00+01', 'noch falscher', '${await typed('falsch getippt')}')`),
    ).toBe(sentence(1499))

    // A correction from before whose chain began in 1500 and whose own times
    // lie in 1503: it is withdrawn with its own times, the year of the entry
    // it corrects.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'kurt', 'work', '1500-12-31 22:00+01', '1500-12-31 23:00+01', 'kette alt', 1500);
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year, corrects_entry_id)
       select '${north}', 'kurt', 'work', '1503-01-02 07:00+01', '1503-01-02 08:00+01', 'kette quer', 1500, id
         from time_entries where note = 'kette alt';
       alter table time_entries enable trigger chain_year_of_time_entries;
       commit;`,
    )

    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id, withdrawn)
         values ('${north}', 'kurt', 'work', '1503-01-02 07:00+01', '1503-01-02 08:00+01', 'quer zurück', '${await typed('kette quer')}', true)`),
    ).toBe('went through')

    // An entry that names itself, or an entry of another account, finds no
    // entry of its own to stay with, and is bound like any.
    const itself = newId<'time-entry'>()

    expect(
      await written(`insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
         values ('${itself}', '${north}', 'kurt', 'work', '1500-06-02 07:00+01', '1500-06-02 15:00+01', 'sich selbst', '${itself}')`),
    ).toBe(sentence(1500))

    await admin.query(
      `begin; set local app.user_id = 'lena';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'lena', 'work', '1504-03-02 07:00+01', '1504-03-02 15:00+01', 'von lena', 1504);
       alter table time_entries enable trigger chain_year_of_time_entries;
       commit;`,
    )

    expect(
      await written(`insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
         values ('${north}', 'kurt', 'work', '1504-03-02 07:00+01', '1504-03-02 14:00+01', 'fremd', '${await typed('von lena')}')`),
    ).toBe(sentence(1504))
  })

  it('lets a correction of a year outside the bound and a deletion of that year meet without a record left in it, either way round (GHSA-9f85-85g8-g7w3)', async () => {
    const dennis = await kraft(false)

    // Records of 1501 and 1502 from before 0163, of the account of the file,
    // last written then, so that both years are due.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'kurt', 'work', '1501-03-02 07:00+01', '1501-03-02 15:00+01', 'alt 1501', 1501),
              ('${north}', 'kurt', 'work', '1502-03-02 07:00+01', '1502-03-02 15:00+01', 'alt 1502', 1502);
       alter table time_entries enable trigger chain_year_of_time_entries;
       set local session_replication_role = replica;
       update time_entries set updated_at = started_at where note like 'alt 15%';
       commit;`,
    )
    await pass()

    const idOf = async (note: string) =>
      (await admin.query<{ id: string }>('select id from time_entries where note = $1', [note]))
        .rows[0]?.id
    const correcting = (year: number, corrects: string | undefined) =>
      ownTransaction(async (client) => {
        await client.query("select set_config('app.user_id', 'kurt', true)")
        await client.query(
          `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
             values ($1, 'kurt', 'work', $2, $3, 'gekürzt', $4)`,
          [north, `${String(year)}-03-02 07:00+01`, `${String(year)}-03-02 14:00+01`, corrects],
        )
        await client.query('commit')

        return 'went through'
      }).catch((error: unknown) => (error as Error).message)
    const left = (year: number) =>
      count("select count(*) as n from time_entries where user_id = 'kurt' and chain_year = $1", [
        year,
      ])

    // The correction first, while the deletion is held before its line of the
    // protocol: the year asks no lock, so it goes through, and the deletion
    // may not remove the record the correction points at, and takes nothing.
    // Had it removed it, it would have found the correction it never read
    // when it counts what is left.
    {
      const key = staffYearKey(dennis.person, 1501)
      const stopped = holdQuery((statement) => protocolLine.test(statement))
      const asked = erase('staff_year', [key]).then((answer) => answer)

      await reachedBefore(stopped, asked)

      const corrected = await correcting(1501, await idOf('alt 1501')).finally(stopped.release)

      expect(corrected).toBe('went through')
      expect((await asked).status).toBe(409)
      expect(await count('select count(*) as n from erasures where record_id = $1', [key])).toBe(0)
      expect(await left(1501)).toBe(2)
    }

    // The deletion first, held after it removed the records, before it counts
    // what is left: the correction waits for the record it points at, which
    // the deletion holds removed, and fails on it once the deletion is through.
    {
      const key = staffYearKey(dennis.person, 1502)
      const stopped = holdQuery(
        (statement) =>
          /count\(\*\) from time_entries/.test(statement) &&
          /from leave_entitlements/.test(statement),
      )
      const asked = erase('staff_year', [key]).then((answer) => answer)

      await reachedBefore(stopped, asked)

      const corrected = correcting(1502, await idOf('alt 1502'))

      await untilWaiting(stopped.holder()).finally(stopped.release)

      expect((await asked).status).toBe(201)
      expect(await corrected).toMatch(/time_entries_correction_in_tenant/)
      expect(await left(1502)).toBe(0)
    }
  })

  it('keeps a link that comes while a year outside the bound goes waiting at the row of the file, and refuses it then (GHSA-9f85-85g8-g7w3)', async () => {
    const dennis = await kraft(false)
    const key = staffYearKey(dennis.person, 1501)
    const old = (who: string) =>
      `select set_config('app.user_id', '${who}', true);
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', '${who}', 'work', '1501-03-02 07:00+01', '1501-03-02 15:00+01', 'alt', 1501);`

    // Records of 1501 from before 0163, of the account of the file and of
    // another, last written then, so that the year of the file is due.
    await admin.query(
      `begin;
       alter table time_entries disable trigger chain_year_of_time_entries;
       ${old('kurt')}
       ${old('lena')}
       alter table time_entries enable trigger chain_year_of_time_entries;
       set local session_replication_role = replica;
       update time_entries set updated_at = '1501-03-02 15:00+01' where note = 'alt';
       commit;`,
    )
    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    const linked = refusedWith(
      database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
        tx.execute(sql`update people set user_id = 'lena' where id = ${dennis.person}`),
      ),
    )

    await untilWaiting(stopped.holder()).finally(stopped.release)

    expect((await asked).status).toBe(201)
    expect(await linked).toBe(
      'Das Jahr 1501 dieser Person ist nach dem Löschkonzept gelöscht. Für dieses Jahr nimmt OpenGewerk nichts mehr an.',
    )
  })

  it('asks the years of an account outside the bound without a lock when a file is linked to it, and refuses one of them that went (GHSA-9f85-85g8-g7w3)', async () => {
    const dennis = await kraft(false)
    const y = String(thisYear)

    // Records of an account from before 0163, in three years it takes no
    // more, and one of this year.
    await admin.query(
      `begin; set local app.user_id = 'lena';
       alter table time_entries disable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year)
       values ('${north}', 'lena', 'work', '1500-03-02 07:00+01', '1500-03-02 15:00+01', 'alt', 1500),
              ('${north}', 'lena', 'work', '1501-03-02 07:00+01', '1501-03-02 15:00+01', 'alt', 1501),
              ('${north}', 'lena', 'work', '1502-03-02 07:00+01', '1502-03-02 15:00+01', 'alt', 1502);
       alter table time_entries enable trigger chain_year_of_time_entries;
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
       values ('${north}', 'lena', 'work', '${y}-01-05 07:00+01', '${y}-01-05 15:00+01', 'heute');
       commit;`,
    )

    const link = async (client: PoolClient) => {
      await client.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'bruno', true)",
        [north],
      )
      await client.query('update people set user_id = $1 where id = $2', ['lena', dennis.person])
    }
    // Held open after the link, to count what it took.
    const locks = await ownTransaction(async (client) => {
      await link(client)

      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks
          where locktype = 'advisory' and pid = pg_backend_pid()`,
      )

      return rows[0]?.n
    })

    // The lock of the account and the one of this year, none for the three
    // years before 1970.
    expect(locks).toBe(2)

    // One of them went, as a deletion of it would have it.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${north}', 'staff_year', staff_year_key('${dennis.person}', 1501), 'Jahr 1501', false, 0, 'lena');
       commit;`,
    )

    expect(
      await ownTransaction(async (client) => {
        await link(client)
        await client.query('commit')

        return 'went through'
      }).catch((error: unknown) => (error as Error).message),
    ).toBe(
      'Das Jahr 1501 dieser Person ist nach dem Löschkonzept gelöscht. Für dieses Jahr nimmt OpenGewerk nichts mehr an.',
    )
  })

  it('refuses a record of any of the four kinds in a year that went, and takes one of a year kept (#1043)', async () => {
    const dennis = await kraft(false)
    const o = String(oldYear)
    const sentence =
      `Das Jahr ${o} dieser Person ist nach dem Löschkonzept gelöscht. ` +
      'Für dieses Jahr nimmt OpenGewerk nichts mehr an.'
    const written = (statement: string) =>
      ownTransaction(async (client) => {
        await client.query("select set_config('app.user_id', 'kurt', true)")
        await client.query(statement)

        return 'went through'
      }).catch((error: unknown) => (error as Error).message)

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    for (const statement of [
      `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note)
         values ('${north}', 'kurt', 'work', '${o}-06-02 07:00+02', '${o}-06-02 15:00+02', 'nachgetragen')`,
      `insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note)
         values ('${north}', 'kurt', '${o}-06-05 16:00+02', '${o}-06-06 07:00+02', 'nachgetragen')`,
      `insert into absences (tenant_id, person_id, kind, state, first_day, last_day, note)
         values ('${north}', '${dennis.person}', 'vacation', 'approved', '${o}-09-01', '${o}-09-02', 'nachgetragen')`,
      `insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days)
         values ('${north}', '${dennis.person}', ${o}, 60, 0)`,
    ]) {
      expect(await written(statement)).toBe(sentence)
    }

    // Moved into the year that went, an absence of a year kept is refused too.
    await admin.query(
      `insert into absences (tenant_id, person_id, kind, state, first_day, last_day, note)
         values ($1, $2, 'vacation', 'approved', $3, $4, 'verschoben')`,
      [north, dennis.person, `${String(thisYear)}-09-01`, `${String(thisYear)}-09-02`],
    )

    expect(
      await written(
        `update absences set first_day = '${o}-09-01', last_day = '${o}-09-02' where note = 'verschoben'`,
      ),
    ).toBe(sentence)
    // A year kept takes records as before.
    expect(
      await written(
        `insert into leave_entitlements (tenant_id, person_id, year, entitled_half_days, carried_half_days)
           values ('${north}', '${dennis.person}', ${String(thisYear)}, 60, 0)`,
      ),
    ).toBe('went through')
    // And so it is for the application role, in the name of the office: the
    // trigger sees the line of the protocol whatever the person may read on
    // the page.
    expect(
      await refusedWith(
        database.forTenant({ tenantId: north, userId: 'bruno' }, (tx) =>
          tx.execute(
            sql.raw(`insert into absences (tenant_id, person_id, kind, state, first_day, last_day, note)
              values ('${north}', '${dennis.person}', 'vacation', 'approved', '${o}-11-02', '${o}-11-03', 'vom Büro')`),
          ),
        ),
      ),
    ).toBe(sentence)
  })

  it('writes the day of a sickness as read again into its line of the protocol (#1033)', async () => {
    const dennis = await kraft()
    const corrected = `${String(oldYear)}-05-11` as IsoDate

    await pass()

    const stopped = holdQuery((statement) => /select last_day::text from absences/i.test(statement))
    const asked = erase('sickness', [dennis.oldSickness]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    // Its last day corrected after the list was read, and before the
    // deletion reads it again.
    await admin
      .query('update absences set last_day = $2 where id = $1', [dennis.oldSickness, corrected])
      .finally(stopped.release)

    expect((await asked).status).toBe(201)

    const { rows } = await admin.query<{ label: string; due_on: string }>(
      'select label, due_on::text from erasures where record_id = $1',
      [dennis.oldSickness],
    )

    expect(rows).toEqual([
      {
        label: sicknessErasureLabel(corrected),
        due_on: sicknessErasureDueOn(corrected, today, shippedRules),
      },
    ])
  })

  it('refuses a sickness whose last day was corrected so that it is not due, and deletes nothing (#1033)', async () => {
    const dennis = await kraft()

    await pass()

    const stopped = holdQuery((statement) => /select last_day::text from absences/i.test(statement))
    const asked = erase('sickness', [dennis.oldSickness]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    // Its last day corrected after the list was read to one a hundred days
    // back, and before the deletion reads it again: no longer due.
    await admin
      .query('update absences set last_day = $2 where id = $1', [
        dennis.oldSickness,
        addDays(today, -100),
      ])
      .finally(stopped.release)

    expect((await asked).status).toBe(409)
    expect(
      await count('select count(*) as n from absences where id = $1', [dennis.oldSickness]),
    ).toBe(1)
    expect(
      await count('select count(*) as n from erasures where record_id = $1', [dennis.oldSickness]),
    ).toBe(0)
  })

  it('tries a sickness again by itself whose last day was corrected in between, once it is as before (#1335)', async () => {
    const dennis = await kraft()
    const id = dennis.oldSickness
    const lastDay = async () =>
      (
        await admin.query<{ last_day: string }>(
          'select last_day::text from absences where id = $1',
          [id],
        )
      ).rows[0]?.last_day
    const correct = (day: string | undefined) =>
      admin.query('update absences set last_day = $2 where id = $1', [id, day])

    await pass()
    await http().put('/privacy/automations/sickness').set('x-test-identity', owner).expect(200)

    const before = await lastDay()
    const { rows } = await admin.query<{ id: string }>(
      'select id from deadlines where source_id = $1',
      [id],
    )
    // The pass has asked its source again, and is about to claim the deadline.
    const claim = holdQuery(
      (text, values) =>
        /^update "deadlines" set [^]*"reminded_for" = /.test(text) && values.includes(rows[0]?.id),
    )
    const going = noonPass().then(
      () => 'went through',
      (error: unknown) => reasonsOf(error).map(String).join(),
    )

    expect(await Promise.race([claim.reached.then(() => 'held'), going])).toBe('held')
    await correct(addDays(today, -100)).finally(claim.release)
    expect(await going).toContain('nicht mehr da oder nicht zum Löschen fällig')
    expect(await lastDay()).toBe(addDays(today, -100))

    await correct(before)
    await noonPass()
    expect(await lastDay()).toBeUndefined()
  })

  it('writes no line for a year that another deletion emptied meanwhile (#1033)', async () => {
    const dennis = await kraft(false)
    const key = staffYearKey(dennis.person, oldYear)

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [key]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // The same year asked for a second time, as a second click does: it read
    // the list as well and waits for the first.
    const again = erase('staff_year', [key]).then((answer) => answer)

    await untilWaiting(stopped.holder(), 'advisory', 'pg_advisory_xact_lock').finally(
      stopped.release,
    )

    expect((await asked).status).toBe(201)
    expect((await again).status).toBe(409)
    expect(await count('select count(*) as n from erasures where record_id = $1', [key])).toBe(1)
  })

  it('lets a second deletion of the same person wait until the first is through (#1033)', async () => {
    const dennis = await kraft()

    await pass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
      (answer) => answer,
    )

    await reachedBefore(stopped, asked)

    // A sickness of a later year, rows the year does not hold: it waits all
    // the same, at the lock of the person, and not somewhere in between.
    let through = false
    const sickness = erase('sickness', [dennis.dueSickness]).then((answer) => {
      through = true

      return answer
    })

    await untilWaiting(stopped.holder(), 'advisory', 'pg_advisory_xact_lock').finally(
      stopped.release,
    )

    expect(through).toBe(false)
    expect((await asked).status).toBe(201)
    expect((await sickness).status).toBe(201)
  })

  it('lets a deletion by itself give way to one by hand of the same person, and tries again in the next pass (#1033)', async () => {
    const dennis = await kraft()

    await byItself('sickness')
    await nightPass()

    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('person', [dennis.person]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    // The pass claims the deadline of each sickness and with it the chain of
    // the business, which the deletion by hand needs for its line next. It
    // does not wait for the lock of the person but gives up.
    let failed: unknown

    try {
      let ended = false

      failed = await Promise.race([
        noonPass()
          .then(
            () => 'went through',
            (error: unknown) => error,
          )
          .finally(() => {
            ended = true
          }),
        untilWaiting(stopped.holder(), 'advisory', undefined, () => ended).then(
          () => 'waited for the person',
        ),
      ])
    } finally {
      stopped.release()
    }

    expect(reasonsOf(failed).length).toBe(2)
    expect(onlyBusy(failed)).toBe(true)
    expect((await asked).status).toBe(201)
    expect(
      await count(`select count(*) as n from absences where id = any($1)`, [
        [dennis.dueSickness, dennis.oldSickness],
      ]),
    ).toBe(2)

    // Nothing of the claim stayed: the next pass deletes them.
    await noonPass()

    expect(
      await count(`select count(*) as n from absences where id = any($1)`, [
        [dennis.dueSickness, dennis.oldSickness],
      ]),
    ).toBe(0)
  })

  for (const change of [
    {
      kind: 'staff_year',
      what: 'an absence of the year',
      statement: (dennis: Fixture) =>
        [`update absences set note = 'berichtigt' where id = $1`, [dennis.vacation]] as const,
    },
    {
      kind: 'person',
      what: 'the access',
      statement: () =>
        [
          `update memberships set last_day = last_day where tenant_id = $1 and user_id = 'kurt'`,
          [north],
        ] as const,
    },
  ]) {
    it(`lets a deletion by itself give way to a change by hand of ${change.what}, which goes through (#1033)`, async () => {
      const dennis = await kraft(false)

      await byItself(change.kind)
      await nightPass()

      // Held after the pass claimed the deadline, before it takes the person.
      const stopped = holdQuery((statement) => /pg_try_advisory_xact_lock/i.test(statement))
      const run = noonPass().then(
        () => 'went through',
        (error: unknown) => error,
      )

      await Promise.race([
        stopped.reached,
        run.then((ended) => {
          throw new Error(`The pass ended before the lock of the person: ${String(ended)}`)
        }),
      ])

      const client = await admin.connect()
      let broken = false

      try {
        await client.query('begin')
        await client.query("select set_config('app.user_id', 'lena', true)")

        // The office changes a row the deletion holds: it takes the row and
        // waits for the chain, which the pass holds with its claim.
        const [statement, values] = change.statement(dennis)
        const changed = client.query(statement, [...values])

        changed.catch(() => undefined)
        await untilWaiting(stopped.holder()).finally(stopped.release)

        // The pass gives up and rolls back, and the change goes through. Its
        // commit comes before the end of the pass: the pass goes on to the
        // next deadline, whose claim waits for the chain the change holds.
        await expect(changed).resolves.toMatchObject({ rowCount: 1 })
        await client.query('commit')
      } finally {
        await client.query('rollback').catch(() => {
          broken = true
        })
        client.release(broken)
      }

      const failed = await run

      expect(onlyBusy(failed)).toBe(true)
    })
  }

  for (const record of [
    {
      kind: 'an absence',
      insert: (n: string, person: string) =>
        `insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day, note, created_at, updated_at)
           values ('${newId<'absence'>()}', '${north}', '${person}', 'vacation', 'approved',
                   '${n}-12-28', '${n}-12-31', 'Urlaub über Neujahr', '${n}-12-01 09:00+01', '${n}-12-01 09:00+01')`,
      prolong: (n: string, person: string) =>
        `update absences set last_day = '${String(Number(n) + 1)}-01-03' where person_id = '${person}' and note = 'Urlaub über Neujahr'`,
    },
    {
      kind: 'a record of time',
      insert: (n: string) =>
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, note, chain_year, created_at, updated_at)
           values ('${north}', 'kurt', 'work', '${n}-12-31 21:00+01', '${n}-12-31 23:30+01', 'Silvester', ${n},
                   '${n}-12-31 23:30+01', '${n}-12-31 23:30+01')`,
      prolong: (n: string) =>
        `update time_entries set ended_at = '${String(Number(n) + 1)}-01-01 01:00+01' where user_id = 'kurt' and note = 'Silvester'`,
    },
    {
      kind: 'a time on call',
      insert: (n: string) =>
        `insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, note, created_at, updated_at)
           values ('${north}', 'kurt', '${n}-12-28 16:00+01', '${n}-12-31 07:00+01', 'Bereitschaft',
                   '${n}-12-01 09:00+01', '${n}-12-01 09:00+01')`,
      prolong: (n: string) =>
        `update on_call_shifts set ends_at = '${String(Number(n) + 1)}-01-04 07:00+01' where user_id = 'kurt' and note = 'Bereitschaft'`,
    },
  ]) {
    it(`holds a year with ${record.kind} into the next until the end of that year (#1033)`, async () => {
      const dennis = await kraft(false)
      const n = String(nextYear)
      const key = staffYearKey(dennis.person, nextYear)
      const year = {
        key,
        personId: dennis.person,
        personName: 'Dennis',
        userId: 'kurt',
        year: nextYear,
        countsFrom: nextYear,
        dueOn: today,
      }
      const listed = async () => {
        await pass()

        return ((await dueFor(owner)) ?? []).map((entry) => entry.recordId)
      }
      const held = () =>
        database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
          holdStaffYear(tx, year, today),
        )
      // Written past the triggers, so that the moment of writing stays as
      // given and only the end of the record moves.
      const quietly = (statement: string) =>
        admin.query(`begin; set local session_replication_role = replica; ${statement}; commit;`)

      // Ending on 31 December, its year is due by its own end.
      await quietly(record.insert(n, dennis.person))

      expect(await listed()).toContain(key)
      expect(await held()).not.toBeNull()

      // Ending after New Year, the days of January belong to the pay of the
      // year after, and the year is kept until that one's end.
      await quietly(record.prolong(n, dennis.person))

      expect(await listed()).not.toContain(key)
      expect(await held()).toBeNull()
    })
  }

  it('deletes an entry from before that names itself as the one it corrects, with its year (#1044)', async () => {
    const dennis = await kraft(false)
    const self = newId<'time-entry'>()
    const o = String(oldYear)

    // Only a statement of its own writes such a row, the transmission refuses
    // it as a correction of nothing there. 0161 gives it the year it starts
    // in, and so the year counts it; its deletion has to take it too.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
       values ('${self}', '${north}', 'kurt', 'work', '${o}-04-01 07:00+02', '${o}-04-01 15:00+02', 'sich selbst', '${self}');
       set local session_replication_role = replica;
       update time_entries set updated_at = '${o}-04-01 15:00+02' where id = '${self}';
       commit;`,
    )

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    expect(await count('select count(*) as n from time_entries where id = $1', [self])).toBe(0)
  })

  it('puts a whole chain of corrections into the year of its first entry, past a hundred links too, and deletes it with that year (#1044)', async () => {
    const dennis = await kraft(false)
    const before = String(oldYear - 1)
    const o = String(oldYear)
    const key = staffYearKey(dennis.person, oldYear - 1)

    // An entry on New Year's Eve the year before, a correction that moves it
    // past New Year, and a hundred corrections of that one, all of them long
    // ago. Until 0161 the last of them, a hundred and one links from the
    // first, counted with the year of the first correction, and the two years
    // held each other.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       do $$
       begin
         for i in 0..101 loop
           insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values (md5('${dennis.family}' || i)::uuid, '${north}', 'kurt', 'work',
                   case when i = 0 then '${before}-12-31 22:00+01' else '${o}-01-01 00:10+01' end::timestamptz,
                   case when i = 0 then '${before}-12-31 23:30+01' else '${o}-01-01 01:00+01' end::timestamptz,
                   'Kette', case when i = 0 then null else md5('${dennis.family}' || (i - 1))::uuid end);
         end loop;
       end
       $$;
       set local session_replication_role = replica;
       update time_entries set updated_at = '${o}-01-01 01:00+01' where note = 'Kette';
       commit;`,
    )

    expect(
      await count(
        `select count(*) as n from time_entries
          where note = 'Kette' and chain_year = $1 and time_entry_year(id) = $1`,
        [oldYear - 1],
      ),
    ).toBe(102)

    await pass()

    expect(((await dueFor(owner)) ?? []).map((entry) => entry.recordId)).toContain(key)

    await erase('staff_year', [key]).expect(201)

    // The whole chain went with the year before, and the old year keeps its own.
    expect(await count("select count(*) as n from time_entries where note = 'Kette'")).toBe(0)
    expect(
      await count(
        "select count(*) as n from time_entries where user_id = 'kurt' and chain_year = $1",
        [oldYear],
      ),
    ).toBeGreaterThan(0)
  })

  it('shows a sickness to whoever keeps absences and a file only to whoever reads the files, in the list of deadlines as well', async () => {
    await kraft()
    await pass()

    expect(((await dueFor(office)) ?? []).map((entry) => entry.kind).sort()).toEqual([
      'sickness',
      'sickness',
    ])

    const kinds = async (who: string) => {
      const answer = await http()
        .get('/deadlines?status=all')
        .set('x-test-identity', who)
        .expect(200)

      return [...new Set((answer.body as { rows: { kind: string }[] }).rows.map((row) => row.kind))]
        .filter((kind) => kind.startsWith('privacy.'))
        .sort()
    }

    expect(await kinds(owner)).toEqual([
      'privacy.person_erasure',
      'privacy.sickness_erasure',
      'privacy.staff_year_erasure',
    ])
    expect(await kinds(office)).toEqual(['privacy.sickness_erasure'])
  })

  it('keeps a file while its access has not ended, and says why', async () => {
    const dennis = await kraft()

    await admin.query(
      `update memberships set last_day = null where tenant_id = $1 and user_id = 'kurt'`,
      [north],
    )
    await pass()

    expect(((await dueFor(owner)) ?? []).some((entry) => entry.kind === 'person')).toBe(false)

    const refused = await erase('person', [dennis.person]).expect(409)

    expect(refusal(refused)).toBe(
      'Eine ausgewählte Akte bleibt noch: Ihr Zugang hat keinen letzten Tag, der vorbei ist.',
    )
    expect(
      await count(`select count(*) as n from working_times where person_id = $1`, [dennis.person]),
    ).toBe(1)
  })

  it('keeps a file while overtime paid out has not gone to the payroll, and says why (#348)', async () => {
    const dennis = await kraft()
    const monthsAgo = (count: number) =>
      new Date(Date.UTC(thisYear, Number(today.slice(5, 7)) - 1 - count, 1))
        .toISOString()
        .slice(0, 10)
    const handover = async (month: string) => {
      const id = newId<'person'>()

      await admin.query(
        `insert into payroll_exports (id, tenant_id, month, settings) values ($1, $2, $3, '{}')`,
        [id, north, month],
      )

      return id
    }
    const told = (exportId: string, month: string, minutes: number) =>
      admin.query(
        `insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, minutes, count, salaried, personnel_number)
           values ($1, $2, $3, $4, 'overtime', $5, 1, false, 4711)`,
        [north, exportId, dennis.person, month, minutes],
      )
    const paidOut = (month: string, minutes: number) =>
      admin.query(
        `insert into overtime_payouts (tenant_id, person_id, month, minutes) values ($1, $2, $3, $4)
           on conflict (tenant_id, person_id, month) do update set minutes = excluded.minutes`,
        [north, dennis.person, month, minutes],
      )
    const offered = async () => {
      await pass()

      return ((await dueFor(owner)) ?? []).some((entry) => entry.kind === 'person')
    }

    expect(await offered()).toBe(true)

    // Before any month went out, it goes out with its own.
    await paidOut(monthsAgo(2), 60)
    expect(await offered()).toBe(false)
    expect(refusal(await erase('person', [dennis.person]).expect(409))).toBe(
      'Eine ausgewählte Akte bleibt noch: Eine Auszahlung von Überstunden ist noch nicht an die Lohnabrechnung übergeben.',
    )

    const first = await handover(monthsAgo(2))

    await told(first, monthsAgo(2), 60)
    expect(await offered()).toBe(true)

    // Put right since, and taken out again, it goes out as a change with the next.
    await paidOut(monthsAgo(2), 30)
    expect(await offered()).toBe(false)
    await paidOut(monthsAgo(2), 0)
    expect(await offered()).toBe(false)

    const second = await handover(monthsAgo(1))

    await told(second, monthsAgo(2), -60)
    expect(await offered()).toBe(true)

    // Of a month before the first that went out, the payroll never hears.
    await paidOut(monthsAgo(3), 60)
    expect(await offered()).toBe(true)
    // Nor of a change to one that began more than a year ago, or of one too long ago to go out.
    await handover(monthsAgo(13))
    await paidOut(monthsAgo(13), 60)
    await paidOut(`${String(thisYear - 2)}-12-01`, 60)
    expect(await offered()).toBe(true)
    await erase('person', [dennis.person]).expect(201)
  })

  it('keeps a file while somebody worked after the last day entered for them, and says why (#1381)', async () => {
    const dennis = await kraft()
    const left = Number(leftOn.slice(0, 4))
    const offered = async () => {
      await pass()

      return ((await dueFor(owner)) ?? []).some((entry) => entry.kind === 'person')
    }
    const worked = async (
      from: string,
      to: string,
      corrects: string | null = null,
      kind = 'work',
    ) => {
      const id = newId<'time-entry'>()

      await admin.query(
        `begin; set local app.user_id = 'kurt';
         insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id, withdrawn)
           values ('${id}', '${north}', 'kurt', '${kind}', '${from}', '${to}', 'Baustelle', ${corrects === null ? 'null, false' : `'${corrects}', true`});
         commit;`,
      )

      return id
    }
    const paid = async (
      month: string,
      kind: string,
      minutes: number,
      line: { readonly onDay?: string; readonly forMonth?: string } = {},
    ) => {
      const id = newId<'person'>()

      await admin.query(
        `insert into payroll_exports (id, tenant_id, month, settings) values ($1, $2, $3, '{}')`,
        [id, north, month],
      )
      await admin.query(
        `insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, on_day, minutes, count, salaried, personnel_number)
           values ($1, $2, $3, $4, $5, $6, $7, 1, false, 4711)`,
        [north, id, dennis.person, line.forMonth ?? month, kind, line.onDay ?? null, minutes],
      )
    }

    const takenBack = (kind: string) =>
      admin.query(
        `with later as (
           insert into payroll_exports (tenant_id, month, settings)
             select e.tenant_id, (e.month + interval '1 month')::date, e.settings from payroll_exports e
               join payroll_lines l on l.export_id = e.id where l.person_id = $1 and l.kind = $2
           returning id)
         insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, on_day, minutes, count, salaried, personnel_number)
           select l.tenant_id, later.id, l.person_id, l.for_month, l.kind, l.on_day, -l.minutes, -1, l.salaried, l.personnel_number
             from payroll_lines l, later where l.person_id = $1 and l.kind = $2`,
        [dennis.person, kind],
      )

    // The last shift goes on after midnight, and its supplements stand in the month after.
    await worked(`${String(left)}-07-01 00:30+02`, `${String(left)}-07-01 05:00+02`)
    await paid(`${String(left)}-07-01`, 'night', 270)
    await paid(`${String(left)}-08-01`, 'overtime', 600)
    expect(await offered()).toBe(true)

    // Time of a later day, until it is withdrawn.
    const later = await worked(`${String(left)}-07-02 07:00+02`, `${String(left)}-07-02 15:00+02`)

    expect(await offered()).toBe(false)
    expect(refusal(await erase('person', [dennis.person]).expect(409))).toBe(
      'Eine ausgewählte Akte bleibt noch: Nach dem eingetragenen letzten Tag stehen noch Arbeitszeiten oder Lohnzeilen. Bitte den letzten Tag in der Akte prüfen.',
    )
    // The page says so by itself, to whoever may read the files.
    expect(await heldFor(owner)).toEqual([
      {
        personId: dennis.person,
        name: `Dennis ${dennis.family}`,
        detail: `Akte, Austritt 30.06.${String(left)}`,
        reasons: [
          'Nach dem eingetragenen letzten Tag stehen noch Arbeitszeiten oder Lohnzeilen. Bitte den letzten Tag in der Akte prüfen.',
        ],
      },
    ])
    expect(await heldFor(office)).toEqual([])
    await worked(`${String(left)}-07-02 07:00+02`, `${String(left)}-07-02 15:00+02`, later)
    expect(await offered()).toBe(true)

    // A break left behind by itself is no work.
    await worked(`${String(left)}-07-02 12:00+02`, `${String(left)}-07-02 12:30+02`, null, 'break')
    expect(await offered()).toBe(true)

    // A shift that begins on the next day speaks against the last one where it goes beyond it.
    await worked(`${String(left)}-07-01 16:00+02`, `${String(left)}-07-02 00:00+02`)
    expect(await offered()).toBe(true)
    const night = await worked(`${String(left)}-07-01 23:00+02`, `${String(left)}-07-02 07:00+02`)

    expect(await offered()).toBe(false)
    await worked(`${String(left)}-07-01 23:00+02`, `${String(left)}-07-02 07:00+02`, night)
    expect(await offered()).toBe(true)

    // A month that went to the payroll, until its hours are taken back in a later one.
    await paid(`${String(left)}-09-01`, 'work', 480)
    expect(await offered()).toBe(false)
    await takenBack('work')
    expect(await offered()).toBe(true)

    // A day of a long sickness is a line without any hours.
    await paid(`${String(left)}-11-01`, 'sickness', 0)
    expect(await offered()).toBe(false)
    await takenBack('sickness')
    expect(await offered()).toBe(true)

    // The month that begins right after the last day: a line of a day counts by its day, and
    // the next one does not yet.
    const july = `${String(left)}-07-01`
    const next = (month: string) => `${String(left + 1)}-${month}-01`

    await paid(next('01'), 'public_holiday', 480, { forMonth: july, onDay: july })
    expect(await offered()).toBe(true)
    await paid(next('02'), 'vacation', 480, { forMonth: july, onDay: `${String(left)}-07-10` })
    expect(await offered()).toBe(false)
    await takenBack('vacation')
    expect(await offered()).toBe(true)

    // Its sum names no day: as much as one day can have speaks for nothing, more than that does.
    await paid(next('04'), 'work', 1_440, { forMonth: july })
    expect(await offered()).toBe(true)
    await paid(next('05'), 'work', 1, { forMonth: july })
    expect(await offered()).toBe(false)
    await admin.query('update payroll_lines set minutes = 0 where minutes = 1')
    expect(await offered()).toBe(true)
    await erase('person', [dennis.person]).expect(201)
  })

  it('lets a payout and a file that is deleted wait for each other, and gives way by itself (#348)', async () => {
    const dennis = await kraft()
    const lock = `select pg_try_advisory_xact_lock(hashtextextended('payroll:${north}', 0)) as taken`

    await byItself('person')
    await nightPass()

    // A payout, a handover or one taken back is under way: the pass does not wait for it.
    await ownTransaction(async (client) => {
      expect((await client.query<{ taken: boolean }>(lock)).rows[0]?.taken).toBe(true)

      const failed = await noonPass().then(
        () => 'went through',
        (error: unknown) => error,
      )

      expect(onlyBusy(failed)).toBe(true)
    })
    expect(
      await count(`select count(*) as n from working_times where person_id = $1`, [dennis.person]),
    ).toBe(1)

    // And what comes while the file goes waits until it is gone, and finds nobody.
    const stopped = holdQuery((statement) => protocolLine.test(statement))
    const asked = erase('person', [dennis.person]).then((answer) => answer)

    await reachedBefore(stopped, asked)

    const changed = http()
      .put(`/payroll/people/${dennis.person}`)
      .set('x-test-identity', owner)
      .send({ personnelNumber: 4_712 })
      .then((answer) => answer)
    const paid = http()
      .put(`/payroll/months/${String(thisYear - 1)}-12/people/${dennis.person}/payout`)
      .set('x-test-identity', owner)
      .send({ minutes: 60, seen: 0, exportedAt: null })
      .then((answer) => answer)

    await untilWaiting(stopped.holder(), undefined, undefined, undefined, 2).finally(
      stopped.release,
    )
    expect((await asked).status).toBe(201)

    for (const answer of [await changed, await paid]) {
      expect(refusal(answer)).toBe('Diese Person gibt es hier nicht.')
    }

    for (const table of ['payroll_people', 'overtime_payouts']) {
      expect(
        await count(`select count(*) as n from ${table} where person_id = $1`, [dennis.person]),
        table,
      ).toBe(0)
    }
  })

  it('says when a file went, and not when the deletion began to wait for a handover (#333)', async () => {
    const dennis = await kraft()

    await pass()

    const { asked, handedOver } = await ownTransaction(async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtextextended('payroll:${north}', 0))`)

      const answer = erase('person', [dennis.person]).then((response) => response)

      await waitingFor(admin, client, answer)

      // What goes out now still has the file, and the payroll compares the two moments.
      const { rows } = await client.query<{ now: Date }>('select clock_timestamp() as now')

      return { asked: answer, handedOver: rows[0]?.now ?? new Date(Number.NaN) }
    })

    expect((await asked).status).toBe(201)

    const { rows } = await admin.query<{ deleted_at: Date }>(
      'select deleted_at from people where id = $1',
      [dennis.person],
    )

    expect(rows[0]?.deleted_at.getTime()).toBeGreaterThanOrEqual(handedOver.getTime())
  })

  it('refuses what is not due, and deletes none of those asked for', async () => {
    const dennis = await kraft()

    await pass()

    const refused = await erase('sickness', [dennis.dueSickness, dennis.freshSickness]).expect(409)

    expect(refusal(refused)).toContain('nicht zum Löschen fällig')
    expect(await count(`select count(*) as n from absences where kind = 'sickness'`)).toBe(3)
    await erase('staff_year', [staffYearKey(dennis.person, nextYear)]).expect(409)
    expect(await count(`select count(*) as n from erasures`)).toBe(0)
  })
})

describe('a sickness that is due', () => {
  it('goes, every value of it blacked out, and the line of the protocol names the day and nobody', async () => {
    const dennis = await kraft()

    await pass()
    await erase('sickness', [dennis.dueSickness]).expect(201)

    expect(
      await count(`select count(*) as n from absences where id = $1`, [dennis.dueSickness]),
    ).toBe(0)
    expect(
      await count(
        `select count(*) as n from audit_entries
          where table_name = 'absences' and record_id = $1 and (old_value is not null or new_value is not null)`,
        [dennis.dueSickness],
      ),
    ).toBe(0)

    const { rows } = await admin.query<{ label: string; redactions: number; created_by: string }>(
      `select label, redactions, created_by from erasures where kind::text = 'sickness'`,
    )

    expect(rows).toEqual([
      {
        label: `Krankheit, letzter Tag ${germanDay(addDays(today, -400))}`,
        redactions: expect.any(Number),
        created_by: 'lena',
      },
    ])
    expect(rows[0]?.redactions).toBeGreaterThan(0)
  })

  it('is for whoever leads the business', async () => {
    const dennis = await kraft()

    await pass()
    await erase('sickness', [dennis.dueSickness], office).expect(403)
    expect(
      await count(`select count(*) as n from absences where id = $1`, [dennis.dueSickness]),
    ).toBe(1)
  })
})

describe('the time account of somebody records go of (#1329)', () => {
  /** Where the account of somebody stands, as the office reads it or they themselves. */
  async function standing(userId: string, by: 'the office' | 'themselves' = 'the office') {
    const asked =
      by === 'the office'
        ? http().get(`/time-account?userId=${userId}&from=${today}&to=${today}`)
        : http().get(`/time-account/mine?from=${today}&to=${today}`)
    const answer = await asked
      .set('x-test-identity', by === 'the office' ? owner : person(userId, ['technician']))
      .expect(200)

    return answer.body as { balanceMinutes: number; carriedThrough: string | null }
  }

  /** Where each account of the business is summed up to. */
  async function carries() {
    const { rows } = await admin.query<{
      person_id: string
      through: string
      minutes: number
      user_id: string | null
    }>(
      `select person_id, through_day::text as through, balance_minutes as minutes, user_id
         from time_account_carries order by person_id`,
    )

    return rows
  }

  it('stands as before without a sickness, and so does one nobody was sick in', async () => {
    const [sick, well] = [newId<'person'>(), newId<'person'>()]
    // Any day more than a year ago with hours agreed on it: every day has some.
    const day = addDays(today, -400)
    const sickness = newId<'absence'>()

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name, user_id) values
         ('${sick}', '${north}', 'Sina Krank', 'kurt'), ('${well}', '${north}', 'Wim Wohl', null);
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes,
           wednesday_minutes, thursday_minutes, friday_minutes, saturday_minutes, sunday_minutes)
         select '${north}', id, '${addDays(today, -420)}', 60, 60, 60, 60, 60, 60, 60
           from people where id in ('${sick}', '${well}');
       insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day)
         values ('${sickness}', '${north}', '${sick}', 'sickness', 'approved', '${addDays(day, -2)}', '${day}');
       insert into overtime_payouts (tenant_id, person_id, month, minutes)
         values ('${north}', '${sick}', date_trunc('month', '${day}'::date), 30);
       commit;`,
    )

    const hours = (
      id: string,
      from: string,
      until: string,
      corrects: string | null = null,
      on = addDays(day, -10),
    ) =>
      admin.query(
        `begin; set local app.user_id = 'kurt';
         insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values ('${id}', '${north}', 'kurt', 'work', '${on} ${from}+01', '${on} ${until}+01',
                   ${corrects === null ? 'null, null' : `'Ende vergessen', '${corrects}'`});
         commit;`,
      )
    const early = newId<'time-entry'>()

    await hours(early, '08:00', '10:00')

    const before = await standing('kurt')

    expect(before.carriedThrough).toBeNull()
    await pass()
    await erase('sickness', [sickness]).expect(201)
    expect(await count('select count(*) as n from absences where id = $1', [sickness])).toBe(0)

    const after = await standing('kurt')

    expect(after.balanceMinutes).toBe(before.balanceMinutes)
    // Both to the same day, and that is not the one of the sickness.
    expect(after.carriedThrough).not.toBe(day)

    const sums = await carries()
    const sumOf = (person: string) => sums.find((each) => each.person_id === person)

    expect(sums.map((each) => each.through)).toEqual([after.carriedThrough, after.carriedThrough])
    // Without the sickness of three days, the two hours and the half hour paid out, both
    // stand at the same.
    expect(sumOf(well)?.minutes).toBe((sumOf(sick)?.minutes ?? 0) - 3 * 60 - 120 + 30)

    // Recorded for a day before, or corrected, after it was summed up: it counts all the same.
    await hours(newId<'time-entry'>(), '12:00', '13:00')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 60)
    await hours(newId<'time-entry'>(), '08:00', '08:30', early)
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 60 - 90)
    // Not where the account had not begun yet, which counts no time at all.
    await hours(newId<'time-entry'>(), '12:00', '13:00', null, addDays(today, -430))
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 60 - 90)
    // Where it overlaps with what is there, the time is there once, as in the account itself.
    await hours(newId<'time-entry'>(), '12:30', '14:00')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 60 - 90 + 60)

    // And what was recorded after the last day takes nothing from the last shift.
    const lastDay = addDays(day, -5)

    await admin.query(
      `begin; set local app.user_id = 'lena';
       update people set left_on = '${lastDay}' where id = '${sick}'; commit;`,
    )

    const left = await standing('kurt')

    await admin.query(
      `begin; set local app.user_id = 'kurt';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at) values
         ('${north}', 'kurt', 'work', '${lastDay} 20:00+01', '${addDays(lastDay, 1)} 04:00+01'),
         ('${north}', 'kurt', 'work', '${addDays(lastDay, 1)} 02:00+01', '${addDays(lastDay, 1)} 05:00+01');
       commit;`,
    )
    expect((await standing('kurt')).balanceMinutes).toBe(left.balanceMinutes + 8 * 60)
  })

  it('is summed up by one deletion at a time, and stands as before after both', async () => {
    const [first, second] = [newId<'person'>(), newId<'person'>()]
    const [ofFirst, ofSecond] = [newId<'absence'>(), newId<'absence'>()]
    const day = addDays(today, -400)

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name, user_id) values
         ('${first}', '${north}', 'Anna Eins', 'kurt'), ('${second}', '${north}', 'Bodo Zwei', null);
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes,
           wednesday_minutes, thursday_minutes, friday_minutes, saturday_minutes, sunday_minutes)
         select '${north}', id, '${addDays(today, -420)}', 60, 60, 60, 60, 60, 60, 60
           from people where id in ('${first}', '${second}');
       insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day) values
         ('${ofFirst}', '${north}', '${first}', 'sickness', 'approved', '${addDays(day, -2)}', '${day}'),
         ('${ofSecond}', '${north}', '${second}', 'sickness', 'approved', '${day}', '${day}');
       commit;`,
    )
    await pass()

    const before = await standing('kurt')
    // Both saw that nothing was summed up, the later one would sum up without the
    // sickness the other took.
    const stopped = holdQuery((statement) => /for key share of "people"/i.test(statement))
    const secondGone = erase('sickness', [ofSecond]).then((answer) => answer)

    await reachedBefore(stopped, secondGone)

    const firstGone = erase('sickness', [ofFirst]).then((answer) => answer)

    await untilWaiting(stopped.holder(), 'advisory', 'pg_advisory_xact_lock').finally(
      stopped.release,
    )
    expect([(await firstGone).status, (await secondGone).status]).toEqual([201, 201])
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('counts once what was recorded while a deletion waited to sum up', async () => {
    const [file, sickness] = [newId<'person'>(), newId<'absence'>()]
    const day = addDays(today, -400)

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name, user_id) values ('${file}', '${north}', 'Anna Eins', 'kurt');
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes,
           wednesday_minutes, thursday_minutes, friday_minutes, saturday_minutes, sunday_minutes)
         values ('${north}', '${file}', '${addDays(today, -420)}', 60, 60, 60, 60, 60, 60, 60);
       insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day)
         values ('${sickness}', '${north}', '${file}', 'sickness', 'approved', '${day}', '${day}');
       commit;`,
    )
    await pass()

    const before = await standing('kurt')
    const stopped = holdQuery((statement) => /for key share of "people"/i.test(statement))
    const asked = erase('sickness', [sickness]).then((answer) => answer)

    await reachedBefore(stopped, asked)
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         values ('${north}', 'kurt', 'work', '${addDays(day, -10)} 08:00+01', '${addDays(day, -10)} 10:00+01');
       commit;`,
    )
    stopped.release()
    expect((await asked).status).toBe(201)
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 120)
  })

  it('counts what began before the youngest record in the sum and was saved after it', async () => {
    const [file, sickness] = [newId<'person'>(), newId<'absence'>()]
    const day = addDays(today, -400)
    const hours = (from: string, until: string) =>
      `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         values ('${north}', 'kurt', 'work', '${addDays(day, -10)} ${from}+01', '${addDays(day, -10)} ${until}+01');`

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name, user_id) values ('${file}', '${north}', 'Anna Eins', 'kurt');
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes,
           wednesday_minutes, thursday_minutes, friday_minutes, saturday_minutes, sunday_minutes)
         values ('${north}', '${file}', '${addDays(today, -420)}', 60, 60, 60, 60, 60, 60, 60);
       insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day)
         values ('${sickness}', '${north}', '${file}', 'sickness', 'approved', '${day}', '${day}');
       commit;`,
    )
    await pass()

    const before = await standing('kurt')
    const early = await admin.connect()

    try {
      // Its moment is the one of now, whenever it is saved.
      await early.query("begin; set local app.user_id = 'kurt'; select now()")
      await admin.query(`begin; set local app.user_id = 'kurt'; ${hours('08:00', '10:00')} commit;`)
      await erase('sickness', [sickness]).expect(201)
      await early.query(`${hours('12:00', '14:00')} commit;`)
    } finally {
      // After a failure in between its transaction is still open.
      await early.query('rollback').finally(() => {
        early.release()
      })
    }

    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes + 240)
  })

  /**
   * A file agreed to work an hour a day since long before, with ten hours recorded and
   * a sickness of one day, no holiday, in each of the months asked for, and what deletes one of
   * them as the deletion of its month does.
   */
  async function sickIn(months: readonly string[]) {
    const [file, other] = [newId<'person'>(), newId<'person'>()]

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name, user_id) values
         ('${file}', '${north}', 'Anna Eins', 'kurt'), ('${other}', '${north}', 'Bodo Zwei', null);
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes, tuesday_minutes,
           wednesday_minutes, thursday_minutes, friday_minutes, saturday_minutes, sunday_minutes)
         select '${north}', id, '2025-06-01', 60, 60, 60, 60, 60, 60, 60
           from people where id in ('${file}', '${other}');
       insert into absences (tenant_id, person_id, kind, state, first_day, last_day)
         select '${north}', '${file}', 'sickness', 'approved', (month || '-06')::date, (month || '-06')::date
           from unnest('{${months.join(',')}}'::text[]) as month;
       set local app.user_id = 'kurt';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         select '${north}', 'kurt', 'work', (month || '-10 07:00+01')::timestamptz, (month || '-10 17:00+01')::timestamptz
           from unnest('{${months.join(',')}}'::text[]) as month;
       commit;`,
    )

    return {
      file,
      other,
      /** Whom the file signs in with, or nobody. */
      signsInAs: (userId: string | null) =>
        admin.query('update people set user_id = $2 where id = $1', [file, userId]),
      goes: async (on: IsoDate, month: string) => {
        await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
          carryAccounts(tx, north, on, 'wait'),
        )
        await admin.query(
          `begin; set local session_replication_role = replica;
           delete from absences where person_id = '${file}' and first_day = '${month}-06'; commit;`,
        )
      },
    }
  }

  it('stands as before after each of two deletions in different months', async () => {
    const of = await sickIn(['2025-10', '2025-11'])
    const before = await standing('kurt')

    await of.goes('2026-10-12' as IsoDate, '2025-10')
    expect(await standing('kurt')).toMatchObject({
      balanceMinutes: before.balanceMinutes,
      carriedThrough: '2025-10-31',
    })
    await of.goes('2026-11-12' as IsoDate, '2025-11')
    expect(await standing('kurt')).toMatchObject({
      balanceMinutes: before.balanceMinutes,
      carriedThrough: '2025-11-30',
    })
    // Counted day by day, both would now count as an hour not worked.
    await admin.query('delete from time_account_carries')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes - 120)
  })

  it('stands as before where the file had no access while it was summed up again', async () => {
    const of = await sickIn(['2025-09', '2025-10', '2025-11'])
    const before = await standing('kurt')

    await of.goes('2026-10-12' as IsoDate, '2025-10')
    // What went with its year is in the sum alone, and stays there.
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from time_entries where user_id = 'kurt' and started_at < '2025-10-01'; commit;`,
    )
    await of.signsInAs(null)
    // On to the end of November, whose ten hours come into the sum without the access.
    await of.goes('2026-11-12' as IsoDate, '2025-11')
    await of.signsInAs('kurt')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('stands as before where the access came after the sum, and a year went in the same month', async () => {
    const of = await sickIn(['2025-10'])
    const before = await standing('kurt')

    await of.signsInAs(null)
    await of.goes('2026-10-12' as IsoDate, '2025-10')
    await of.signsInAs('kurt')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)

    // The records of time go, as with their year.
    await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
      carryAccounts(tx, north, '2026-10-12' as IsoDate, 'wait', [of.file]),
    )
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from time_entries where tenant_id = '${north}' and user_id = 'kurt'; commit;`,
    )
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('counts the time of whoever the file signs in with now, not of the access it had by mistake', async () => {
    const of = await sickIn(['2025-10'])

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         values ('${north}', 'lena', 'work', '2025-10-14 08:00+02', '2025-10-14 11:00+02'); commit;`,
    )

    const right = await standing('kurt')

    await of.signsInAs('lena')

    const wrong = await standing('lena')

    expect(wrong.balanceMinutes).toBe(right.balanceMinutes - 600 + 180)
    await of.goes('2026-10-12' as IsoDate, '2025-10')
    expect((await standing('lena')).balanceMinutes).toBe(wrong.balanceMinutes)
    await of.signsInAs('kurt')
    expect((await standing('kurt')).balanceMinutes).toBe(right.balanceMinutes)
  })

  it('has the time gone with a year again after a month with another access by mistake', async () => {
    const of = await sickIn(['2025-09', '2025-10', '2025-11'])
    const summedUpFor = async () =>
      (await carries()).find((each) => each.person_id === of.file)?.user_id

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at) values
         ('${north}', 'lena', 'work', '2025-10-14 08:00+02', '2025-10-14 11:00+02'),
         ('${north}', 'lena', 'work', '2025-11-14 08:00+01', '2025-11-14 12:00+01'); commit;`,
    )

    const right = await standing('kurt')

    await of.goes('2026-10-12' as IsoDate, '2025-10')
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from time_entries where user_id = 'kurt' and started_at < '2025-10-01'; commit;`,
    )
    await of.signsInAs('lena')

    const wrong = await standing('lena')

    // Three times ten hours of the one, three and four of the other.
    expect(wrong.balanceMinutes).toBe(right.balanceMinutes - 3 * 600 + 180 + 240)
    await of.goes('2026-11-12' as IsoDate, '2025-11')
    expect(await standing('lena')).toMatchObject({
      balanceMinutes: wrong.balanceMinutes,
      carriedThrough: '2025-11-30',
    })
    await of.signsInAs('kurt')
    expect((await standing('kurt')).balanceMinutes).toBe(right.balanceMinutes)

    // Not by mistake: a year of the other goes with the file, and the sum is theirs.
    await of.signsInAs('lena')
    expect(await summedUpFor()).toBe('kurt')
    await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
      carryAccounts(tx, north, '2026-11-12' as IsoDate, 'wait', [of.file]),
    )
    expect(await summedUpFor()).toBe('lena')
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from time_entries where tenant_id = '${north}' and user_id = 'lena'; commit;`,
    )
    expect((await standing('lena')).balanceMinutes).toBe(wrong.balanceMinutes)
  })

  it('is not summed up to an earlier day by a deletion that waited past the turn of the month', async () => {
    const of = await sickIn(['2025-10', '2025-11'])
    const before = await standing('kurt')

    await of.goes('2026-12-01' as IsoDate, '2025-11')
    // The deletion of a year, of the day before.
    await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
      carryAccounts(tx, north, '2026-11-30' as IsoDate, 'wait', [of.file]),
    )
    expect(await standing('kurt')).toMatchObject({
      balanceMinutes: before.balanceMinutes,
      carriedThrough: '2025-12-31',
    })
  })

  it('is summed up for whoever the file signs in with by now, where all the time before is there', async () => {
    const of = await sickIn(['2025-10', '2025-11'])

    await of.signsInAs('lena')
    await of.goes('2026-10-12' as IsoDate, '2025-10')
    await of.signsInAs('kurt')
    await of.goes('2026-11-12' as IsoDate, '2025-11')
    expect((await carries()).find((each) => each.person_id === of.file)?.user_id).toBe('kurt')
  })

  it('is no sum any more where somebody came back after the day it was summed up to', async () => {
    const of = await sickIn(['2025-10'])

    await of.goes('2026-10-12' as IsoDate, '2025-10')
    await admin.query('update people set joined_on = $2 where id = $1', [of.file, '2025-11-05'])

    const back = await standing('kurt')

    expect(back.carriedThrough).toBeNull()
    await admin.query('delete from time_account_carries')
    expect((await standing('kurt')).balanceMinutes).toBe(back.balanceMinutes)
  })

  it('is summed up with every new month where records of the staff go by themselves or went before', async () => {
    const of = await sickIn(['2025-10'])
    const throughOf = async () => (await carries()).map((each) => each.through)
    const passOn = (on: string) => runDeadlinesOf({ database }, north, new Date(`${on}T01:00:00Z`))

    // Where nothing of the staff is ever deleted, the account stays counted day by day.
    await passOn('2026-10-02')
    expect(await throughOf()).toEqual([])
    // Leads that go by themselves are nobody of the staff.
    await byItself('prospect')
    await passOn('2026-10-02')
    expect(await throughOf()).toEqual([])
    await byItself('sickness')
    await passOn('2026-10-02')
    expect(await throughOf()).toEqual(['2025-10-31', '2025-10-31'])

    // A file entered in the month waits for the next one: what was agreed may still be put right.
    const late = newId<'person'>()

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name) values ('${late}', '${north}', 'Cora Drei');
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes)
         values ('${north}', '${late}', '2025-06-01', 480); commit;`,
    )
    await passOn('2026-10-20')
    expect(await throughOf()).toHaveLength(2)

    // Deleted by hand from then on, it goes on with every month all the same.
    await admin.query('delete from erasure_automations')
    await passOn('2026-11-01')
    expect(await throughOf()).toEqual(['2025-11-30', '2025-11-30', '2025-11-30'])
    expect((await carries()).map((each) => each.person_id).toSorted()).toEqual(
      [of.file, of.other, late].toSorted(),
    )
  })

  it('waits for the next pass with the new month while something of the payroll is under way', async () => {
    await sickIn(['2025-10'])
    await byItself('staff_year')
    await ownTransaction(async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtextextended('payroll:${north}', 0))`)
      expect(await carryWithTheMonth(database, north, new Date('2026-10-02T01:00:00Z'))).toBe(false)
    })
    await ownTransaction(async (client) => {
      await client.query(`select id from people where tenant_id = '${north}' for update`)
      expect(await carryWithTheMonth(database, north, new Date('2026-10-02T01:00:00Z'))).toBe(false)
    })
    expect(await carries()).toEqual([])
    expect(await carryWithTheMonth(database, north, new Date('2026-10-02T01:00:00Z'))).toBe(true)
    // Once for the month.
    expect(await carryWithTheMonth(database, north, new Date('2026-10-02T01:01:00Z'))).toBe(false)
  })

  it('is summed up with the new month by the pass the server runs, for a reason of its own', async () => {
    await sickIn(['2025-10'])
    await byItself('sickness')
    await runDeadlineCycle({ database, now: () => new Date('2026-11-01T01:00:00Z') })
    expect((await carries()).map((each) => each.through)).toEqual(['2025-11-30', '2025-11-30'])

    const { rows } = await admin.query<{ reason: string }>(
      `select distinct reason from audit_entries
        where table_name = 'time_account_carries' and record_id in (select id from time_account_carries)`,
    )

    expect(rows).toEqual([{ reason: 'time_account.carry' }])
  })

  it('is summed up in every other business where that of one fails, and there with the next pass', async () => {
    await sickIn(['2025-10'])
    await byItself('sickness')

    const elsewhere = newId<'person'>()

    await admin.query(
      `begin; set local app.user_id = 'sven';
       insert into people (id, tenant_id, name) values ('${elsewhere}', '${south}', 'Doro Vier');
       insert into working_times (tenant_id, person_id, valid_from, monday_minutes)
         values ('${south}', '${elsewhere}', '2025-06-01', 480);
       insert into erasure_automations (tenant_id, kind, created_by) values ('${south}', 'sickness', 'sven');
       commit;`,
    )

    const cycle = () => runDeadlineCycle({ database, now: () => new Date('2026-11-01T01:00:00Z') })
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await admin.query(
      `alter table time_account_carries add constraint fails_in_the_north check (tenant_id <> '${north}')`,
    )

    try {
      await cycle()
      expect((await carries()).map((each) => each.person_id)).toEqual([elsewhere])
      expect(told.mock.calls.map(([line]) => line as unknown)).toEqual([
        `Die Zeitkonten des Betriebs ${north} sind nicht bis zum neuen Monat festgehalten.`,
      ])
    } finally {
      told.mockRestore()
      await admin.query('alter table time_account_carries drop constraint fails_in_the_north')
    }

    await cycle()
    expect(await carries()).toHaveLength(3)
  })

  it('is summed up before the same pass deletes a sickness, also after months without one', async () => {
    const of = await sickIn(['2025-10', '2025-11'])
    const sicknesses = () =>
      count(`select count(*) as n from absences where person_id = '${of.file}'`)
    // By day: at night nothing is done about what is due.
    const cycle = (on: string) =>
      runDeadlineCycle({ database, now: () => new Date(`${on}T11:00:00Z`) })

    await byItself('sickness')
    await cycle('2026-09-20')
    expect(await sicknesses()).toBe(2)
    // The server was off since.
    await cycle('2026-12-10')
    expect(await sicknesses()).toBe(0)
    expect((await carries()).map((each) => each.through)).toEqual(['2025-12-31', '2025-12-31'])

    const { rows } = await admin.query<{ reason: string }>(
      `select distinct reason from audit_entries
        where table_name = 'time_account_carries' and record_id in (select id from time_account_carries)`,
    )

    expect(rows).toEqual([{ reason: 'time_account.carry' }])
  })

  it('is not summed up again with a sickness, which would say in the change log whose it was', async () => {
    const dennis = await kraft()

    await pass()
    await byItself('sickness')
    expect(await carryWithTheMonth(database, north, new Date())).toBe(true)
    await admin.query('delete from erasure_automations')
    // Recorded since, as on any day: the sum would come out as another.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         values ('${north}', 'kurt', 'work', '${String(nextYear)}-02-03 07:00+01', '${String(nextYear)}-02-03 09:00+01');
       commit;`,
    )

    const told = () =>
      count(`select count(*) as n from audit_entries where table_name = 'time_account_carries'`)
    const [before, lines] = [await standing('kurt'), await told()]

    await erase('sickness', [dennis.dueSickness]).expect(201)
    expect(await told()).toBe(lines)
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('stands as before where the access came after the sum and then a year is deleted', async () => {
    const dennis = await kraft()
    const [other, sickness] = [newId<'person'>(), newId<'absence'>()]
    const day = addDays(today, -400)

    await admin.query(
      `begin; set local app.user_id = 'lena';
       update people set user_id = null where id = '${dennis.person}';
       insert into people (id, tenant_id, name) values ('${other}', '${north}', 'Bodo Zwei');
       insert into absences (id, tenant_id, person_id, kind, state, first_day, last_day)
         values ('${sickness}', '${north}', '${other}', 'sickness', 'approved', '${day}', '${day}');
       commit;`,
    )
    await pass()
    await erase('sickness', [sickness]).expect(201)
    expect((await carries()).map((each) => each.person_id)).toEqual([dennis.person])
    await admin.query("update people set user_id = 'kurt' where id = $1", [dennis.person])

    const before = await standing('kurt')

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('stays with the access before where a year goes in which the one by mistake recorded nothing', async () => {
    const dennis = await kraft()
    const signsInAs = (userId: string) =>
      admin.query('update people set user_id = $2 where id = $1', [dennis.person, userId])

    await byItself('sickness')
    expect(await carryWithTheMonth(database, north, new Date())).toBe(true)

    const before = await standing('kurt')

    // What was recorded in the year is in the sum alone.
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from time_entries where user_id = 'kurt' and started_at < '${String(oldYear + 1)}-01-01';
       delete from on_call_shifts where user_id = 'kurt'; commit;`,
    )
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
    await signsInAs('bruno')
    await pass()
    // Its leave goes, and no time of the other.
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    await signsInAs('kurt')
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
  })

  it('is in the change log as what it is, also where the deletion sums it up itself', async () => {
    const dennis = await kraft()

    await pass()
    await erase('sickness', [dennis.dueSickness]).expect(201)

    const { rows } = await admin.query<{ table_name: string; reason: string }>(
      `select distinct table_name, reason from audit_entries
        where (table_name = 'time_account_carries' and record_id in (select id from time_account_carries))
           or (table_name = 'absences' and operation = 'delete' and record_id = $1)
        order by table_name`,
      [dennis.dueSickness],
    )

    expect(rows).toEqual([
      { table_name: 'absences', reason: 'privacy.erase' },
      { table_name: 'time_account_carries', reason: 'time_account.carry' },
    ])
  })

  it('is told to nobody but its own person, also where the file had the access of another', async () => {
    const of = await sickIn(['2025-10'])

    await of.signsInAs('lena')
    await of.goes('2026-10-12' as IsoDate, '2025-10')
    await of.signsInAs(null)
    await admin.query("update people set user_id = 'lena' where id = $1", [of.other])

    const told = async (id: string) => {
      const report = await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
        gatherAccessReport(tx, 'person', id),
      )

      return report?.tables.get('time_account_carries')?.map((row) => row['person_id'])
    }

    expect(await told(of.other)).toEqual([of.other])
    expect(await told(of.file)).toEqual([of.file])
  })

  it.each(['the office', 'themselves'] as const)(
    'is read by %s as of one moment, also while a sickness goes',
    async (by) => {
      const of = await sickIn(['2025-10'])
      const before = await standing('kurt', by)
      // It found nothing summed up, and asks for the absences next.
      const stopped = holdQuery((statement) => /from "absences"/i.test(statement))
      const read = standing('kurt', by)

      await stopped.reached
      await of.goes('2026-10-12' as IsoDate, '2025-10')
      stopped.release()
      expect(await read).toMatchObject({
        balanceMinutes: before.balanceMinutes,
        carriedThrough: null,
      })
      expect(await standing('kurt')).toMatchObject({
        balanceMinutes: before.balanceMinutes,
        carriedThrough: '2025-10-31',
      })
    },
  )

  it('says that the year changed where its file lost the access while it went', async () => {
    const dennis = await kraft()

    await pass()
    await ownTransaction(async (client) => {
      await client.query(
        `select set_config('app.user_id', 'lena', true); update people set user_id = null where id = '${dennis.person}'`,
      )

      const asked = erase('staff_year', [staffYearKey(dennis.person, oldYear)]).then(
        (answer) => answer,
      )

      // It read the file with its access, and waits for the counter this holds.
      await waitingFor(admin, client, asked)
      await client.query('commit')

      const answer = await asked

      expect(answer.status).toBe(409)
      expect(refusal(answer)).toContain('hat sich während des Löschens geändert')
    })
    expect(await count('select count(*) as n from erasures')).toBe(0)
  })

  it('tells nothing of a day summed up, so that none is seen to lack a sickness', async () => {
    const dennis = await kraft()

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    const { body } = await http()
      .get(`/time-account?userId=kurt&from=${String(nextYear)}-01-01&to=${String(nextYear)}-12-31`)
      .set('x-test-identity', owner)
      .expect(200)
    const { days } = body as { days: { targetMinutes: number; workedMinutes: number }[] }

    expect(days.filter((each) => each.targetMinutes + each.workedMinutes > 0)).toEqual([])
  })

  it('stands as before without a year of its time', async () => {
    const dennis = await kraft()
    const before = await standing('kurt')

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    expect((await standing('kurt')).balanceMinutes).toBe(before.balanceMinutes)
    // The sum goes with the file.
    expect(await carries()).toHaveLength(1)
    await erase('person', [dennis.person]).expect(201)
    expect(await carries()).toEqual([])
  })
})

describe('the locks of the database (0131)', () => {
  it('let nothing of the staff go without a line of the protocol in the same transaction', async () => {
    const dennis = await kraft()
    const refusals = [
      [`delete from absences where id = '${dennis.dueSickness}'`, 'Eine Abwesenheit wird nur'],
      [`delete from absences where id = '${dennis.vacation}'`, 'Eine Abwesenheit wird nur'],
      [
        `delete from leave_entitlements where person_id = '${dennis.person}'`,
        'Der Urlaubsanspruch',
      ],
      [
        `delete from working_times where person_id = '${dennis.person}'`,
        'Eine vereinbarte Arbeitszeit',
      ],
      [`delete from qualifications where person_id = '${dennis.person}'`, 'Eine Qualifikation'],
      [`delete from location_consents where user_id = 'kurt'`, 'Eine Antwort zur Erfassung'],
      [`delete from on_call_shifts where user_id = 'kurt'`, 'Eine Zeit der Rufbereitschaft'],
      [`delete from time_entries where id = '${dennis.correction}'`, 'Ein Zeiteintrag wird'],
    ] as const

    for (const [statement, sentence] of refusals) {
      expect(await refusedWith(asApplication(statement))).toContain(sentence)
    }
  })

  it('let a year go only with its own line, and not the year after with it', async () => {
    const dennis = await kraft()
    const line = (key: string) =>
      `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
         values ('${north}', 'staff_year', '${key}', 'Probe', false, 0, 'lena');`

    // The line of the old year opens the old year, and nothing of the next.
    expect(
      await refusedWith(
        asApplication(
          `${line(staffYearKey(dennis.person, oldYear))}
           delete from leave_entitlements where person_id = '${dennis.person}' and year = ${String(nextYear)};`,
        ),
      ),
    ).toContain('Der Urlaubsanspruch')
    expect(
      await refusedWith(
        asApplication(
          `${line(staffYearKey(dennis.person, oldYear))}
           delete from leave_entitlements where person_id = '${dennis.person}' and year = ${String(oldYear)};`,
        ),
      ),
    ).toBe('went through')
  })
})

describe('a year of a person that is due', () => {
  it('takes the time, the times on call, the absences and the days of leave of that year, a correction after New Year with its entry, and leaves the year after', async () => {
    const dennis = await kraft()

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    const years = async (table: string, column: string, where: string) => {
      const { rows } = await admin.query<{ year: number }>(
        `select distinct extract(year from (${column}))::int as year from ${table} where ${where} order by 1`,
      )

      return rows.map((row) => Number(row.year))
    }

    expect(
      await years('time_entries', "started_at at time zone 'Europe/Berlin'", `user_id = 'kurt'`),
    ).toEqual([nextYear])
    expect(
      await count(`select count(*) as n from time_entries where id in ($1, $2)`, [
        dennis.lastEntry,
        dennis.correction,
      ]),
    ).toBe(0)
    expect(
      await years('on_call_shifts', "starts_at at time zone 'Europe/Berlin'", `user_id = 'kurt'`),
    ).toEqual([nextYear])
    expect(
      await years('absences', 'first_day', `person_id = '${dennis.person}' and kind = 'vacation'`),
    ).toEqual([nextYear])
    expect(
      await years('leave_entitlements', 'make_date(year, 1, 1)', `person_id = '${dennis.person}'`),
    ).toEqual([nextYear])

    // The file, the name and the answer about the place stay: the file is not due with it.
    expect(
      await count(`select count(*) as n from people where id = $1 and name = $2`, [
        dennis.person,
        `Dennis ${dennis.family}`,
      ]),
    ).toBe(1)
    expect(await count(`select count(*) as n from location_consents where user_id = 'kurt'`)).toBe(
      1,
    )

    const { rows } = await admin.query<{ label: string; record_id: string }>(
      `select label, record_id::text from erasures where kind::text = 'staff_year'`,
    )

    expect(rows).toEqual([
      {
        label: `Arbeitszeiten und Urlaub ${String(oldYear)}`,
        record_id: staffYearKey(dennis.person, oldYear),
      },
    ])
  })

  it('makes every device drop the records of time and the times on call it holds', async () => {
    const dennis = await kraft()
    const narrowed = async () => {
      const answer = await http()
        .get('/sync?since=0')
        .set('x-test-identity', technician)
        .expect(200)

      return (answer.body as { narrowed: Record<string, string> }).narrowed
    }

    const before = await narrowed()

    expect(before['time_entries']).toBe('user:kurt')
    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    const after = await narrowed()

    expect(after['time_entries']).toBe('user:kurt:erased:1')
    expect(after['on_call_shifts']).not.toBe(before['on_call_shifts'])
  })

  // A conflict of the sync keeps the values of its record (GHSA-6c73-4mm5-wv3m):
  // the deletion empties those about the records it takes, and leaves those of
  // the year after.
  it('empties the conflicts of the sync about the records it takes, and leaves those of the year after', async () => {
    const dennis = await kraft()
    const { rows: later } = await admin.query<{ id: string }>(
      'select id from time_entries where note = $1 order by started_at desc limit 1',
      [`Baustelle ${dennis.family}`],
    )
    const conflict = async (recordId: string) => {
      const id = newId()

      await admin.query(
        `insert into sync_conflicts (id, tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ($1, $2, uuidv7(), 'time_entries', $3, 'changed_elsewhere', '{note}', $4, $5, $6,
                   'telefon-kurt', 'kurt', now())`,
        [
          id,
          north,
          recordId,
          JSON.stringify({ note: `Silvester bei ${dennis.family}, neu` }),
          JSON.stringify({ note: `Silvester bei ${dennis.family}` }),
          JSON.stringify({ note: `Silvester bei ${dennis.family}, berichtigt` }),
        ],
      )

      return id
    }
    const emptied = [await conflict(dennis.lastEntry), await conflict(dennis.correction)]
    const kept = await conflict(later[0]?.id ?? '')

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    const { rows } = await admin.query<{ id: string }>(
      'select id, fields, wanted, seen, found from sync_conflicts where id = any($1) order by id',
      [emptied],
    )

    expect(rows).toEqual(
      [...emptied].sort().map((id) => ({ id, fields: [], wanted: {}, seen: {}, found: {} })),
    )
    expect(
      (await admin.query('select fields, found from sync_conflicts where id = $1', [kept])).rows,
    ).toEqual([{ fields: ['note'], found: { note: `Silvester bei ${dennis.family}, berichtigt` } }])
  })

  // The server refused them, so no row of them goes with the year; a deletion of
  // the customer leaves them, as the time is the staff's (GHSA-9fqg-2836-72wm).
  it('empties the conflicts about time the server never took with its year, and the rest with the name', async () => {
    const dennis = await kraft(false)
    const then = `${String(oldYear)}-12-31T20:00:00.000Z`
    const sent = new Map<string, object>()
    const refused = async (
      entity: string,
      wanted: object,
      { userId = 'kurt', came = then } = {},
    ) => {
      const recordId = newId()
      const values = { ...wanted, note: 'Keller' }

      await admin.query(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at, created_at)
           values ($1, uuidv7(), $2, $3, 'record_missing', '{note}', $4, '{"note":"Vorher"}', '{"note":"Am Server"}',
                   'telefon-kurt', $5, now(), $6)`,
        [north, entity, recordId, JSON.stringify(values), userId, came],
      )

      sent.set(recordId, JSON.parse(JSON.stringify(values)) as object)

      return recordId
    }
    /** Those without a value left. Every other one still has all of its own. */
    const emptied = async (ids: string[]) => {
      const { rows } = await admin.query<{ record_id: string; wanted: object }>(
        'select record_id, fields, wanted, seen, found from sync_conflicts where record_id = any($1)',
        [ids],
      )
      const gone = rows.filter(({ wanted }) => Object.keys(wanted).length === 0)

      expect(rows).toHaveLength(ids.length)

      for (const row of rows) {
        expect(row).toEqual({
          record_id: row.record_id,
          ...(gone.includes(row)
            ? { fields: [], wanted: {}, seen: {}, found: {} }
            : {
                fields: ['note'],
                wanted: sent.get(row.record_id),
                seen: { note: 'Vorher' },
                found: { note: 'Am Server' },
              }),
        })
      }

      return gone.map((row) => row.record_id)
    }
    // Its last record came on New Year's Day after it, so its period counts from the
    // end of the next, and what came to be until then is as old.
    const ofTheYear = [
      await refused('time_entries', { startedAt: `${String(nextYear)}-12-31T22:59:00.000Z` }),
      await refused('on_call_shifts', { startsAt: `${String(oldYear)}-05-01T14:00:00.000Z` }),
      // Entered by somebody else for him.
      await refused(
        'on_call_shifts',
        { startsAt: `${String(oldYear)}-06-01T14:00:00.000Z`, userId: 'kurt' },
        { userId: 'bruno' },
      ),
      // To midnight in Germany.
      await refused('time_entries', {
        startedAt: `${String(nextYear)}-12-31T18:00:00.000Z`,
        endedAt: `${String(nextYear)}-12-31T23:00:00.000Z`,
      }),
      // The same year, written with another offset.
      await refused('time_entries', { startedAt: `${String(nextYear + 1)}-01-01T00:30:00+02:00` }),
      // No moments, which hold nothing up: their coming counts.
      await refused('time_entries', {
        startedAt: 'infinity',
        endedAt: `${String(oldYear)}-02-31T07:00:00.000Z`,
      }),
      await refused('on_call_shifts', { startsAt: '4714-11-24 00:00:00+00 BC', endsAt: 7 }),
    ]
    const later = [
      // New Year in Germany.
      await refused('time_entries', { startedAt: `${String(nextYear)}-12-31T23:00:00.000Z` }),
      await refused('on_call_shifts', { startsAt: `${String(nextYear + 1)}-05-01T14:00:00.000Z` }),
      // Over midnight, and sent after New Year.
      await refused('time_entries', {
        startedAt: `${String(nextYear)}-12-31T21:00:00.000Z`,
        endedAt: `${String(nextYear + 1)}-01-01T02:00:00.000Z`,
      }),
      await refused(
        'time_entries',
        { startedAt: `${String(nextYear)}-12-30T07:00:00.000Z` },
        { came: `${String(nextYear + 1)}-01-04T07:00:00.000Z` },
      ),
    ]
    const ofOthers = await refused(
      'time_entries',
      { startedAt: `${String(oldYear)}-03-04T06:00:00.000Z` },
      { userId: 'bruno' },
    )
    // Of a year the business still keeps something of.
    const yearBefore = oldYear - 1

    await admin.query(
      `begin;
       set local app.user_id = 'kurt';
       insert into time_entries (tenant_id, user_id, kind, started_at, ended_at, created_at)
         values ('${north}', 'kurt', 'work', '${String(yearBefore)}-03-04 07:00+01', '${String(yearBefore)}-03-04 15:30+01', '${String(yearBefore)}-03-04 15:30+01');
       insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at, created_at)
         values ('${north}', 'kurt', '${String(yearBefore - 1)}-03-04 16:00+01', '${String(yearBefore - 1)}-03-05 07:00+01', '${String(yearBefore)}-01-05 07:00+01');
       set local session_replication_role = replica;
       update time_entries set updated_at = created_at
        where tenant_id = '${north}' and user_id = 'kurt' and chain_year = ${String(yearBefore)};
       update on_call_shifts set updated_at = created_at
        where tenant_id = '${north}' and user_id = 'kurt' and ends_at < '${String(yearBefore)}-01-01';
       commit;`,
    )

    const ofKept = [
      await refused(
        'time_entries',
        { startedAt: `${String(yearBefore)}-03-05T06:00:00.000Z` },
        { came: `${String(yearBefore)}-03-05T14:00:00.000Z` },
      ),
      // Its first half hour in Germany, still the year before in UTC.
      await refused(
        'time_entries',
        { startedAt: `${String(yearBefore - 1)}-12-31T23:30:00.000Z` },
        { came: `${String(yearBefore)}-01-01T14:00:00.000Z` },
      ),
    ]
    // Of the year after, and corrects an entry of the year that is kept.
    const [entry] = (
      await admin.query<{ id: string }>(
        "select id from time_entries where tenant_id = $1 and user_id = 'kurt' and chain_year = $2",
        [north, yearBefore],
      )
    ).rows

    ofKept.push(
      await refused(
        'time_entries',
        { startedAt: `${String(oldYear)}-01-02T07:00:00.000Z`, correctsEntryId: entry?.id },
        { came: `${String(oldYear)}-01-02T14:00:00.000Z` },
      ),
      // The key as another device may write it.
      await refused(
        'time_entries',
        {
          startedAt: `${String(oldYear)}-01-03T07:00:00.000Z`,
          correctsEntryId: entry?.id.toUpperCase(),
        },
        { came: `${String(oldYear)}-01-03T14:00:00.000Z` },
      ),
    )

    // Of one of which only a time on call stands. Both came the year after, from
    // whose end the period counts.
    const ofOnCall = await refused(
      'on_call_shifts',
      { startsAt: `${String(yearBefore - 1)}-04-01T14:00:00.000Z` },
      { came: `${String(yearBefore)}-01-05T14:00:00.000Z` },
    )
    const all = [...ofTheYear, ...later, ...ofKept, ofOnCall, ofOthers]

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    expect((await emptied(all)).sort()).toEqual([...ofTheYear].sort())

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, yearBefore)]).expect(201)
    expect((await emptied(all)).sort()).toEqual([...ofTheYear, ...ofKept].sort())

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, yearBefore - 1)]).expect(201)
    expect((await emptied(all)).sort()).toEqual([...ofTheYear, ...ofKept, ofOnCall].sort())

    await pass()
    await erase('person', [dennis.person]).expect(201)
    expect((await emptied(all)).sort()).toEqual(
      [...ofTheYear, ...ofKept, ofOnCall, ...later].sort(),
    )
  })
})

describe('the file of somebody who left', () => {
  it('takes the working time, the qualifications with the certificate and the data of the account, and keeps the name while a year is kept', async () => {
    const dennis = await kraft()

    await pass()
    await erase('person', [dennis.person]).expect(201)

    expect(
      await count(`select count(*) as n from working_times where person_id = $1`, [dennis.person]),
    ).toBe(0)
    // The state the person worked in, where it was not the business's (#1294).
    expect(
      await count(`select count(*) as n from person_work_states where person_id = $1`, [
        dennis.person,
      ]),
    ).toBe(0)
    expect(
      await count(`select count(*) as n from qualifications where person_id = $1`, [dennis.person]),
    ).toBe(0)
    expect(
      await count(`select count(*) as n from files where sha256 = $1`, [dennis.certificate]),
    ).toBe(0)
    // The one the qualification named before goes with it (opengewerk#802).
    expect(
      await count(`select count(*) as n from replaced_certificates where person_id = $1`, [
        dennis.person,
      ]),
    ).toBe(0)
    expect(
      await count(`select count(*) as n from files where sha256 = $1`, [dennis.earlierCertificate]),
    ).toBe(0)

    const { rows: files } = await admin.query<{
      name: string
      joined_on: string | null
      deleted: boolean
    }>(`select name, joined_on, deleted_at is not null as deleted from people where id = $1`, [
      dennis.person,
    ])

    expect(files).toEqual([{ name: `Dennis ${dennis.family}`, joined_on: null, deleted: true }])

    const { rows: accounts } = await admin.query<{ name: string; email: string }>(
      `select name, email from auth_users where id = 'kurt'`,
    )

    expect(accounts).toEqual([{ name: `Dennis ${dennis.family}`, email: removedAddress('kurt') }])
  })

  it('keeps a certificate, of now or of before, that a price list import or a written document still names by a value', async () => {
    const dennis = await kraft()
    const { rows: suppliers } = await admin.query<{ id: string }>(
      `insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id`,
      [north],
    )
    const { rows: customers } = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'business', 'Logo GmbH') returning id`,
      [north],
    )
    const { rows: documents } = await admin.query<{ id: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date)
       values ($1, $2, 'quote', '2026-10-01') returning id`,
      [north, customers[0]?.id],
    )

    // Neither holds its file by a key: the import in its list of files, the
    // document in what it wrote, as the logo of its letterhead then.
    await admin.query(
      `insert into article_imports (tenant_id, supplier_id, files, valid_from) values ($1, $2, $3, '2026-10-01')`,
      [
        north,
        suppliers[0]?.id,
        JSON.stringify([{ name: 'preise.001', sha256: dennis.certificate, bytes: 12 }]),
      ],
    )
    await admin.query(
      'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
      [
        north,
        documents[0]?.id,
        JSON.stringify({
          issuer: {
            logo: { fileId: newId(), sha256: dennis.earlierCertificate, mediaType: 'image/png' },
          },
        }),
      ],
    )

    await pass()
    await erase('person', [dennis.person]).expect(201)

    expect(
      await count(`select count(*) as n from qualifications where person_id = $1`, [dennis.person]),
    ).toBe(0)
    expect(
      await count(`select count(*) as n from files where sha256 = $1`, [dennis.certificate]),
    ).toBe(1)
    expect(
      await count(`select count(*) as n from files where sha256 = $1`, [dennis.earlierCertificate]),
    ).toBe(1)
  })

  it('takes out of the log what went before it: a month taken back and a night taken out again (#348)', async () => {
    const dennis = await kraft(false)
    // One key for each table, so that none is found under that of another.
    const keys = () => ({
      payroll_exports: newId<'person'>(),
      payroll_lines: newId<'person'>(),
      nights_away: newId<'person'>(),
    })
    const rows = { old: keys(), other: keys() }
    // As the application does it, with the log: written, and gone again.
    const passing = async (key: typeof rows.old, year: number) => {
      await admin.query(
        `insert into payroll_exports (id, tenant_id, month, settings) values ($1, $2, $3, '{}')`,
        [key.payroll_exports, north, `${String(year)}-03-01`],
      )
      await admin.query(
        `insert into payroll_lines (id, tenant_id, export_id, person_id, for_month, kind, on_day, minutes, count, salaried, personnel_number)
           values ($1, $2, $3, $4, $5, 'sickness', $6, 480, 1, false, 4711)`,
        [
          key.payroll_lines,
          north,
          key.payroll_exports,
          dennis.person,
          `${String(year)}-03-01`,
          `${String(year)}-03-09`,
        ],
      )
      await admin.query(
        'insert into nights_away (id, tenant_id, person_id, night_of) values ($1, $2, $3, $4)',
        [key.nights_away, north, dennis.person, `${String(year)}-03-10`],
      )

      // In one transaction, as the application takes a month back: a line goes only with it.
      const client = await admin.connect()

      try {
        await client.query('begin')

        for (const table of ['payroll_lines', 'payroll_exports', 'nights_away'] as const) {
          await client.query(`delete from ${table} where id = $1`, [key[table]])
        }

        await client.query('commit')
      } finally {
        client.release()
      }
    }
    // By table and by what was done, so that none covers for another.
    const said = async (key: typeof rows.old) => {
      const { rows: found } = await admin.query<{
        table_name: string
        operation: string
        n: number
      }>(
        `select table_name, operation, count(*)::int as n from audit_entries
          where table_name in ('payroll_lines', 'nights_away') and record_id = any($1)
            and (old_value is not null or new_value is not null)
          group by table_name, operation order by table_name, operation::text`,
        [Object.values(key)],
      )

      return found
    }

    await passing(rows.old, oldYear)
    // Of a year nothing is left of, so that it is never due itself.
    await passing(rows.other, oldYear - 1)

    const other = await said(rows.other)

    const both = ['nights_away', 'payroll_lines'].flatMap((table) => [
      [table, 'delete'],
      [table, 'insert'],
    ])
    const told = (found: typeof other) =>
      found.map(({ table_name, operation }) => [table_name, operation])

    expect(told(await said(rows.old))).toEqual(both)
    expect(told(other)).toEqual(both)

    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    expect(await said(rows.old)).toEqual([])
    expect(await said(rows.other)).toEqual(other)

    await pass()
    await erase('person', [dennis.person]).expect(201)
    expect(await said(rows.other)).toEqual([])
  })

  it('takes the lines and the payouts of a month that still stands with their year, and leaves the month (#348)', async () => {
    const dennis = await kraft(false)
    const key = newId<'person'>()
    const month = `${String(oldYear)}-03-01`

    await admin.query(
      `insert into payroll_exports (id, tenant_id, month, settings) values ($1, $2, $3, '{}')`,
      [key, north, month],
    )

    for (const [kind, on] of [
      ['work', null],
      ['sickness', `${String(oldYear)}-03-09`],
    ] as const) {
      await admin.query(
        `insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, on_day, minutes, count, salaried, personnel_number)
           values ($1, $2, $3, $4, $5, $6, 480, 1, false, 4711)`,
        [north, key, dennis.person, month, kind, on],
      )
    }

    // One of them taken back, which stays with nothing until its year goes.
    await admin.query(
      `insert into overtime_payouts (tenant_id, person_id, month, minutes)
         values ($1, $2, $3, 90), ($1, $2, $3::date + interval '1 month', 0)`,
      [north, dennis.person, month],
    )
    // Written back then: a year counts from the last thing that was written in it.
    await admin.query(`begin; set local session_replication_role = replica;
      update payroll_lines set updated_at = '${String(oldYear)}-04-02 09:00+02';
      update overtime_payouts set updated_at = '${String(oldYear)}-04-02 09:00+02'; commit;`)

    // Its own entries of the log: those of other tests stay there.
    const { rows } = await admin.query<{ id: string }>(
      'select id from payroll_lines union select id from overtime_payouts',
    )
    const left = async () => [
      await count('select count(*) as n from payroll_lines'),
      await count('select count(*) as n from overtime_payouts'),
      await count('select count(*) as n from payroll_exports'),
      await count(
        `select count(*) as n from audit_entries
          where table_name in ('payroll_lines', 'overtime_payouts') and record_id = any($1)
            and (old_value is not null or new_value is not null)`,
        [rows.map((row) => row.id)],
      ),
    ]

    expect(await left()).toEqual([2, 2, 1, expect.any(Number)])
    // Each row was written with its entries: with none, the last line would prove nothing.
    expect(
      await count(
        `select count(distinct record_id) as n from audit_entries
          where table_name in ('payroll_lines', 'overtime_payouts') and record_id = any($1)
            and operation = 'insert' and new_value is not null`,
        [rows.map((row) => row.id)],
      ),
    ).toBe(4)
    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)
    expect(await left()).toEqual([0, 0, 1, 0])
  })

  it('loses the name with the last year, and with it the answer about the place and the name of the account; nothing of the person is left', async () => {
    // Only the old year is kept: nothing came after, no sickness either.
    const dennis = await kraft(false)

    await pass()
    await erase('person', [dennis.person]).expect(201)
    await pass()
    await erase('staff_year', [staffYearKey(dennis.person, oldYear)]).expect(201)

    const { rows } = await admin.query<{ name: string; user_id: string }>(
      `select name, user_id from people where id = $1`,
      [dennis.person],
    )

    expect(rows).toEqual([{ name: 'Gelöschte Person', user_id: 'kurt' }])
    expect(await count(`select count(*) as n from location_consents where user_id = 'kurt'`)).toBe(
      0,
    )
    expect(
      (await admin.query<{ name: string }>(`select name from auth_users where id = 'kurt'`)).rows,
    ).toEqual([{ name: 'Gelöschter Zugang' }])
    expect(await tracesOf(dennis.family)).toEqual([])
  })

  it('goes by itself where the business switched it on, in the name of who did', async () => {
    const dennis = await kraft()

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasure_automations (tenant_id, kind, created_by) values ('${north}', 'sickness', 'lena');
       commit;`,
    )
    // What a deadline does waits for the morning of its day: the pass runs at noon.
    await runDeadlinesOf({ database }, north, inTheMorningOf(today))

    expect(
      await count(`select count(*) as n from absences where id = $1`, [dennis.dueSickness]),
    ).toBe(0)
    expect(
      await count(`select count(*) as n from absences where id = $1`, [dennis.freshSickness]),
    ).toBe(1)
    expect(
      (
        await admin.query<{ automatic: boolean; created_by: string }>(
          `select automatic, created_by from erasures where kind::text = 'sickness' order by created_at`,
        )
      ).rows,
    ).toEqual([
      { automatic: true, created_by: 'lena' },
      { automatic: true, created_by: 'lena' },
    ])
  })
})

function germanDay(day: IsoDate): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`
}
