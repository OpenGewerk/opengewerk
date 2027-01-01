import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addMonths, berlinClock, erasureKindWords, type TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { untilWaiting, whileWaiting } from '../database/test-locks.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { ApiModule } from './api.module.js'
import { holdQuery } from './test-hold.js'
import { testIdentities as identities } from './test-identity.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'

/**
 * The site of a deleted customer under the deletion concept (#848): kept
 * with its installations and protocols as proof until thirty years after the
 * youngest signed protocol there or its last job closed, whichever came later, and then
 * deleted with everything that hangs on it, unless a maintenance contract
 * there has not ended.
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

/** A statement of the application role, in the business of the north as a person. */
function asApplication(statement: string, userId = 'lena') {
  return database.forTenant({ tenantId: north, userId }, (tx) => tx.execute(sql.raw(statement)))
}

const uuid = () => newId<'customer'>() as string
/** A hash of its own for every file, so that two fixtures never share one. */
const hash = () => randomBytes(32).toString('hex')

/** A code of a label, as the labels print it: sixteen of the characters that read without doubt. */
function labelCode(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

  return Array.from(
    { length: 16 },
    () => alphabet[Math.floor(Math.random() * alphabet.length)],
  ).join('')
}

interface Fixture {
  /** The family name of this one, unlike every other test's. */
  readonly family: string
  readonly customer: string
  readonly site: string
  readonly cabinet: string
  readonly pv: string
  readonly appliance: string
  readonly defect: string
  readonly applianceTest: string
  readonly acceptance: string
  readonly siteFile: string
}

/**
 * A customer with a site that has something in every table the deletion of
 * a site reaches, the family name in each: Erika Hollberg, Hollweg 7. Its
 * youngest signed protocol is the test of an appliance on 20.04.1995, the
 * protocol of the meter cabinet is of 1994 and the acceptance of its job of
 * 1993, so the site is due once the customer is gone.
 */
async function hollberg(): Promise<Fixture> {
  const family = `Hollberg${newId<'customer'>().slice(-6)}`
  const customer = uuid()
  const site = uuid()
  const cabinet = uuid()
  const pv = uuid()
  const battery = uuid()
  const board = uuid()
  const circuit = uuid()
  const inverter = uuid()
  const string = uuid()
  const appliance = uuid()
  const job = uuid()
  const defect = uuid()
  const applianceTest = uuid()
  const acceptance = uuid()
  const siteFile = uuid()
  const cabinetFile = uuid()
  const defectFile = uuid()
  const applianceFile = uuid()
  const access = uuid()
  const tag = uuid()
  const [photo, plan, close, cord] = [hash(), hash(), hash(), hash()]

  await admin.query(
    `begin;
     set local app.user_id = 'bruno';
     insert into customers (id, tenant_id, kind, name, email, created_at)
       values ('${customer}', '${north}', 'private', 'Erika ${family}', 'erika@${family.toLowerCase()}.example', '1992-01-10');
     insert into sites (id, tenant_id, customer_id, designation, street, house_number, postal_code, city, notes)
       values ('${site}', '${north}', '${customer}', 'Hollweg${family} 7', 'Hollweg${family}', '7', '22222',
               'Holl${family}', 'Katze der ${family}s im Flur');
     insert into installations (id, tenant_id, site_id, kind, designation, notes)
       values ('${cabinet}', '${north}', '${site}', 'meter_cabinet', 'Zählerschrank ${family}', 'Bei ${family} im Keller');
     insert into installations (id, tenant_id, site_id, kind, designation, manufacturer, serial_number, commissioned_on)
       values ('${pv}', '${north}', '${site}', 'pv_system', 'PV ${family}', 'Sonne', 'PV-${family}', '1994-03-01');
     insert into installations (id, tenant_id, site_id, kind, designation, pv_system_id)
       values ('${battery}', '${north}', '${site}', 'battery', 'Speicher ${family}', '${pv}');
     insert into distribution_boards (id, tenant_id, installation_id, kind, designation, location)
       values ('${board}', '${north}', '${cabinet}', 'main_distribution', 'Verteiler ${family}', 'Keller ${family}');
     insert into board_sections (tenant_id, distribution_board_id, designation)
       values ('${north}', '${board}', 'Reihe ${family}');
     insert into circuits (id, tenant_id, distribution_board_id, designation, consumer, rated_current_milli, cable_cross_section_milli,
                           voltage_class, rcd_type, rcd_selective)
       values ('${circuit}', '${north}', '${board}', 'F1', 'Sauna ${family}', 16000, 2500, 'selv_pelv', 'a', true);
     insert into equipment (tenant_id, circuit_id, designation, serial_number)
       values ('${north}', '${circuit}', 'Steckdose ${family}', 'EQ-${family}');
     insert into inverters (id, tenant_id, installation_id, designation, serial_number, rated_power_w)
       values ('${inverter}', '${north}', '${pv}', 'WR ${family}', 'WR-${family}', 8000);
     insert into pv_strings (id, tenant_id, inverter_id, designation, tilt_deg)
       values ('${string}', '${north}', '${inverter}', 'String ${family}', 30);
     insert into pv_modules (tenant_id, pv_string_id, model, serial_number)
       values ('${north}', '${string}', 'Modul ${family}', 'MOD-${family}');
     insert into installation_labels (tenant_id, installation_id, code)
       values ('${north}', '${cabinet}', '${labelCode()}');
     insert into installation_labels (tenant_id, installation_id, code, blocked_at)
       values ('${north}', '${cabinet}', '${labelCode()}', '1996-01-01');
     insert into appliances (id, tenant_id, site_id, designation, protection_class, location, notes,
         cord_length_milli, cord_cross_section_milli, heating_power_watts)
       values ('${appliance}', '${north}', '${site}', 'Bohrmaschine ${family}', 'II', 'Werkraum ${family}', 'Von ${family} geliehen',
         3000, 1500, 800);
     insert into jobs (id, tenant_id, customer_id, site_id, installation_id, kind, status, designation, created_at)
       values ('${job}', '${north}', '${customer}', '${site}', '${cabinet}', 'project', 'completed', 'Umbau ${family}', '1993-01-10');
     insert into form_records (tenant_id, definition_key, definition_version, installation_id, performed_on, status, "values")
       values ('${north}', 'vde_0100_600', 1, '${cabinet}', '1994-03-10', 'signed', '{"tester": "Prüfer ${family}"}');
     insert into form_records (id, tenant_id, definition_key, definition_version, appliance_id, performed_on, status, "values")
       values ('${applianceTest}', '${north}', 'dguv_v3', 1, '${appliance}', '1995-04-20', 'signed', '{"note": "Gerät ${family}"}');
     insert into form_records (id, tenant_id, definition_key, definition_version, job_id, performed_on, status, "values")
       values ('${acceptance}', '${north}', 'acceptance', 1, '${job}', '1993-06-01', 'signed', '{"reservations": "Riss bei ${family}"}');
     insert into defects (id, tenant_id, installation_id, description, reported_at)
       values ('${defect}', '${north}', '${cabinet}', 'Wackelkontakt bei ${family}', '1995-01-05');
     insert into defect_steps (tenant_id, defect_id, step, taken_at) values ('${north}', '${defect}', 'resolved', '1995-01-06');
     insert into defect_steps (tenant_id, defect_id, step, taken_at, signer_name, signature_path)
       values ('${north}', '${defect}', 'accepted', '1995-01-07', 'Erika ${family}', 'M1,1L2,2');
     insert into files (tenant_id, sha256, size_bytes, media_type)
       values ('${north}', '${photo}', 10, 'image/jpeg'), ('${north}', '${plan}', 10, 'application/pdf'),
              ('${north}', '${close}', 10, 'image/jpeg'), ('${north}', '${cord}', 10, 'image/jpeg');
     insert into attachments (id, tenant_id, site_id, title) values ('${siteFile}', '${north}', '${site}', 'Haus ${family}');
     insert into attachments (id, tenant_id, installation_id, title)
       values ('${cabinetFile}', '${north}', '${cabinet}', 'Plan ${family}');
     insert into attachments (id, tenant_id, installation_id, defect_id, title)
       values ('${defectFile}', '${north}', '${cabinet}', '${defect}', 'Kontakt ${family}');
     insert into attachments (id, tenant_id, appliance_id, title)
       values ('${applianceFile}', '${north}', '${appliance}', 'Leitung ${family}');
     insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
       values ('${north}', '${siteFile}', '${photo}', '${family.toLowerCase()}-haus.jpg', 'image/jpeg', 10),
              ('${north}', '${cabinetFile}', '${plan}', '${family.toLowerCase()}-plan.pdf', 'application/pdf', 10),
              ('${north}', '${defectFile}', '${close}', '${family.toLowerCase()}-kontakt.jpg', 'image/jpeg', 10),
              ('${north}', '${applianceFile}', '${cord}', '${family.toLowerCase()}-leitung.jpg', 'image/jpeg', 10);
     insert into pv_handovers (tenant_id, installation_id, handed_over_on, content)
       values ('${north}', '${pv}', '1994-03-15', '{"owner": "Erika ${family}"}');
     insert into tags (id, tenant_id, name) values ('${tag}', '${north}', 'Wärmepumpe ${tag.slice(-6)}');
     insert into site_tags (tenant_id, site_id, tag_id) values ('${north}', '${site}', '${tag}');
     insert into site_accesses (id, tenant_id, site_id, designation, hint)
       values ('${access}', '${north}', '${site}', 'Schlüssel ${family}', 'beim Nachbarn');
     update sites set federal_state = 'DE-NW', building_kind = 'retail' where id = '${site}';
     insert into site_state_duties (tenant_id, site_id, installation_id, state, rule_key, rule_valid_from,
         building_kind, system_kind, interval_months, interval_from_ordinance, inspector, source, law,
         last_inspected_on, taken_over_on)
       values ('${north}', '${site}', '${cabinet}', 'DE-NW', 'technical_installations', '2009-12-28', 'retail',
         'electrical_installation', 72, true, 'certified_expert', '§ 1', 'PrüfVO NRW', '1994-03-10', '1994-03-10');
     insert into secrets (tenant_id, purpose, sealed, record_id) values ('${north}', 'site_access', 'versiegelt', '${access}');
     insert into site_access_reveals (tenant_id, site_access_id, user_id, revealed_at, device_id)
       values ('${north}', '${access}', 'tom', '1996-02-01', 'tablet-tom');
     insert into site_access_deliveries (tenant_id, site_access_id, user_id, value_set_at, device_id)
       values ('${north}', '${access}', 'tom', '1996-02-01', 'tablet-tom');
     insert into deadlines (tenant_id, kind, source_id, source_label, installation_id, site_id, anchor_on, due_on)
       values ('${north}', 'installation.inspection', '${cabinet}', 'Prüfung ${family}', '${cabinet}', '${site}',
               '1994-03-10', '1998-03-10');
     commit;`,
  )
  // Closed in 1993; the trigger that stamps the day a job closes knows only today.
  await admin.query(
    `begin; set local session_replication_role = replica;
     update jobs set closed_at = '1993-06-01' where id = '${job}'; commit;`,
  )

  return {
    family,
    customer,
    site,
    cabinet,
    pv,
    appliance,
    defect,
    applianceTest,
    acceptance,
    siteFile,
  }
}

/** A customer with a bare site, and a job there closed on a day when one is named. */
async function bare(closedOn: string | null): Promise<{ customer: string; site: string }> {
  const family = `Kahl${newId<'customer'>().slice(-6)}`
  const customer = uuid()
  const site = uuid()
  const job = uuid()

  await admin.query(
    `begin;
     set local app.user_id = 'bruno';
     insert into customers (id, tenant_id, kind, name, created_at)
       values ('${customer}', '${north}', 'business', '${family} GmbH', '1992-01-10');
     insert into sites (id, tenant_id, customer_id, designation) values ('${site}', '${north}', '${customer}', 'Halle ${family}');
     ${
       closedOn === null
         ? ''
         : `insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation, created_at)
              values ('${job}', '${north}', '${customer}', '${site}', 'project', 'completed', 'Halle', '1995-01-10');`
     }
     commit;`,
  )

  if (closedOn !== null) {
    await admin.query(
      `begin; set local session_replication_role = replica;
       update jobs set closed_at = '${closedOn}' where id = '${job}'; commit;`,
    )
  }

  return { customer, site }
}

/**
 * Every place the family name still stands, by table and column: after the
 * deletion of the site, none.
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

/** Deletes a customer as the office does, on its request. */
async function deleteCustomer(customer: string) {
  await http()
    .post('/privacy/requests')
    .set('x-test-identity', office)
    .send({ customerId: customer, receivedOn: today, channel: 'email' })
    .expect(201)
  await http()
    .post('/privacy/erasures')
    .set('x-test-identity', owner)
    .send({ kind: 'customer', ids: [customer] })
    .expect(201)
}

function eraseSites(sites: string[], who = owner) {
  return http()
    .post('/privacy/erasures')
    .set('x-test-identity', who)
    .send({ kind: 'site', ids: sites })
}

async function siteDeadlines() {
  const { rows } = await admin.query<{ source_id: string; source_label: string; due_on: string }>(
    `select source_id, source_label, due_on::text from deadlines
      where kind = 'privacy.site_erasure' and status = 'open' order by due_on, source_label`,
  )

  return rows
}

/**
 * A pass of the deadlines. What a deadline does waits for the morning of its
 * day, so a pass runs at noon of today, whenever the test runs
 * (opengewerk#1182).
 */
function pass(at = noon()) {
  return runDeadlinesOf({ database }, north, at)
}

function noon() {
  return inTheMorningOf(today)
}

/** A maintenance contract at a site that has not ended, as nothing but the row. */
async function runningContract(customer: string, site: string) {
  await admin.query(
    `begin; set local session_replication_role = replica;
     insert into maintenance_contracts (tenant_id, number, designation, customer_id, site_id, quote_id, starts_on,
         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind, payment_rhythm)
       values ('${north}', 'WV-${site.slice(-6)}', 'Wartung', '${customer}', '${site}', '${uuid()}', '2024-01-01',
               '2024-02-01', 12, 12, 'indefinite', 3, 'effort', 'visit');
     commit;`,
  )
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
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

beforeEach(async () => {
  // The change log and what blacked out its values stay, as they do in
  // operation: without the redactions of an earlier test its chain breaks.
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from erasures; delete from erasure_requests; delete from sync_conflicts;
     delete from erasure_automations; delete from deadlines; delete from tasks; delete from maintenance_contracts;
     delete from site_access_reveals; delete from site_access_deliveries; delete from secrets;
     delete from site_accesses; delete from site_tags; delete from tags; delete from pv_handovers;
     delete from site_state_duties;
     delete from attachment_versions; delete from attachments; delete from files;
     delete from defect_steps; delete from defects; delete from form_records; delete from installation_labels;
     delete from pv_modules; delete from pv_strings; delete from inverters; delete from equipment;
     delete from circuits; delete from board_sections; delete from distribution_boards; delete from appliances;
     delete from jobs; delete from contacts; delete from installations; delete from sites; delete from customers;
     commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('what is due (#848)', () => {
  it('is the site of a deleted customer, thirty years after its youngest signed protocol (#1019)', async () => {
    const { family, customer, site } = await hollberg()

    // Not while its customer is there, and not for a customer deleted some other way.
    await pass()
    expect(await siteDeadlines()).toEqual([])

    await deleteCustomer(customer)
    await pass()

    // Due thirty years after 20.04.1995, and never before its customer went, today.
    expect(await siteDeadlines()).toEqual([
      { source_id: site, source_label: 'Objekt, letztes Protokoll 20.04.1995', due_on: today },
    ])

    const overview = await http().get('/privacy').set('x-test-identity', owner).expect(200)

    expect((overview.body as { due: unknown[] }).due).toContainEqual(
      expect.objectContaining({
        kind: 'site',
        recordId: site,
        name: `Hollweg${family} 7`,
        detail: `Hollweg${family} 7, 22222 Holl${family} · Objekt, letztes Protokoll 20.04.1995`,
      }),
    )
  })

  it('is no site of a customer deleted otherwise than by the deletion concept', async () => {
    const { customer } = await hollberg()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update customers set deleted_at = now() where id = '${customer}'; commit;`,
    )
    await pass()

    expect(await siteDeadlines()).toEqual([])
  })

  it('counts every signed protocol at the site, an appliance of the register too, and no draft', async () => {
    const { customer, appliance, applianceTest } = await hollberg()
    const accepted = await hollberg()

    await deleteCustomer(customer)
    await deleteCustomer(accepted.customer)

    // A draft of today counts for nothing.
    await admin.query(
      `insert into form_records (tenant_id, definition_key, definition_version, appliance_id, performed_on, status)
       values ($1, 'dguv_v3', 1, $2, $3, 'draft')`,
      [north, appliance, today],
    )
    await pass()
    expect((await siteDeadlines()).map((row) => row.source_label)).toEqual([
      'Objekt, letztes Protokoll 20.04.1995',
      'Objekt, letztes Protokoll 20.04.1995',
    ])

    // A test of an appliance there and an acceptance of a job there, each
    // signed a year ago, keep their sites twenty-nine more years.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update form_records set performed_on = '${addMonths(today, -12)}'
        where id in ('${applianceTest}', '${accepted.acceptance}'); commit;`,
    )
    await pass()
    expect(await siteDeadlines()).toEqual([])
  })

  it('counts from a job closed after the youngest protocol, and names it so (#1019)', async () => {
    const { customer, site } = await hollberg()

    // A job closed after the test of the appliance on 20.04.1995.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update jobs set closed_at = '1996-01-15' where site_id = '${site}'; commit;`,
    )
    await deleteCustomer(customer)
    await pass()

    expect(await siteDeadlines()).toEqual([
      {
        source_id: site,
        source_label: 'Objekt, letzter Auftrag 15.01.1996 nach dem letzten Protokoll',
        due_on: today,
      },
    ])
  })

  it('keeps a site thirty years after a later job, though its protocol is older than that (#1019)', async () => {
    const { customer, site } = await hollberg()

    // Thirty years after the test of 20.04.1995 are over; after a job closed
    // twenty-five years ago they are not, so the site is not due.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update jobs set closed_at = '${addMonths(today, -300)}' where site_id = '${site}'; commit;`,
    )
    await deleteCustomer(customer)
    await pass()

    expect(await siteDeadlines()).toEqual([])
  })

  it('counts from the last job closed without a protocol, and goes with its customer without either', async () => {
    const worked = await bare('1995-09-30')
    const empty = await bare(null)

    await deleteCustomer(worked.customer)
    await deleteCustomer(empty.customer)
    await pass()

    expect(await siteDeadlines()).toEqual([
      { source_id: empty.site, source_label: 'Objekt ohne Protokoll und Auftrag', due_on: today },
      {
        source_id: worked.site,
        source_label: 'Objekt ohne Protokoll, letzter Auftrag 30.09.1995',
        due_on: today,
      },
    ])
  })

  it('is held by a maintenance contract at the site that has not ended', async () => {
    const { customer, site } = await hollberg()

    await deleteCustomer(customer)
    await runningContract(customer, site)
    await pass()

    expect(await siteDeadlines()).toEqual([])
  })
})

describe('deleting a site (#848)', () => {
  it('leaves a file that names another site as well, and still goes through (#817)', async () => {
    const { customer, site } = await hollberg()
    const other = await bare(null)
    const appliance = uuid()
    const elsewhere = uuid()
    const [file, mixed] = [uuid(), uuid()]
    const sha = 'f'.repeat(64)

    // Hung on an appliance of this site, and on the other site; and on an
    // appliance of this site and an installation of the other, without a site.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into appliances (id, tenant_id, site_id, designation, protection_class)
         values ('${appliance}', '${north}', '${site}', 'Kreissäge', 'I');
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${elsewhere}', '${north}', '${other.site}', 'meter_cabinet', 'Zählerschrank');
       insert into files (tenant_id, sha256, size_bytes, media_type) values ('${north}', '${sha}', 10, 'image/jpeg');
       insert into attachments (id, tenant_id, site_id, appliance_id, title)
         values ('${file}', '${north}', '${other.site}', '${appliance}', 'Sägeblatt');
       insert into attachments (id, tenant_id, installation_id, appliance_id, title)
         values ('${mixed}', '${north}', '${elsewhere}', '${appliance}', 'Gemischt');
       insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
         values ('${north}', '${file}', '${sha}', 'saege.jpg', 'image/jpeg', 10),
                ('${north}', '${mixed}', '${sha}', 'gemischt.jpg', 'image/jpeg', 10);
       commit;`,
    )
    await deleteCustomer(customer)
    await pass()
    await eraseSites([site]).expect(201)

    expect(
      (
        await admin.query('select title from attachments where id = any($1) order by title', [
          [file, mixed],
        ])
      ).rows,
    ).toEqual([{ title: 'Gemischt' }, { title: 'Sägeblatt' }])
  })

  it('leaves the file of an appliance at another site where it is (#817)', async () => {
    const { customer, site } = await hollberg()
    const other = await bare(null)
    const appliance = uuid()
    const file = uuid()
    const sha = 'e'.repeat(64)

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into appliances (id, tenant_id, site_id, designation, protection_class)
         values ('${appliance}', '${north}', '${other.site}', 'Bohrhammer', 'II');
       insert into files (tenant_id, sha256, size_bytes, media_type) values ('${north}', '${sha}', 10, 'image/jpeg');
       insert into attachments (id, tenant_id, appliance_id, title) values ('${file}', '${north}', '${appliance}', 'Stecker');
       insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
         values ('${north}', '${file}', '${sha}', 'stecker.jpg', 'image/jpeg', 10);
       commit;`,
    )
    await deleteCustomer(customer)
    await pass()
    await eraseSites([site]).expect(201)

    expect(
      (
        await admin.query(
          `select a.title, f.sha256 from attachments a
             join attachment_versions v on v.attachment_id = a.id
             join files f on f.tenant_id = v.tenant_id and f.sha256 = v.sha256
            where a.id = $1`,
          [file],
        )
      ).rows,
    ).toEqual([{ title: 'Stecker', sha256: sha }])
  })

  // A conflict goes where the deletion would have taken the record, had the
  // server taken it: what stands after the site keeps its own (GHSA-9fqg-2836-72wm).
  it('leaves the conflicts of what stands after it, though they name what goes, before and after it', async () => {
    const { customer, site } = await hollberg()
    const other = await bare(null)
    const keyOf = async (text: string) =>
      (await admin.query<{ id: string }>(text, [site])).rows[0]?.id ?? ''
    const job = await keyOf('select id from jobs where site_id = $1')
    const cabinet = await keyOf('select id from installations where site_id = $1')
    const appliance = await keyOf('select id from appliances where site_id = $1')
    const access = await keyOf('select id from site_accesses where site_id = $1')
    const defect = await keyOf(
      'select d.id from defects d join installations i on i.id = d.installation_id where i.site_id = $1',
    )
    const [theirJob, theirDocument, theirPhoto, elsewhere, jobHere, jobThere] = [
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
      uuid(),
    ]

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${elsewhere}', '${north}', '${other.site}', 'meter_cabinet', 'Zählerschrank');
       insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation)
         values ('${theirJob}', '${north}', '${other.customer}', '${other.site}', 'project', 'active', 'Halle'),
                ('${jobThere}', '${north}', '${other.customer}', '${other.site}', 'project', 'active', 'Tor');
       insert into documents (id, tenant_id, customer_id, kind, status, document_date)
         values ('${theirDocument}', '${north}', '${other.customer}', 'quote', 'draft', '${today}');
       insert into attachments (id, tenant_id, site_id, title)
         values ('${theirPhoto}', '${north}', '${other.site}', 'Dach');
       set local session_replication_role = replica;
       insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation, created_at)
         values ('${jobHere}', '${north}', '${other.customer}', '${site}', 'project', 'completed', 'Halle', '1993-01-10');
       commit;`,
    )

    const conflict = async (entity: string, wanted: object, recordId = uuid()) => {
      const { rows } = await admin.query<{ id: string }>(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ($1, gen_random_uuid(), $2, $3, 'changed_elsewhere', '{title}', $4, '{"title":"Vorher"}',
                   '{"title":"Am Server"}', 'telefon-tom', 'tom', now())
         returning id`,
        [north, entity, recordId, JSON.stringify({ ...wanted, title: 'Haustür' })],
      )

      return [rows[0]?.id ?? '', entity] as const
    }
    const conflicts = async (photo = uuid()) => ({
      gone: [
        await conflict('attachments', { applianceId: appliance }),
        // The key as another device may write it.
        await conflict('attachments', { installationId: cabinet.toUpperCase() }),
        await conflict('attachments', { jobId: job, defectId: defect }),
        await conflict('tasks', { jobId: jobHere }),
        // A second change names nothing by itself, and goes with the first.
        await conflict('attachments', { siteId: site }, photo),
        await conflict('attachments', {}, photo),
        // The way in itself went with the customer already.
        await conflict('site_access_reveals', { siteAccessId: access }),
        // Nothing of them comes up with their customer later.
        await conflict('jobs', { customerId: other.customer, siteId: site }),
      ],
      stay: [
        // What there is, and goes with its customer or its own site.
        await conflict('jobs', { siteId: site }, theirJob),
        await conflict('jobs', { installationId: cabinet }, theirJob),
        await conflict('documents', { siteId: site }, theirDocument),
        await conflict('attachments', { applianceId: appliance }, theirPhoto),
        // A photo belongs to one site, as its file does (#817).
        await conflict('attachments', { siteId: other.site, applianceId: appliance }),
        await conflict('attachments', { installationId: elsewhere, applianceId: appliance }),
        await conflict('attachments', { jobId: jobThere, defectId: defect }),
        await conflict('installations', { siteId: other.site, pvSystemId: cabinet }),
        await conflict('attachments', {}),
      ],
    })
    const before = await conflicts()

    await deleteCustomer(customer)
    await pass()
    await eraseSites([site]).expect(201)

    for (const { gone, stay } of [before, await conflicts()]) {
      for (const [list, whole] of [
        [gone, false],
        [stay, true],
      ] as const) {
        for (const [index, [id, entity]] of list.entries()) {
          const { rows } = await admin.query(
            `select fields, wanted ->> 'title' as wanted, seen, found from sync_conflicts where id = $1`,
            [id],
          )

          expect(rows, `${entity} ${String(index)}`).toEqual([
            whole
              ? {
                  fields: ['title'],
                  wanted: 'Haustür',
                  seen: { title: 'Vorher' },
                  found: { title: 'Am Server' },
                }
              : { fields: [], wanted: null, seen: {}, found: {} },
          ])
        }
      }
    }
  })

  // The server refused the photo, so there is no row the deletion could touch;
  // what the device wanted to write names the site (GHSA-9fqg-2836-72wm).
  it('empties the conflicts about records that never came to be at it, before and after it', async () => {
    const { customer, site } = await hollberg()
    const { rows: jobs } = await admin.query<{ id: string }>(
      'select id from jobs where site_id = $1',
      [site],
    )
    const job = jobs[0]?.id
    const other = await bare(null)
    // Of somebody else, from when the site was theirs.
    const otherJob = uuid()
    const elsewhere = uuid()

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${elsewhere}', '${north}', '${other.site}', 'meter_cabinet', 'Zählerschrank');
       set local session_replication_role = replica;
       insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation, created_at)
         values ('${otherJob}', '${north}', '${other.customer}', '${site}', 'project', 'completed', 'Halle', '1993-01-10');
       commit;`,
    )
    const refused = async (entity: string, wanted: object) => {
      const recordId = uuid()

      await asApplication(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ('${north}', gen_random_uuid(), '${entity}', '${recordId}', 'record_missing', '{title}',
                   '${JSON.stringify({ ...wanted, title: 'Haustür' })}', '{}', '{}', 'telefon-tom', 'tom', now())`,
        'tom',
      )

      return recordId
    }
    const emptied = async (ids: readonly string[]) =>
      (
        await admin.query<{ record_id: string }>(
          "select record_id from sync_conflicts where record_id = any($1) and wanted = '{}'",
          [ids],
        )
      ).rows
        .map((row) => row.record_id)
        .toSorted()
    const refusedOnes = async () => ({
      gone: [
        await refused('attachments', { siteId: site }),
        // By the job alone, as their records go with the site of the job.
        await refused('defects', { jobId: job }),
        await refused('form_records', { jobId: job }),
        await refused('form_records', { jobId: otherJob }),
      ],
      stay: [
        await refused('attachments', { siteId: other.site }),
        // The time of the staff, and what stays with the job.
        await refused('time_entries', { jobId: otherJob }),
        await refused('job_notes', { jobId: otherJob }),
        // Also where it names nothing but a job there that never came to be.
        await refused('time_entries', { jobId: await refused('jobs', { siteId: site }) }),
        await refused('defects', {
          jobId: await refused('jobs', { siteId: site }),
          installationId: elsewhere,
        }),
      ],
    })
    // Each with its values, one row for each.
    const kept = async (ids: readonly string[]) =>
      (
        await admin.query<{ record_id: string }>(
          "select record_id from sync_conflicts where record_id = any($1) and wanted ->> 'title' = 'Haustür'",
          [ids],
        )
      ).rows
        .map((row) => row.record_id)
        .toSorted()
    const before = await refusedOnes()

    await deleteCustomer(customer)
    expect(await emptied([...before.gone, ...before.stay])).toEqual([])

    await pass()
    await eraseSites([site]).expect(201)

    const after = await refusedOnes()

    expect(await emptied([...before.gone, ...before.stay, ...after.gone, ...after.stay])).toEqual(
      [...before.gone, ...after.gone].toSorted(),
    )
    expect(await kept([...before.gone, ...before.stay, ...after.gone, ...after.stay])).toEqual(
      [...before.stay, ...after.stay].toSorted(),
    )
  })

  // A transmission that changes a task at the site locks it before its first
  // write (#1208); the deletion locks the tasks it empties before its own.
  it('locks the tasks it empties before it writes, beside a transmission that holds one (#1208)', async () => {
    const { family, customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into tasks (tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}');
       commit;`,
    )

    const [task] = (
      await admin.query<{ id: string }>('select id from tasks where title = $1', [
        `Zähler bei ${family}`,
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

      erasing = Promise.resolve(eraseSites([site])).then((answer) => ({ status: answer.status }))

      await whileWaiting(admin, erasing, device)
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

  it('empties it and everything that hangs on it, and leaves its name and address nowhere', async () => {
    const { family, customer, site, cabinet, pv } = await hollberg()

    await deleteCustomer(customer)
    await pass()

    // The site outlives its customer: a task there and the inspection of its
    // cabinet still write mails that name it (GHSA-vjv2-xvpr-pp34).
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into tasks (tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
         select '${north}', 'task_due', 'task_due:' || id || ':${today}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Zähler bei ${family}', 'Objekt: Haus ${family}', id
           from tasks where title = 'Zähler bei ${family}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                status, last_error, task_id)
         select '${north}', 'task_due', 'task_due:' || id || ':failed', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Zähler bei ${family}', 'Objekt: Haus ${family}', 'failed',
                '550 5.1.1 <bruno@nord.example>: Recipient address rejected', id
           from tasks where title = 'Zähler bei ${family}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, deadline_id)
         select '${north}', 'deadline_due', 'deadline_due:' || id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Prüfung ${family}', 'Objekt: Haus ${family}', id
           from deadlines where site_id = '${site}' and kind = 'installation.inspection';
       commit;`,
    )

    const answer = await eraseSites([site]).expect(201)

    expect(answer.body).toEqual([
      expect.objectContaining({
        kind: 'site',
        label: 'Objekt, letztes Protokoll 20.04.1995',
        dueOn: today,
        erasedBy: 'lena',
        automatic: false,
      }),
    ])
    expect((answer.body as { redactions: number }[])[0]?.redactions).toBeGreaterThan(30)
    expect(await tracesOf(family)).toEqual([])
    // The mails stay, empty, and go nowhere; what a failed one said goes too,
    // the mail server named an address in it (opengewerk#1214).
    expect(
      (
        await admin.query(
          `select kind, status, last_error from mail_outbox
            where task_id in (select id from tasks where site_id = $1)
               or deadline_id in (select id from deadlines where site_id = $1) order by kind`,
          [site],
        )
      ).rows,
    ).toEqual([
      { kind: 'task_due', status: 'failed', last_error: 'Objekt gelöscht' },
      { kind: 'task_due', status: 'failed', last_error: 'Objekt gelöscht' },
      { kind: 'deadline_due', status: 'failed', last_error: 'Objekt gelöscht' },
    ])

    // What travels is a row emptied and marked as deleted, from the site down.
    for (const table of [
      'sites',
      'installations',
      'distribution_boards',
      'board_sections',
      'circuits',
      'equipment',
      'inverters',
      'pv_strings',
      'pv_modules',
      'installation_labels',
      'appliances',
      'form_records',
      'defects',
      'defect_steps',
      'attachments',
      'site_tags',
      'site_accesses',
      // The inspections of the state taken over there (#1293).
      'site_state_duties',
    ]) {
      const { rows } = await admin.query<{ open: number; all: number }>(
        `select count(*) filter (where deleted_at is null)::int as open, count(*)::int as all from ${table}`,
      )

      expect([table, rows[0]?.open, (rows[0]?.all ?? 0) > 0]).toEqual([table, 0, true])
    }

    expect(
      (
        await admin.query(`select designation, street, city, notes from sites where id = $1`, [
          site,
        ])
      ).rows,
    ).toEqual([{ designation: 'Gelöschtes Objekt', street: null, city: null, notes: null }])
    expect(
      (
        await admin.query(
          `select s.federal_state, s.building_kind, d.last_inspected_on
             from sites s join site_state_duties d on d.site_id = s.id where s.id = $1`,
          [site],
        )
      ).rows,
    ).toEqual([{ federal_state: null, building_kind: null, last_inspected_on: null }])
    expect(
      (
        await admin.query(
          `select designation, manufacturer, serial_number, commissioned_on, pv_system_id
             from installations where id = any($1) order by id`,
          [[cabinet, pv]],
        )
      ).rows,
    ).toEqual(
      [cabinet, pv].sort().map(() => ({
        designation: 'Gelöscht',
        manufacturer: null,
        serial_number: null,
        commissioned_on: null,
        pv_system_id: null,
      })),
    )
    // The values of the trade go as well (decided on 04.11.2026).
    expect(
      (
        await admin.query(
          `select consumer, rated_current_milli, cable_cross_section_milli, rcd_type, rcd_selective,
                  voltage_class from circuits`,
        )
      ).rows,
    ).toEqual([
      {
        consumer: null,
        rated_current_milli: null,
        cable_cross_section_milli: null,
        // A selective RCD has a type, and the type goes: so does the
        // selective, and the voltage goes back to what a circuit is (#1021).
        rcd_type: null,
        rcd_selective: false,
        voltage_class: 'up_to_500',
      },
    ])
    // And those of an appliance, its lead and heating power (opengewerk#816) included.
    expect(
      (
        await admin.query(
          'select cord_length_milli, cord_cross_section_milli, heating_power_watts from appliances',
        )
      ).rows,
    ).toEqual([
      { cord_length_milli: null, cord_cross_section_milli: null, heating_power_watts: null },
    ])
    // The facts the test of the appliance was signed with as well (opengewerk#954).
    expect((await admin.query(`select "values", appliance_facts from form_records`)).rows).toEqual([
      { values: '{}', appliance_facts: null },
      { values: '{}', appliance_facts: null },
      { values: '{}', appliance_facts: null },
    ])
    // A blocked label stays blocked.
    expect(
      (
        await admin.query(
          'select count(*)::int as n from installation_labels where blocked_at is not null',
        )
      ).rows,
    ).toEqual([{ n: 1 }])

    // What stays on the server goes, the files with it.
    for (const table of [
      'pv_handovers',
      'site_access_reveals',
      'site_access_deliveries',
      'attachment_versions',
      'files',
      'secrets',
    ]) {
      expect([table, (await admin.query(`select 1 from ${table}`)).rowCount]).toEqual([table, 0])
    }

    expect(
      (
        await admin.query(
          `select source_label from deadlines where kind = 'installation.inspection'`,
        )
      ).rows,
    ).toEqual([{ source_label: 'Gelöscht' }])

    const chain = await admin.query<{ problem: string | null }>(
      'select problem from verify_audit_chain($1)',
      [north],
    )

    expect(chain.rows.filter((row) => row.problem !== null)).toEqual([])
  })

  // A deletion done before 0170 by somebody who no longer leads (#1171), as
  // in the test of the customer: its mails are put back as they were, with
  // two the run of mails wrote while it ran. A reminder written from what it
  // left, that day or a later one, is none of its own.
  it('is finished in the name of whoever leads now, its mails of then and no later reminder (#1171)', async () => {
    const { family, customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into tasks (tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, task_id)
         select '${north}', 'task_due', 'task_due:' || id || ':${today}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Zähler bei ${family}', 'Objekt: Haus ${family}', id
           from tasks where title = 'Zähler bei ${family}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body, deadline_id)
         select '${north}', 'deadline_due', 'deadline_due:' || id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Prüfung ${family}', 'Objekt: Haus ${family}', id
           from deadlines where site_id = '${site}' and kind = 'installation.inspection';
       commit;`,
    )
    await eraseSites([site]).expect(201)

    const ofSite = `task_id in (select id from tasks where site_id = '${site}')
                    or deadline_id in (select id from deadlines where site_id = '${site}')`
    const mails = `select id from mail_outbox where ${ofSite}`

    await admin.query(
      `begin; set local session_replication_role = replica;
       update mail_outbox set recipient_address = 'bruno@nord.example', subject = 'Fällig: ${family}',
              body = 'Objekt: Haus ${family}', status = 'pending', last_error = null
        where id in (${mails});
       delete from audit_redactions where entry_id in
         (select id from audit_entries where table_name = 'mail_outbox' and record_id in (${mails}));
       update erasures set created_by = 'bruno' where kind = 'site' and record_id = '${site}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                deadline_id, created_at)
         select '${north}', 'deadline_due', 'deadline_due:later:' || id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Gelöscht', 'Objekt: Gelöscht', id, now() + interval '1 day'
           from deadlines where site_id = '${site}' and kind = 'installation.inspection';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         select '${north}', 'task_due', 'task_due:race:' || t.task_id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Zähler bei ${family}', 'Objekt: Haus ${family}', t.task_id, e.created_at + interval '1 minute'
           from mail_outbox t, erasures e
          where t.kind = 'task_due' and t.task_id in (select id from tasks where site_id = '${site}')
            and e.kind = 'site' and e.record_id = '${site}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                deadline_id, created_at)
         select '${north}', 'deadline_due', 'deadline_due:race:' || d.id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Prüfung ${family}', 'Objekt: Haus ${family}', d.id, e.created_at + interval '1 minute'
           from deadlines d, erasures e
          where d.site_id = '${site}' and d.kind = 'installation.inspection' and e.kind = 'site' and e.record_id = '${site}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                deadline_id, created_at)
         select '${north}', 'deadline_due', 'deadline_due:again:' || d.id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Frist am ${today}: Prüfung, Gelöscht', 'Prüfung: Gelöscht', d.id, e.created_at + interval '2 minutes'
           from deadlines d, erasures e
          where d.site_id = '${site}' and d.kind = 'installation.inspection' and e.kind = 'site' and e.record_id = '${site}';
       insert into tasks (tenant_id, title, due_on, assignee_user_id, site_id, deleted_at, created_at)
         select '${north}', 'Früher bei ${family}', '${today}', 'bruno', '${site}', created_at,
                created_at - interval '1 day'
           from erasures where kind = 'customer' and record_id = '${customer}';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         select '${north}', 'task_due', 'task_due:earlier:' || id, 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                'Fällig: Früher bei ${family}', 'Kunde: Ingrid ${family}', id, created_at
           from tasks where title = 'Früher bei ${family}';
       commit;`,
    )

    const listed = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { unfinished: { kind: string; mails: number }[] }

    // The mail of a task at the site deleted with the customer is the
    // customer's alone, counted once and finished as his.
    expect(listed.unfinished).toEqual([
      expect.objectContaining({ kind: 'customer', mails: 1 }),
      expect.objectContaining({ kind: 'site', mails: 4 }),
    ])

    const done = await http()
      .post('/privacy/unfinished-erasures/confirmed')
      .set('x-test-identity', owner)
      .send({ mails: true, records: true })
      .expect(201)

    expect(done.body).toEqual({ emptied: 5, records: 0 })
    expect(
      (
        await admin.query(
          `select kind, subject, status, last_error from mail_outbox where ${ofSite}
            order by created_at, kind`,
        )
      ).rows,
    ).toEqual([
      { kind: 'task_due', subject: '', status: 'failed', last_error: 'Kunde gelöscht' },
      { kind: 'task_due', subject: '', status: 'failed', last_error: 'Objekt gelöscht' },
      { kind: 'deadline_due', subject: '', status: 'failed', last_error: 'Objekt gelöscht' },
      { kind: 'task_due', subject: '', status: 'failed', last_error: 'Objekt gelöscht' },
      { kind: 'deadline_due', subject: '', status: 'failed', last_error: 'Objekt gelöscht' },
      {
        kind: 'deadline_due',
        subject: `Frist am ${today}: Prüfung, Gelöscht`,
        status: 'pending',
        last_error: null,
      },
      { kind: 'deadline_due', subject: 'Fällig: Gelöscht', status: 'pending', last_error: null },
    ])
    expect(
      (
        await admin.query<{ redacted_by: string }>(
          `select distinct redacted_by from audit_redactions where entry_id in
             (select id from audit_entries where table_name = 'mail_outbox' and record_id in (${mails}))`,
        )
      ).rows,
    ).toEqual([{ redacted_by: 'lena' }])
  })

  // A task at the site moved to another site before it was deleted: a mail
  // written about it while it was here names the site, one written since
  // names the other (opengewerk#1215).
  it('empties the mails about a task from before it moved to another site, and no later one (#1215)', async () => {
    const { family, customer, site } = await hollberg()
    const elsewhere = newId<'site'>()
    const task = newId<'task'>()

    // The site outlives its customer: what is written about it afterwards is
    // the site's alone.
    await deleteCustomer(customer)
    await pass()

    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${newId<'customer'>()}', '${north}', 'private', 'Paul Lindner');
       insert into sites (id, tenant_id, customer_id, designation)
         select '${elsewhere}', '${north}', id, 'Lindenweg 1' from customers where name = 'Paul Lindner' limit 1;
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id)
         values ('${task}', '${north}', 'Zähler bei ${family}', '${today}', 'bruno', '${site}');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         values ('${north}', 'task_due', 'task_due:${task}:before', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                 'Fällig: Zähler bei ${family}', 'Objekt: Haus ${family}', '${task}', now());
       commit;`,
    )
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       update tasks set site_id = '${elsewhere}' where id = '${task}';
       commit;`,
    )
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                task_id, created_at)
         values ('${north}', 'task_due', 'task_due:${task}:after', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
                 'Fällig: Zähler am Lindenweg', 'Objekt: Lindenweg 1', '${task}', now());
       commit;`,
    )

    await eraseSites([site]).expect(201)

    expect(
      (
        await admin.query(
          `select cause, subject, last_error from mail_outbox where cause like 'task_due:${task}:%' order by cause`,
        )
      ).rows,
    ).toEqual([
      { cause: `task_due:${task}:after`, subject: 'Fällig: Zähler am Lindenweg', last_error: null },
      { cause: `task_due:${task}:before`, subject: '', last_error: 'Objekt gelöscht' },
    ])

    // Their values in the log are gone, blacked out with the reason of the
    // deletion, those of the mail from after it are still there, and its line
    // counts every value it blacked out.
    const reason = erasureKindWords.site.reason
    const log = await admin.query<{ cause: string; open: number; redacted: number }>(
      `select o.cause,
              count(*) filter (where a.old_value is not null or a.new_value is not null)::int as open,
              count(old_side.entry_id) filter (where old_side.reason = $1)::int
                + count(new_side.entry_id) filter (where new_side.reason = $1)::int as redacted
         from mail_outbox o
         join audit_entries a on a.table_name = 'mail_outbox' and a.record_id = o.id
         left join audit_redactions old_side on old_side.entry_id = a.id and old_side.side = 'old'
         left join audit_redactions new_side on new_side.entry_id = a.id and new_side.side = 'new'
        where o.cause like 'task_due:${task}:%'
        group by o.id, o.cause order by o.cause`,
      [reason],
    )

    // Every mail of the test has its entries: none can slip through by having none.
    expect(log.rows.map((row) => row.cause)).toEqual([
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
         from erasures e where e.kind = 'site' and e.record_id = $2`,
      [reason, site],
    )

    expect(counted.rows).toHaveLength(1)
    expect(counted.rows[0]?.redactions).toBe(counted.rows[0]?.total)
  })

  // A job of another customer at the site: its mail names the site and goes
  // with it, though that customer stays (opengewerk#1215).
  it('empties the mails about a job at the site of another customer (#1215)', async () => {
    const { customer, site } = await hollberg()
    const other = newId<'customer'>()
    const job = newId<'job'>()

    await deleteCustomer(customer)
    await pass()
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into customers (id, tenant_id, kind, name) values ('${other}', '${north}', 'private', 'Paul Lindner');
       insert into jobs (id, tenant_id, customer_id, site_id, kind, designation)
         values ('${job}', '${north}', '${other}', '${site}', 'service', 'Wallbox');
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                job_id)
         values ('${north}', 'job_instructions', 'job_instructions:${job}', 'Elektro Nord', 'paul@lindner.example',
                 'Paul Lindner', 'Ihr Auftrag', 'Objekt: Haus', '${job}');
       commit;`,
    )

    await eraseSites([site]).expect(201)

    expect(
      (await admin.query('select subject, last_error from mail_outbox where job_id = $1', [job]))
        .rows,
    ).toEqual([{ subject: '', last_error: 'Objekt gelöscht' }])

    // One written after the deletion, in the log and in time, is not left
    // over from it: what is left to empty stays empty, and the mail stays.
    await admin.query(
      `begin;
       set local app.user_id = 'bruno';
       insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                job_id)
         values ('${north}', 'job_instructions', 'job_instructions:${job}:after', 'Elektro Nord',
                 'paul@lindner.example', 'Paul Lindner', 'Ihr Auftrag, später', 'Objekt: Haus', '${job}');
       commit;`,
    )

    const listed = (await http().get('/privacy').set('x-test-identity', owner).expect(200))
      .body as { unfinished: unknown[] }

    expect(listed.unfinished).toEqual([])
    expect(
      (
        await admin.query('select subject from mail_outbox where job_id = $1 and cause like $2', [
          job,
          '%:after',
        ])
      ).rows,
    ).toEqual([{ subject: 'Ihr Auftrag, später' }])
  })

  // An installation went to another site, with a deadline of its own and
  // one of a defect of it: their mails from before name this site, their
  // mails since the other (opengewerk#1215).
  it('empties the mails about an installation from before it moved to another site (#1215)', async () => {
    const { customer, site } = await hollberg()
    const elsewhere = newId<'site'>()
    const meter = newId<'installation'>()
    const defect = newId<'defect'>()
    const contract = newId<'maintenance-contract'>()
    const holder = newId<'customer'>()
    const step = (statements: string) =>
      admin.query(`begin; set local app.user_id = 'bruno'; ${statements}; commit;`)
    const mail = (cause: string) =>
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                                deadline_id)
       select '${north}', 'deadline_due', 'deadline_due:' || id || ':${cause}', 'Elektro Nord', 'bruno@nord.example',
              'Bruno', 'Fällig: ${cause}', 'Objekt: ${cause}', id
         from deadlines where installation_id = '${meter}' or source_id in ('${defect}', '${contract}')`

    // A contract with no site of its own that lists the installation, of
    // another customer and made without its quote.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into customers (id, tenant_id, kind, name) values ('${holder}', '${north}', 'private', 'Vertrag Garage');
       insert into maintenance_contracts (id, tenant_id, number, designation, customer_id, quote_id, starts_on,
                                          first_visit_on, interval_months, term_months, renewal, notice_months,
                                          price_kind, installation_ids)
         values ('${contract}', '${north}', 'WV-${contract.slice(-6)}', 'Wartung Garage', '${holder}', gen_random_uuid(),
                 '${today}', '${today}', 12, 12, 'none', 1, 'effort', array['${meter}']::uuid[]);
       commit;`,
    )
    await step(
      `insert into customers (id, tenant_id, kind, name) values ('${newId<'customer'>()}', '${north}', 'private', 'Paul Lindner');
       insert into sites (id, tenant_id, customer_id, designation)
         select '${elsewhere}', '${north}', id, 'Lindenweg 1' from customers where name = 'Paul Lindner' limit 1;
       insert into installations (id, tenant_id, site_id, kind, designation)
         values ('${meter}', '${north}', '${site}', 'meter_cabinet', 'Zählerschrank Garage');
       insert into defects (id, tenant_id, installation_id, description, reported_at)
         values ('${defect}', '${north}', '${meter}', 'Abdeckung fehlt', now());
       insert into deadlines (tenant_id, kind, source_id, source_label, installation_id, anchor_on, due_on)
         values ('${north}', 'installation.inspection', '${meter}', 'Zählerschrank Garage', '${meter}', '${today}', '${today}'),
                ('${north}', 'defect.repair', '${defect}', 'Abdeckung fehlt', null, '${today}', '${today}'),
                ('${north}', 'maintenance.visit', '${contract}', 'Wartung Garage', null, '${today}', '${today}');
       ${mail('vorher')}`,
    )
    await step(`update installations set site_id = '${elsewhere}' where id = '${meter}'`)
    await step(mail('nachher'))

    await deleteCustomer(customer)
    await pass()
    await eraseSites([site]).expect(201)

    expect(
      (
        await admin.query(
          `select split_part(o.cause, ':', 3) as cause, d.kind, o.subject from mail_outbox o
             join deadlines d on d.id = o.deadline_id
            where d.installation_id = $1 or d.source_id in ($2, $3) order by 1, 2`,
          [meter, defect, contract],
        )
      ).rows,
    ).toEqual([
      { cause: 'nachher', kind: 'defect.repair', subject: 'Fällig: nachher' },
      { cause: 'nachher', kind: 'installation.inspection', subject: 'Fällig: nachher' },
      { cause: 'nachher', kind: 'maintenance.visit', subject: 'Fällig: nachher' },
      { cause: 'vorher', kind: 'defect.repair', subject: '' },
      { cause: 'vorher', kind: 'installation.inspection', subject: '' },
      { cause: 'vorher', kind: 'maintenance.visit', subject: '' },
    ])
  })

  it('is for whoever leads the business, at the route and in the database', async () => {
    const { customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()
    await eraseSites([site], office).expect(403)

    expect(
      await refusedWith(
        asApplication(
          `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
           values ('${north}', 'site', '${site}', 'Objekt', false, 0, 'bruno')`,
          'bruno',
        ),
      ),
    ).toContain('row-level security')
  })

  it('refuses a site that is not due or that a contract holds, and deletes none of those asked for', async () => {
    const { family, customer, site } = await hollberg()
    const other = await hollberg()

    // Its customer is still there.
    expect(refusal(await eraseSites([site]).expect(409))).toBe(
      'Objekt: ein ausgewähltes Objekt ist nicht mehr da oder nicht zum Löschen fällig.',
    )

    await deleteCustomer(customer)
    await pass()
    await runningContract(customer, site)

    expect(refusal(await eraseSites([site]).expect(409))).toBe(
      'Ein ausgewähltes Objekt bleibt noch: Ein Wartungsvertrag am Objekt ist nicht beendet.',
    )

    // One due beside one not: neither goes.
    await admin.query('delete from maintenance_contracts')
    await eraseSites([site, other.site]).expect(409)
    expect((await admin.query('select designation from sites where id = $1', [site])).rows).toEqual(
      [{ designation: `Hollweg${family} 7` }],
    )
  })

  it('opens the locks for nothing else: outside a deletion they hold as before', async () => {
    const { site, siteFile } = await hollberg()

    for (const [statement, sentence] of [
      [
        `update form_records set "values" = '{}' where status = 'signed'`,
        'unterschriebenes Protokoll',
      ],
      [`update defects set description = 'x' where status = 'accepted'`, 'abgenommen'],
      [`update defect_steps set deleted_at = now()`, 'Schritt an einem Mangel'],
      [`delete from pv_handovers`, 'Übergabe der PV-Anlagendokumentation'],
      [`delete from site_access_reveals`, 'Zugang angezeigt'],
      [`delete from site_access_deliveries`, 'welches Gerät'],
      [`select purge_attachment('${siteFile}'::uuid, 'x')`, 'endgültig gelöscht'],
    ] as const) {
      expect([statement, await refusedWith(asApplication(statement))]).toEqual([
        statement,
        expect.stringContaining(sentence),
      ])
    }

    expect(
      (await admin.query('select designation from sites where id = $1', [site])).rowCount,
    ).toBe(1)
  })

  it('opens them for the site of its line alone, and for nobody who does not lead', async () => {
    const { customer, site, applianceTest } = await hollberg()
    const other = await hollberg()

    await deleteCustomer(customer)

    // The line of another site opens nothing at this one.
    const elsewhere = database.forTenant({ tenantId: north, userId: 'lena' }, async (tx) => {
      await tx.execute(
        sql.raw(`insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
                 values ('${north}', 'site', '${other.site}', 'Objekt', false, 0, 'lena')`),
      )
      await tx.execute(
        sql.raw(`update form_records set "values" = '{}' where id = '${applianceTest}'`),
      )
    })

    expect(await refusedWith(elsewhere)).toContain('unterschriebenes Protokoll')

    // Whoever does not lead writes no line, and so opens nothing.
    const notLeading = database.forTenant({ tenantId: north, userId: 'bruno' }, async (tx) => {
      await tx.execute(
        sql.raw(`insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
                 values ('${north}', 'site', '${site}', 'Objekt', false, 0, 'bruno')`),
      )
      await tx.execute(sql.raw(`delete from pv_handovers`))
    })

    expect(await refusedWith(notLeading)).toContain('row-level security')
    expect((await admin.query('select 1 from pv_handovers')).rowCount).toBe(2)
  })

  it('closes the locks again once the deletion is done', async () => {
    const { customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()
    await eraseSites([site]).expect(201)

    expect(
      await refusedWith(
        asApplication(`update form_records set "values" = 'x' where status = 'signed'`),
      ),
    ).toContain('unterschriebenes Protokoll')
  })

  it('goes by itself when the business set it to, in the name of who did', async () => {
    const { family, customer, site } = await hollberg()

    await deleteCustomer(customer)
    await http().put('/privacy/automations/site').set('x-test-identity', owner).expect(200)
    await pass(noon())

    const { rows } = await admin.query<{ automatic: boolean; created_by: string }>(
      "select automatic, created_by from erasures where kind = 'site' and record_id = $1",
      [site],
    )

    expect(rows).toEqual([{ automatic: true, created_by: 'lena' }])
    expect(await tracesOf(family)).toEqual([])
  })

  it('tries a site again by itself whose job closed only now, once that is taken back (#1335)', async () => {
    const { customer, site } = await hollberg()
    const closed = (on: string) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update jobs set closed_at = '${on}' where site_id = '${site}'; commit;`,
      )
    const erased = async () =>
      (
        await admin.query(
          "select 1 from erasures where kind = 'site' and record_id = $1 and automatic",
          [site],
        )
      ).rowCount

    await deleteCustomer(customer)
    await http().put('/privacy/automations/site').set('x-test-identity', owner).expect(200)

    // The pass has claimed the deadline, and the deletion asks next what is due.
    const held = holdQuery((text) => /from tasks t\s+where t\.site_id/.test(text))
    const going = pass(noon()).then(
      () => 'went through',
      (error: unknown) => String(error),
    )

    await held.reached
    await closed(new Date().toISOString()).finally(held.release)
    expect(await going).toContain('nicht mehr da oder nicht zum Löschen fällig')
    expect(await erased()).toBe(0)

    await closed('1993-07-01')
    await pass(noon())
    expect(await erased()).toBe(1)
  })

  it('is switched on while somebody deletes a site by hand, and neither fails (#1335)', async () => {
    const { customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()

    // The line of the protocol is written, and with it the write locks are taken.
    const held = holdQuery((text) => /^update deadlines set source_label/.test(text.trim()))
    const deleted = eraseSites([site]).then((answer) => answer.status)

    await held.reached

    const switched = http()
      .put('/privacy/automations/site')
      .set('x-test-identity', owner)
      .then((answer) => answer.status)

    await vi
      .waitFor(async () => {
        const waiting = await admin.query(
          'select 1 from pg_stat_activity where $1 = any (pg_blocking_pids(pid))',
          [held.holder()],
        )

        expect(waiting.rowCount).toBe(1)
      })
      .finally(held.release)
    expect(await deleted).toBe(201)
    expect(await switched).toBe(200)
  })

  // A conflict of the sync keeps values of its record, the operator of a
  // protocol among them (GHSA-6c73-4mm5-wv3m): the deletion empties those
  // about what it empties, and leaves those of another site.
  it('empties the conflicts of the sync about what it empties, and leaves those of another site', async () => {
    const { family, customer, site, cabinet, acceptance } = await hollberg()
    // Its customer stays, and so its site does with every value.
    const { family: neighbourFamily, site: neighbourSite } = await hollberg()

    await deleteCustomer(customer)
    await pass()

    const conflict = async (entity: string, recordId: string, named: string) => {
      const id = newId()

      await admin.query(
        `insert into sync_conflicts (id, tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ($1, $2, uuidv7(), $3, $4, 'changed_elsewhere', '{values}', $5, $6, $7,
                   'telefon-tom', 'tom', now())`,
        [
          id,
          north,
          entity,
          recordId,
          JSON.stringify({ values: JSON.stringify({ operator: `Erika ${named} neu` }) }),
          JSON.stringify({ values: JSON.stringify({ operator: `Erika ${named}` }) }),
          JSON.stringify({ values: JSON.stringify({ operator: `Erika ${named}, Hollweg 7` }) }),
        ],
      )

      return id
    }
    const emptied = [
      await conflict('form_records', acceptance, family),
      await conflict('installations', cabinet, family),
      await conflict('sites', site, family),
    ]
    const other = await conflict('sites', neighbourSite, neighbourFamily)
    const before = await admin.query(
      'select fields, wanted, seen, found from sync_conflicts where id = $1',
      [other],
    )

    await eraseSites([site]).expect(201)

    const { rows } = await admin.query<{ id: string }>(
      'select id, fields, wanted, seen, found from sync_conflicts where id = any($1) order by id',
      [emptied],
    )

    expect(rows).toEqual(
      [...emptied].sort().map((id) => ({ id, fields: [], wanted: {}, seen: {}, found: {} })),
    )
    expect(
      (
        await admin.query('select fields, wanted, seen, found from sync_conflicts where id = $1', [
          other,
        ])
      ).rows,
    ).toEqual(before.rows)
    expect(JSON.stringify(before.rows)).toContain(neighbourFamily)
  })

  // A transmission that holds an installation of the site and then writes a
  // conflict waits for the counter the deletion holds, while the deletion
  // waits for the installation. PostgreSQL breaks the deletion off, which says
  // so in a sentence, and the transmission goes through (GHSA-6c73-4mm5-wv3m).
  it('answers a deletion that meets a transmission with a conflict in a deadlock as busy, and the transmission goes through', async () => {
    const { customer, site, cabinet } = await hollberg()

    await deleteCustomer(customer)
    await pass()

    const client = await admin.connect()
    let broken = false

    try {
      await client.query('begin')
      // PostgreSQL breaks off the session that looks for the deadlock first,
      // and each looks after its own deadlock_timeout. This one looks last, so
      // that it is the deletion, as the test means.
      await client.query("set local deadlock_timeout = '10s'")
      await client.query('select id from installations where id = $1 for no key update', [cabinet])

      const asked = eraseSites([site]).then((answer) => answer)

      await untilWaiting(admin, asked)
      await client.query(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, user_id, recorded_at)
           values ($1, uuidv7(), 'installations', $2, 'changed_elsewhere', '{designation}',
                   '{}', '{}', '{}', 'telefon-tom', 'tom', now())`,
        [north, cabinet],
      )
      await client.query('commit')

      const answer = await asked

      expect(answer.status).toBe(409)
      expect(refusal(answer)).toContain('gleichzeitig wurde ein Eintrag dafür geschrieben')
      expect(
        (await admin.query("select count(*)::int as n from erasures where kind = 'site'")).rows,
      ).toEqual([{ n: 0 }])
      expect(
        (
          await admin.query('select count(*)::int as n from sync_conflicts where record_id = $1', [
            cabinet,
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

  it('reaches every device as an empty row marked as deleted', async () => {
    const { customer, site, cabinet } = await hollberg()

    await deleteCustomer(customer)
    await pass()

    const cursor = (
      (await http().get('/sync?since=0').set('x-test-identity', owner).expect(200)).body as {
        cursor: number
      }
    ).cursor

    await eraseSites([site]).expect(201)

    const pulled = await http()
      .get(`/sync?since=${String(cursor)}`)
      .set('x-test-identity', owner)
      .expect(200)
    const changes = (
      pulled.body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
    ).changes
    const rowOf = (entity: string, id: string) =>
      changes.find((change) => change.entity === entity)?.rows.find((entry) => entry['id'] === id)

    expect(rowOf('sites', site)).toMatchObject({ designation: 'Gelöschtes Objekt', street: null })
    expect(rowOf('sites', site)?.['deletedAt']).not.toBeNull()
    expect(rowOf('installations', cabinet)).toMatchObject({ designation: 'Gelöscht', notes: null })
    expect(rowOf('installations', cabinet)?.['deletedAt']).not.toBeNull()
  })

  it('does not reach into another business', async () => {
    const { family, customer, site } = await hollberg()

    await deleteCustomer(customer)
    await pass()
    await eraseSites([site], person('sven', ['owner'], south)).expect(409)
    expect((await admin.query('select designation from sites where id = $1', [site])).rows).toEqual(
      [{ designation: `Hollweg${family} 7` }],
    )
  })
})
