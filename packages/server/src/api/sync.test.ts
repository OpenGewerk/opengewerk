import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  closedJobsStayDays,
  contactFamilyNameMissing,
  contactParentText,
  longestFormValues,
  missingPermission,
  permissionsOfRoles,
  syncEntities,
} from '@opengewerk/domain'
import { Database, longestSyncText, newId } from '@opengewerk/platform-server'
import { and, inArray, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { readableFormRecords, valuesNameTheCustomer } from '../database/form-record-rights.js'
import { formRecords } from '../database/schema/index.js'
import { changesSince } from '../database/sync.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { permissionFor, syncRoutes } from './sync-routes.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, issuableDraft, readyToInvoice } from './test-invoice.js'
import { created, installationOf, push as transmit } from './test-structure.js'

/**
 * Two devices in a basement, one connection between them and the server, and
 * the question ADR 0005 turned down CRDTs over: what happens when both of them
 * wrote the same thing.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
/** The business next door, for the records a device must not reach. */
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let customerId: string
let siteId: string

const office = () => as(north.id, 'office')
const technician = () => as(north.id, 'technician')

/**
 * The same somebody, in a session opened on one device. A conflict is that
 * device's and is listed and closed there alone (GHSA-4jfj-cxqw-qgpj).
 */
/**
 * What a conflict shows of its values, for a strict comparison: an empty
 * object in `toMatchObject` matches every object, and a conflict about a
 * record that is not there has no fields either way.
 */
function shownOf(entry: unknown) {
  const { fields, wanted, seen, found } = (entry ?? {}) as Record<string, unknown>

  return { fields, wanted, seen, found }
}

const nothingShown = { fields: [], wanted: {}, seen: {}, found: {} }

const onDevice = (who: string, deviceId: string) =>
  JSON.stringify({ ...(JSON.parse(who) as Record<string, unknown>), deviceId })

function http() {
  return request(app.getHttpServer())
}

interface Patch {
  field: string
  from: string | number | boolean | null
  to: string | number | boolean | null
}

function change(over: {
  id?: string
  entity?: string
  recordId: string
  kind?: 'create' | 'update' | 'delete'
  baseVersion?: number | null
  patches?: Patch[]
  recordedAt?: string
}) {
  return {
    id: over.id ?? newId<'operation'>(),
    entity: over.entity ?? 'installations',
    recordId: over.recordId,
    kind: over.kind ?? 'update',
    baseVersion: over.baseVersion ?? null,
    patches: over.patches ?? [],
    recordedAt: over.recordedAt ?? new Date().toISOString(),
  }
}

async function push(who: string, deviceId: string, operations: unknown[], expected = 201) {
  const answer = await http()
    .post('/sync')
    .set('x-test-identity', who)
    .send({ deviceId, operations })
    .expect(expected)

  return answer.body as { receipts: { operationId: string; outcome: string; reason: string }[] }
}

async function installation(designation: string) {
  const created = await http()
    .post('/installations')
    .set('x-test-identity', office())
    .send({ siteId, kind: 'meter_cabinet', designation })
    .expect(201)

  return created.body as { id: string; version: number; designation: string }
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  await readyToInvoice(admin, north.id)

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()

  const customer = await http()
    .post('/customers')
    .set('x-test-identity', office())
    .send({ kind: 'business', name: 'Bauherr Nord', ...invoiceable })
    .expect(201)
  customerId = customer.body.id

  const site = await http()
    .post('/sites')
    .set('x-test-identity', office())
    .send({ customerId, designation: 'Mehrfamilienhaus' })
    .expect(201)
  siteId = site.body.id
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the tables', () => {
  it('carry the sync columns exactly where the rules say they should', async () => {
    // Asked of two places at once: the policies in `domain` say which entities
    // a device knows, the catalogue says which tables are built for it. A
    // table that is in one and not the other is the failure nobody notices,
    // because everything keeps working until two devices meet.
    const { rows } = await admin.query<{ table_name: string; columns: string }>(
      `select c.relname as table_name,
              (select count(*) from pg_attribute a
                where a.attrelid = c.oid and not a.attisdropped
                  and a.attname in ('version', 'updated_by', 'device_id',
                                    'deleted_at', 'change_sequence')) as columns
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by c.relname`,
    )

    // The files of the people (#287) carry the columns because the tables of
    // the foundation's factory do (ADR 0016), and travel to no device yet: a
    // person reads their own file online, and nobody else's leaves the server.
    // Named here, so that a device that is to hold them is a decision. The
    // absences, the days of leave and the holiday settings (#288) the same way:
    // a person sees their own online, and a request has to reach the office.
    const keptOnTheServer = new Set([
      'people',
      'working_times',
      'qualifications',
      'qualification_kinds',
      'absences',
      'leave_entitlements',
      'holiday_settings',
      'person_work_states',
      'nights_away',
      'payroll_settings',
      'payroll_people',
      'overtime_payouts',
      'time_account_carries',
      'inquiries',
      'inquiry_answers',
      'tax_audits',
      'procedure_notes',
      'procedure_versions',
      'payroll_exports',
      'payroll_lines',
      'bank_accesses',
      'bank_accounts',
      'bank_links',
      'bank_rules',
      'bank_statements',
      'bank_transactions',
    ])
    const prepared = new Set(
      rows
        .filter((row) => Number(row.columns) === 5 && !keptOnTheServer.has(row.table_name))
        .map((row) => row.table_name),
    )
    const declared = new Set(syncEntities)

    expect(declared.size).toBeGreaterThanOrEqual(13)
    expect([...keptOnTheServer].filter((table) => declared.has(table))).toEqual([])
    expect([...declared].filter((entity) => !prepared.has(entity))).toEqual([])
    expect([...prepared].filter((table) => !declared.has(table))).toEqual([])
  })

  it('that stay on the server say so, rather than simply lacking the columns', async () => {
    // The other direction, and the one that catches the next table. Anything
    // with a tenant is either something a device syncs or something that
    // deliberately never leaves, and there is no third case where somebody
    // just forgot.
    const { rows } = await admin.query<{ table_name: string }>(
      `select c.relname as table_name
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid
          and a.attname = 'tenant_id' and not a.attisdropped
        where n.nspname = 'public' and c.relkind = 'r'
        order by c.relname`,
    )

    // Counters, the log, the sync layer's own bookkeeping, the settings a
    // business makes about itself, and who may work in it. None of them is work
    // a technician does in a basement.
    //
    // The last three are worth a sentence, because they look syncable and are
    // not. A membership says what somebody may do, and a device that carried
    // its own copy would answer that question from a copy as old as its last
    // connection: rights taken away in the office would go on working on the
    // roof until it next came online. A tenant session records a sign in,
    // which happens on the server by definition. An invitation is a way into
    // the business, and a way in that a phone holds a copy of is a way in that
    // survives being called back. All three are read live or not at all.
    //
    // The four from #71 stay here for plainer reasons. The letterhead is a
    // setting like the parameters. A snapshot is written by the issuing and a
    // document file by the first print, both on the server by definition. And
    // `files` is written by an upload of its own since #77, not through the
    // outbox: the photo taken on a roof travels as bytes, and what the outbox
    // carries is the attachment that names it.
    //
    // The text snippets from #72 are picked from at a desk, and inserting one
    // copies its text into the document, which does travel. A device that
    // needed the list would get it with the documents that come to the site.
    //
    // The mail outbox from #81 is the server's own work from end to end: a
    // message is written by a cause on the server and sent from there. What a
    // device does raises causes, a task written on site for instance, and
    // those travel; the message about it never needs to.
    //
    // The mail server of a business and the sealed password to it are the
    // clearest case of all. A device does not send mail, and a login to a
    // mailbox in the storage of a phone that was left on a roof is exactly
    // what sealing it on the server was for.
    //
    // The instructions from #109 are kept at a desk like the text snippets, and
    // what went with a document is copied into its snapshot. What the office
    // chose on a draft is chosen before issuing, which needs a connection, and a
    // device has no instructions to choose from.
    //
    // Consent to recording one's place from #76 is read live for the same
    // reason as a membership. It is withdrawn the moment somebody says so, and
    // a device holding a copy would go on recording places until it next came
    // online; the server drops a place from an entry by the latest answer it
    // holds, whatever the device thought.
    //
    // The payments from #189 are recorded in the office with a connection, and
    // nothing on site reads them; the final invoice learns them on the server,
    // where it is issued.
    //
    // The deadlines of #283 are worked out on the server from what the devices
    // sent, and changed in the office; what a deadline asks of somebody on site
    // reaches the device as a task. The settings of each kind are the owner's,
    // and when the engine last went through the business is its own heartbeat.
    //
    // The passkeys of #167 are the record of a key the account holds, written
    // when the account changes one; they are read in the audit log and nowhere
    // else, and a device has no use for a copy.
    //
    // Which person got which value of a way into a site (#286) is written by
    // the pull that handed the value out and asked when a showing arrives; a
    // device that held a copy could answer for itself what the server has to
    // answer against it.
    //
    // Who sells an article under which number, and for how much (#296), is
    // kept in the office: the purchase prices are for the owner and the office
    // alone, and a pull would carry any table with sync columns to every
    // device.
    //
    // The roles of a business (ADR 0010) say what somebody may do, and are
    // read live for the same reason as a membership: a device answering from
    // a copy would go on allowing what was taken away an hour ago. What a
    // screen may offer it is told with the business.
    const serverOnly = (name: string) =>
      name.startsWith('audit_') ||
      name.startsWith('sync_') ||
      name === 'number_ranges' ||
      name === 'tenant_parameters' ||
      name === 'memberships' ||
      name === 'tenant_sessions' ||
      name === 'invitations' ||
      name === 'letterheads' ||
      name === 'document_snapshots' ||
      name === 'document_files' ||
      name === 'files' ||
      // Who stored a file, written with the file and read by that person alone.
      name === 'file_uploads' ||
      name === 'text_snippets' ||
      name === 'instructions' ||
      name === 'document_instruction_choices' ||
      name === 'mail_outbox' ||
      name === 'mail_settings' ||
      name === 'secrets' ||
      name === 'location_consents' ||
      name === 'payments' ||
      name === 'payment_allocations' ||
      // The Mahnwesen (#328): the office's, at its routes, as the payments are.
      name.startsWith('dunning_') ||
      name === 'customer_dunning' ||
      name === 'deadlines' ||
      name === 'deadline_settings' ||
      name === 'deadline_runs' ||
      name === 'push_subscriptions' ||
      name === 'push_opt_outs' ||
      name === 'push_outbox' ||
      // That an owner was told of a refused file by push today (#1299): the
      // server writes it, and it goes with the day.
      name === 'infected_file_marks' ||
      // The inspections of a state taken over at a site (#1293): kept at a
      // desk, at their own route, and a deadline is what reaches the rest.
      name === 'site_state_duties' ||
      name === 'member_passkeys' ||
      name === 'account_corrections' ||
      // A new password and a new mail server of the instance, as a business
      // learns of them (opengewerk-haustechnik#360), in its log and nowhere else.
      name === 'password_resets' ||
      // A change of the second factor, as a business learns of it (N6).
      name === 'second_factor_changes' ||
      name === 'account_mail_server_changes' ||
      // How an update of the instance ended, as a business learns of it
      // (opengewerk#1093), in its log and nowhere else.
      name === 'update_notices' ||
      name === 'tenant_roles' ||
      name === 'site_access_deliveries' ||
      name === 'supplier_articles' ||
      name === 'purchase_prices' ||
      // An import of DATANORM and the list prices it writes, read at the
      // routes of the supplier by whoever may read purchase prices (#297).
      name === 'article_imports' ||
      name === 'list_prices' ||
      // A markup, like a purchase price, is the office's alone (#463).
      name === 'supplier_markups' ||
      name === 'article_markups' ||
      name === 'article_price_origins' ||
      name === 'selling_price_runs' ||
      // The metal of an article and a supplier's metal prices (#462), like a purchase price.
      name === 'supplier_article_metals' ||
      // A supplier's surcharge table (#798), like the metal beside it.
      name === 'supplier_article_metal_scales' ||
      name === 'supplier_metal_prices' ||
      // The search over the catalogue (#461), which no device asks: one
      // without a network searches what it holds.
      name === 'article_search' ||
      // The files of the people (#287), read at the routes of the office by
      // the owner and by each person for their own, online.
      name === 'people' ||
      name === 'working_times' ||
      name === 'qualifications' ||
      name === 'qualification_kinds' ||
      // The certificates a qualification named before (#802), on no screen at all.
      name === 'replaced_certificates' ||
      // Leave and sickness and the holidays they count with (#288), online like the files.
      name === 'absences' ||
      name === 'leave_entitlements' ||
      name === 'holiday_settings' ||
      // The state a person works in (#1294), read and set online with the absences.
      name === 'person_work_states' ||
      // The nights somebody spent away (#347), entered in the office for the wages.
      name === 'nights_away' ||
      // What goes to the payroll (#348), read and written online by the office.
      name === 'payroll_settings' ||
      name === 'payroll_people' ||
      name === 'overtime_payouts' ||
      // Where a time account stood (#1329), worked out on the server.
      name === 'time_account_carries' ||
      // A question about a document and what somebody from outside was shown
      // (#326), read and written at their routes.
      name === 'inquiries' ||
      name === 'inquiry_answers' ||
      name === 'access_log' ||
      // The audits of the tax office (#345).
      name === 'tax_audits' ||
      // The mailbox for invoices and what came with a mail (#339), read at its routes.
      name === 'invoice_mailboxes' ||
      // The connected tax firms and their tokens (#351).
      name.startsWith('tax_firm') ||
      name === 'mailbox_files' ||
      name === 'mailbox_mails' ||
      // The documentation of the procedures (#346), read at its route.
      name.startsWith('procedure_') ||
      name === 'payroll_exports' ||
      name === 'payroll_lines' ||
      // The bank (#333), read and booked online by the bookkeeping.
      name.startsWith('bank_') ||
      // The address of a calendar (#291): a hash a device has no use for, and
      // the address itself comes from the route that makes it.
      name === 'calendar_feeds' ||
      // The handovers of the papers of a PV system (#305), made and read in the
      // office at the routes of the installation.
      name === 'pv_handovers' ||
      // The grid operators (#306), kept at the desk; an installation carries only the key.
      name === 'grid_operators' ||
      // The funding programmes (#307), templates of the office no installation names.
      name === 'funding_programs' ||
      // The maintenance contracts (#294), kept at the desk; a service job carries the key.
      name === 'maintenance_contracts' ||
      // The leads (#312), kept at the desk; a customer that came of one carries its source.
      name === 'prospects' ||
      // An offer the customer turned down (#841), marked at the desk.
      name === 'offer_declines' ||
      // The notes and calls at a customer and a site (#313), written at the desk.
      name === 'communications' ||
      // The protocol of the deletion concept and the kinds that go by
      // themselves (#317), kept at the desk.
      name === 'erasures' ||
      name === 'erasure_automations' ||
      // What each mail was about, which a deletion reads (opengewerk#1215).
      name === 'mail_subjects' ||
      // The requests for deletion (#845), recorded and answered at the desk.
      name === 'erasure_requests' ||
      // The requests for access (#318) as well.
      name === 'access_requests' ||
      // What the record of the processing says (#319), written at the desk.
      name === 'processing_record_settings' ||
      name === 'processing_record_activities' ||
      // The chart of accounts and the own accounts (#320), chosen and kept at the desk.
      name === 'chart_choices' ||
      name === 'own_accounts' ||
      // The journal (#321), booked and closed at the desk by whoever may book;
      // no device keeps a copy of the books.
      name === 'journal_entries' ||
      name === 'journal_lines' ||
      name === 'journal_periods' ||
      // The lines of the cash book (#336), written at the desk; a device
      // writes only its notes of cash.
      name === 'cash_entries' ||
      // The e-invoices that came in (#337), taken in and read at the desk.
      name === 'received_invoices' ||
      // The proof that a supplier is being deleted (#1443), empty again once it is.
      name === 'supplier_deletions' ||
      // The invoices of suppliers and what was paid on them (#338), kept at the desk.
      name === 'incoming_invoices' ||
      name === 'incoming_invoice_positions' ||
      name === 'incoming_payments' ||
      // The VAT returns that were handed in (#342), noted at the desk.
      name === 'vat_returns'

    const declared = new Set<string>(syncEntities)
    const unaccounted = rows
      .map((row) => row.table_name)
      .filter((name) => !declared.has(name) && !serverOnly(name))

    expect(unaccounted).toEqual([])
  })
})

describe('the five columns the server keeps', () => {
  it('move on their own, without a controller asking them to', async () => {
    const board = await http()
      .post('/installations')
      .set('x-test-identity', office())
      .send({ siteId, kind: 'meter_cabinet', designation: 'Gestempelt' })
      .expect(201)

    const changed = await http()
      .patch(`/installations/${board.body.id}`)
      .set('x-test-identity', office())
      .send({ designation: 'Gestempelt und geändert' })
      .expect(200)

    // The request said nothing about any of these. The trigger owns them, and
    // that is the point: a line the application has to remember is a line it
    // forgets at the sixteenth place, and a stale version only hurts the next
    // time two devices meet, days later and somewhere else.
    expect(changed.body.version).toBe(board.body.version + 1)
    expect(changed.body.changeSequence).toBeGreaterThan(board.body.changeSequence)

    // When, who and from which device stay on the row, for the change log,
    // and out of the answer.
    const { rows } = await admin.query<{ updated_by: string | null; moved: boolean }>(
      `select updated_by, updated_at > created_at as moved from installations where id = $1`,
      [board.body.id],
    )

    expect(rows).toEqual([{ updated_by: 'test', moved: true }])
    expect(Object.keys(changed.body as object)).not.toContain('updatedBy')
    expect(Object.keys(changed.body as object)).not.toContain('updatedAt')
  })
})

describe('two devices that wrote the same field', () => {
  it('leave an entry to decide, not a quiet takeover', async () => {
    const board = await installation('UV Keller')

    // Both were offline and both saw the same designation.
    const seen = board.designation

    await push(technician(), 'telefon-anna', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: seen, to: 'UV Keller links' }],
      }),
    ])

    const answer = await push(technician(), 'telefon-bernd', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: seen, to: 'UV Keller rechts' }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('conflict')
    expect(answer.receipts[0]?.reason).toBe('changed_elsewhere')

    // The first one stands. The second is not lost and not silently applied
    // over the first: it is a question with both answers next to it.
    const after = await http().get('/installations').set('x-test-identity', office()).expect(200)
    const stored = (after.body as { id: string; designation: string }[]).find(
      (entry) => entry.id === board.id,
    )
    expect(stored?.designation).toBe('UV Keller links')

    const conflicts = await http()
      .get('/sync/conflicts')
      .set('x-test-identity', onDevice(technician(), 'telefon-bernd'))
      .expect(200)
    const open = (conflicts.body as Record<string, unknown>[]).filter(
      (entry) => entry['recordId'] === board.id,
    )

    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({
      reason: 'changed_elsewhere',
      fields: ['designation'],
      deviceId: 'telefon-bernd',
      wanted: { designation: 'UV Keller rechts' },
      seen: { designation: 'UV Keller' },
      found: { designation: 'UV Keller links' },
    })
  })

  it('both go through when they wrote different fields', async () => {
    const board = await installation('UV Dachboden')

    await push(technician(), 'telefon-anna', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: board.designation, to: 'UV Dachboden links' }],
      }),
    ])

    const second = await push(technician(), 'telefon-bernd', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'manufacturer', from: null, to: 'Hager' }],
      }),
    ])

    // Nothing to decide here. That is the merge on field level: the two never
    // reached for the same thing.
    expect(second.receipts[0]?.outcome).toBe('applied')
  })
})

describe('the same transmission twice', () => {
  it('creates no second record', async () => {
    const recordId = newId<'installation'>()
    const operation = change({
      recordId,
      kind: 'create',
      patches: [
        { field: 'siteId', from: null, to: siteId },
        { field: 'kind', from: null, to: 'meter_cabinet' },
        { field: 'designation', from: null, to: 'Zweimal geschickt' },
      ],
    })

    const first = await push(technician(), 'telefon-anna', [operation])
    expect(first.receipts[0]?.outcome).toBe('applied')

    // The connection dropped after the server committed. The device knows
    // nothing of that and sends its queue again, which is the ordinary case.
    const again = await push(technician(), 'telefon-anna', [operation])
    expect(again.receipts[0]?.reason).toBe('already_seen')

    const all = await http().get('/installations').set('x-test-identity', office()).expect(200)
    const matching = (all.body as { designation: string }[]).filter(
      (entry) => entry.designation === 'Zweimal geschickt',
    )

    expect(matching).toHaveLength(1)
  })

  it('does not change anything a second time either', async () => {
    const board = await installation('Einmal ändern')
    const operation = change({
      recordId: board.id,
      baseVersion: board.version,
      patches: [{ field: 'designation', from: board.designation, to: 'Geändert' }],
    })

    await push(technician(), 'telefon-anna', [operation])
    const again = await push(technician(), 'telefon-anna', [operation])

    expect(again.receipts[0]?.reason).toBe('already_seen')

    const conflicts = await http()
      .get('/sync/conflicts')
      .set('x-test-identity', onDevice(technician(), 'telefon-anna'))
      .expect(200)
    const open = (conflicts.body as Record<string, unknown>[]).filter(
      (entry) => entry['recordId'] === board.id,
    )

    // And not a conflict either. The receipt answers it before the merge is
    // ever asked, which is the difference between a repeat and a real second
    // opinion about the same field.
    expect(open).toEqual([])
  })
})

describe('what a device may not do without a connection', () => {
  it('cannot change master data', async () => {
    const answer = await push(office(), 'telefon-anna', [
      change({
        entity: 'customers',
        recordId: customerId,
        patches: [{ field: 'name', from: 'Bauherr Nord', to: 'Umbenannt' }],
      }),
    ])

    // Not for want of a right: the office has every one of them. An address
    // corrected on two devices at once is a question for somebody with a
    // connection, and that is what the policy says.
    expect(answer.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'online_only' })
  })

  it('can still create master data, because that happens on site', async () => {
    const answer = await push(office(), 'telefon-anna', [
      change({
        entity: 'customers',
        recordId: newId<'customer'>(),
        kind: 'create',
        patches: [
          { field: 'kind', from: null, to: 'private' },
          { field: 'name', from: null, to: 'Vor Ort entdeckt' },
        ],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')
  })

  it('lets a technician create one, which is the case the whole thing is for', async () => {
    // Two questions that used to give opposite answers. The sync policy says
    // master data may be created without a network, the rights said a
    // technician may not create it at all, and the rights won. Since the
    // decision on #32 there is a right for exactly this, so the two agree:
    // the call out at an address nobody has entered yet goes through.
    const answer = await push(technician(), 'telefon-anna', [
      change({
        entity: 'customers',
        recordId: newId<'customer'>(),
        kind: 'create',
        patches: [
          { field: 'kind', from: null, to: 'private' },
          { field: 'name', from: null, to: 'Notdienst, noch nicht erfasst' },
        ],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')
  })

  it('still needs the right for it, whatever the sync policy allows', async () => {
    // The other half of the same sentence, and the reason the right was split
    // rather than widened. Creating is granted, changing is not, and a queue
    // is still a different way in and not a different thing to do. The right
    // answers before the policy is asked at all: for the office the same
    // operation comes back as `online_only`, here it never reaches the merge.
    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            entity: 'customers',
            recordId: customerId,
            patches: [{ field: 'name', from: 'Bauherr Nord', to: 'Ohne Recht' }],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(missingPermission('customer.write'))
  })

  it('may not create a site either way, because only the customer is cut that finely', async () => {
    // The visible exception, written down where it can be seen. Splitting the
    // verbs for every subject was the other way out of #32 and was not taken,
    // so a building still needs `site.write` and the office enters it. The
    // technician can record who was called out and where they were only once
    // somebody with a connection has entered the address.
    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            entity: 'sites',
            recordId: newId<'site'>(),
            kind: 'create',
            patches: [{ field: 'designation', from: null, to: 'Haus ohne Recht' }],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(missingPermission('site.write'))
  })

  it('cannot touch a document once it has been issued', async () => {
    const draft = await issuableDraft(app, office(), customerId)

    await http().post(`/documents/${draft}/issue`).set('x-test-identity', office()).expect(201)

    const answer = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft,
        patches: [{ field: 'subject', from: null, to: 'Nachträglich' }],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'record_is_fixed' })
  })

  it('cannot be issued through the sync channel', async () => {
    // The whole point of the endpoint that does it: a number out of the
    // counter, a timestamp from the server clock, and a right the sender may
    // not even have. None of that is on this road.
    const draft = await http()
      .post('/documents')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'final_invoice', documentDate: '2026-09-18' })
      .expect(201)

    const answer = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft.body.id,
        patches: [
          { field: 'status', from: 'draft', to: 'issued' },
          { field: 'number', from: null, to: 'RE-2026-0001' },
          { field: 'issuedAt', from: null, to: '2026-09-19T08:00:00.000Z' },
        ],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
    })

    // Nor can it put a draft under somebody's name (#249).
    const named = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft.body.id,
        patches: [{ field: 'issuedBy', from: null, to: 'someone-else' }],
      }),
    ])

    expect(named.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
      fields: ['issuedBy'],
    })

    // Nor give it the totals of an issued one, which come from its snapshot (#1035).
    const totalled = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft.body.id,
        patches: [
          {
            field: 'issuedTotals',
            from: null,
            to: '{"netCents":0,"taxCents":0,"grossCents":0,"byRate":[],"taxNote":null}',
          },
        ],
      }),
    ])

    expect(totalled.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
      fields: ['issuedTotals'],
    })

    // Nor name the day of a maintenance, which the server works out from the contract (#1037).
    const supplied = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft.body.id,
        patches: [{ field: 'supplyOn', from: null, to: '2026-07-15' }],
      }),
    ])

    expect(supplied.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
      fields: ['supplyOn'],
    })

    // Nor what a recurring invoice took from its contract, which the notice
    // tells a change of the contract from one in the draft by (#1037).
    const taken = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId: draft.body.id,
        patches: [
          { field: 'takenOver', from: null, to: '{"flatCents":0,"taxTreatment":"standard"}' },
        ],
      }),
    ])

    expect(taken.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
      fields: ['takenOver'],
    })

    const documents = await http().get('/documents').set('x-test-identity', office()).expect(200)
    const after = (documents.body as { id: string; status: string; number: string | null }[]).find(
      (document) => document.id === draft.body.id,
    )

    expect(after).toMatchObject({ status: 'draft', number: null })
  })

  it('cannot arrive from a device already issued', async () => {
    // The harder way in, and the one the gate on `status` cannot see: there is
    // no previous state to hold the patch against.
    const recordId = newId<'document'>()

    const answer = await push(office(), 'telefon-anna', [
      change({
        entity: 'documents',
        recordId,
        kind: 'create',
        patches: [
          { field: 'customerId', from: null, to: customerId },
          { field: 'kind', from: null, to: 'final_invoice' },
          { field: 'documentDate', from: null, to: '2026-09-18' },
          { field: 'status', from: null, to: 'issued' },
          { field: 'number', from: null, to: 'RE-2026-9999' },
        ],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
    })

    const documents = await http().get('/documents').set('x-test-identity', office()).expect(200)

    expect((documents.body as { id: string }[]).some((document) => document.id === recordId)).toBe(
      false,
    )
  })

  it('cannot write the columns the server keeps', async () => {
    const board = await installation('Fremde Spalte')

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            recordId: board.id,
            baseVersion: board.version,
            patches: [{ field: 'version', from: 1, to: 99 }],
          }),
        ],
      })
      .expect(400)

    // A device that could write its own version could make any change look
    // like the newest one there is. Not a conflict, a mistake in the client.
    expect(refused.body.message).toMatch(/version/)
  })

  it('cannot delete by writing the column that marks it', async () => {
    const board = await installation('Löschen an der Regel vorbei')

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            recordId: board.id,
            baseVersion: board.version,
            patches: [{ field: 'deletedAt', from: null, to: '2026-09-19T08:00:00.000Z' }],
          }),
        ],
      })
      .expect(400)

    // Deleting has its own kind of operation and a rule of its own to pass.
    // As an ordinary field the column would walk around that rule, and set
    // back to null it would undelete something nobody restored.
    expect(refused.body.message).toMatch(/deletedAt/)
  })

  it('cannot sync an entity nobody offered', async () => {
    await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [change({ entity: 'number_ranges', recordId: newId<'number-range'>() })],
      })
      .expect(400)
  })
})

describe('a record that was deleted while the device was away', () => {
  it('takes no further change, it is as good as missing', async () => {
    const board = await installation('Aus dem Büro gelöscht')

    await http().delete(`/installations/${board.id}`).set('x-test-identity', office()).expect(200)

    const answer = await push(technician(), 'telefon-anna', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: 'Aus dem Büro gelöscht', to: 'Umbenannt' }],
      }),
    ])

    // Nothing is ever removed for real, so the row is still there to be found
    // and the change would land on it. Nobody would ever see the result: the
    // record is out of every list.
    expect(answer.receipts[0]?.outcome).toBe('conflict')
    expect(answer.receipts[0]?.reason).toBe('record_missing')

    const conflicts = await http()
      .get('/sync/conflicts')
      .set('x-test-identity', onDevice(technician(), 'telefon-anna'))
      .expect(200)
    expect(
      (conflicts.body as { recordId: string }[]).some((entry) => entry.recordId === board.id),
    ).toBe(true)
  })

  it('is not deleted a second time when the queue arrives again', async () => {
    const board = await installation('Zweimal gelöscht')

    const first = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: board.version }),
    ])
    expect(first.receipts[0]?.outcome).toBe('applied')

    // A new operation id, so the recorded receipt does not catch it. What
    // catches it is the state: the row is already gone, and asking a person to
    // decide about that would be an entry on the list for nothing.
    const again = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: board.version }),
    ])
    expect(again.receipts[0]?.outcome).toBe('skipped')
    expect(again.receipts[0]?.reason).toBe('nothing_to_do')
  })

  it('collides with a delete when somebody changed it in the meantime', async () => {
    const board = await installation('Geändert und gelöscht')

    await http()
      .patch(`/installations/${board.id}`)
      .set('x-test-identity', office())
      .send({ designation: 'Im Büro umbenannt' })
      .expect(200)

    // The device still holds the version from before the office touched it. A
    // delete carries no fields to compare, so the version is the only thing
    // that can say the record moved on.
    const answer = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: board.version }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('conflict')
    expect(answer.receipts[0]?.reason).toBe('changed_elsewhere')

    const listed = await http().get('/installations').set('x-test-identity', office()).expect(200)
    expect((listed.body as { id: string }[]).some((entry) => entry.id === board.id)).toBe(true)
  })

  it('is deleted behind a change of the same device on the version its answer names, and on none of no record (opengewerk#1397)', async () => {
    const board = await installation('Umbenannt und gelöscht')
    const renamed = await push(technician(), 'telefon-anna', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: 'Umbenannt und gelöscht', to: 'Umbenannt' }],
      }),
    ])
    const { version } = renamed.receipts[0] as unknown as { version: number }

    expect(version).toBe(board.version + 1)

    // What a device sends where its change was kept back as a conflict: the
    // record stays, whatever version it has.
    const kept = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: 0 }),
    ])

    const listed = async () =>
      (
        (await http().get('/installations').set('x-test-identity', office()).expect(200)).body as {
          id: string
        }[]
      ).some((entry) => entry.id === board.id)

    expect(kept.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'changed_elsewhere' })
    expect(await listed()).toBe(true)

    const deleted = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: version }),
    ])

    expect(deleted.receipts[0]?.outcome).toBe('applied')
    expect(await listed()).toBe(false)
  })

  it('takes nothing new to hang on it either', async () => {
    const building = await http()
      .post('/sites')
      .set('x-test-identity', office())
      .send({ customerId, designation: 'Altbau, abgerissen' })
      .expect(201)
    const standing = await http()
      .post('/installations')
      .set('x-test-identity', office())
      .send({ siteId: building.body.id, kind: 'meter', designation: 'Zähler im Altbau' })
      .expect(201)

    await http().delete(`/sites/${building.body.id}`).set('x-test-identity', office()).expect(200)

    // The device was in the cellar when the office took the building out, and
    // writes a new installation into it. The key would take that, the row is
    // still there, and nobody would find the installation again: no list
    // shows the site it hangs on.
    const answer = await transmit(app, technician(), [
      created('installations', newId<'installation'>(), {
        siteId: building.body.id,
        kind: 'meter',
        designation: 'Neuer Zähler',
      }),
      // A change that leaves the site alone is not held to it. The reading
      // was taken, and it belongs on the installation whatever happened to
      // the building since.
      change({
        recordId: standing.body.id,
        baseVersion: standing.body.version,
        patches: [{ field: 'designation', from: 'Zähler im Altbau', to: 'Zähler, abgelesen' }],
      }),
    ])

    expect(
      answer.receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields })),
    ).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['siteId'] },
      { outcome: 'applied', reason: null, fields: [] },
    ])
  })
})

/**
 * Every operation of a transmission runs in one transaction, and since 0031
 * the keys refuse a record of another business inside it. Left to them, one
 * operation with a wrong id would take every other one along, and the device
 * would send the same stack again the next time and the time after. Asked
 * first, it is a conflict about the one operation that names it, with the
 * field, and the rest of the queue goes through.
 */
describe('a reference to a record of another business', () => {
  const southOffice = () => as(south.id, 'office')

  async function southern(path: string, body: object): Promise<string> {
    const answer = await http()
      .post(path)
      .set('x-test-identity', southOffice())
      .send(body)
      .expect(201)

    return answer.body.id as string
  }

  it('is a conflict about that one operation, on every entity that points', async () => {
    const southCustomer = await southern('/customers', { kind: 'business', name: 'Bauherr Süd' })
    const southSite = await southern('/sites', {
      customerId: southCustomer,
      designation: 'Haus Süd',
    })
    const southInstallation = await southern('/installations', {
      siteId: southSite,
      kind: 'pv_system',
      designation: 'PV-Anlage Süd',
    })
    const southDocument = await southern('/documents', {
      customerId: southCustomer,
      kind: 'quote',
      documentDate: '2026-09-22',
    })
    const southInverter = newId<'inverter'>()
    const southString = newId<'pv-string'>()
    await transmit(app, southOffice(), [
      created('inverters', southInverter, {
        installationId: southInstallation,
        designation: 'WR Süd',
      }),
      created('pv_strings', southString, { inverterId: southInverter, designation: 'String Süd' }),
    ])

    // The ids of the other business are ones a device could know: somebody
    // who works for both, or a list copied from one to the other.
    const fine = newId<'site'>()
    const answer = await transmit(app, office(), [
      created('contacts', newId<'contact'>(), {
        customerId: southCustomer,
        familyName: 'Untergeschoben',
      }),
      created('sites', newId<'site'>(), {
        customerId: southCustomer,
        designation: 'Untergeschoben',
      }),
      created('installations', newId<'installation'>(), {
        siteId: southSite,
        kind: 'meter',
        designation: 'Untergeschoben',
      }),
      created('jobs', newId<'job'>(), {
        customerId,
        installationId: southInstallation,
        kind: 'service',
        designation: 'Untergeschoben',
      }),
      created('documents', newId<'document'>(), {
        customerId: southCustomer,
        kind: 'quote',
        documentDate: '2026-09-22',
        subject: 'Untergeschoben',
      }),
      created('document_lines', newId<'document-line'>(), {
        documentId: southDocument,
        position: 1,
        designation: 'Untergeschoben',
        quantityMilli: 1000,
        unit: 'piece',
        unitPriceCents: 100,
      }),
      created('inverters', newId<'inverter'>(), {
        installationId: southInstallation,
        designation: 'Untergeschoben',
      }),
      created('pv_strings', newId<'pv-string'>(), {
        inverterId: southInverter,
        designation: 'Untergeschoben',
      }),
      created('pv_modules', newId<'pv-module'>(), {
        pvStringId: southString,
        manufacturer: 'Untergeschoben',
      }),
      created('sites', fine, { customerId, designation: 'Richtig verwiesen' }),
    ])

    const missing = [
      'customerId',
      'customerId',
      'siteId',
      'installationId',
      'customerId',
      'documentId',
      'installationId',
      'inverterId',
      'pvStringId',
    ]
    expect(
      answer.receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields })),
    ).toEqual([
      ...missing.map((field) => ({
        outcome: 'conflict',
        reason: 'record_missing',
        fields: [field],
      })),
      { outcome: 'applied', reason: null, fields: [] },
    ])

    const { rows } = await admin.query<{ count: string }>(
      `select (select count(*) from contacts where family_name = 'Untergeschoben')
            + (select count(*) from sites where designation = 'Untergeschoben')
            + (select count(*) from installations where designation = 'Untergeschoben')
            + (select count(*) from jobs where designation = 'Untergeschoben')
            + (select count(*) from documents where subject = 'Untergeschoben')
            + (select count(*) from document_lines where designation = 'Untergeschoben')
            + (select count(*) from inverters where designation = 'Untergeschoben')
            + (select count(*) from pv_strings where designation = 'Untergeschoben')
            + (select count(*) from pv_modules where manufacturer = 'Untergeschoben') as count`,
    )
    expect(Number(rows[0]?.count)).toBe(0)

    const { rows: landed } = await admin.query<{ tenant_id: string }>(
      'select tenant_id from sites where id = $1',
      [fine],
    )
    expect(landed).toEqual([{ tenant_id: north.id }])
  })

  it('is asked on a change as well, for the reference it moves', async () => {
    const southCustomer = await southern('/customers', { kind: 'private', name: 'Familie Süd' })
    const job = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Wartung Wallbox' })
      .expect(201)

    const answer = await transmit(app, office(), [
      change({
        entity: 'jobs',
        recordId: job.body.id,
        baseVersion: job.body.version,
        patches: [{ field: 'customerId', from: customerId, to: southCustomer }],
      }),
    ])

    expect(
      answer.receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields })),
    ).toEqual([{ outcome: 'conflict', reason: 'record_missing', fields: ['customerId'] }])

    const { rows } = await admin.query<{ customer_id: string }>(
      'select customer_id from jobs where id = $1',
      [job.body.id],
    )
    expect(rows).toEqual([{ customer_id: customerId }])
  })
})

/**
 * A contact hangs on one customer, one site or one supplier, and the check in
 * the database says so for the whole transmission: it refused a contact on
 * none of them with "Die Angaben passen nicht zum Datenmodell.", and
 * everything the device had sent with it, so the next exchange sent the same
 * stack again. The sync asks first (#116), since opengewerk-haustechnik#85
 * with the rules of the foundation, bound to the three parents of this
 * application.
 */
describe('a contact from a device', () => {
  const answered = (answer: Awaited<ReturnType<typeof transmit>>) =>
    answer.receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

  it('lands on a customer, and on a site', async () => {
    const answer = await transmit(app, office(), [
      created('contacts', newId<'contact'>(), {
        customerId,
        familyName: 'Weber',
        role: 'Bauleitung',
      }),
      created('contacts', newId<'contact'>(), {
        siteId,
        familyName: 'Krause',
        role: 'Hausmeister',
      }),
    ])

    expect(answered(answer)).toEqual([
      { outcome: 'applied', reason: null, fields: [] },
      { outcome: 'applied', reason: null, fields: [] },
    ])
  })

  it('on neither is a conflict about that one operation, and the rest of the transmission lands', async () => {
    const stray = newId<'contact'>()
    const fine = newId<'site'>()

    const answer = await transmit(app, office(), [
      created('contacts', stray, { familyName: 'Ohne Zuordnung' }),
      created('sites', fine, { customerId, designation: 'Landet trotzdem' }),
    ])

    expect(answered(answer)).toEqual([
      // Every field a parent could stand in, the supplier's since
      // opengewerk-haustechnik#85: the list named two of the three before.
      {
        outcome: 'conflict',
        reason: 'record_missing',
        fields: ['customerId', 'siteId', 'supplierId'],
      },
      { outcome: 'applied', reason: null, fields: [] },
    ])

    const { rows: contacts } = await admin.query('select id from contacts where id = $1', [stray])
    expect(contacts).toEqual([])
    const { rows: sites } = await admin.query('select designation from sites where id = $1', [fine])
    expect(sites).toEqual([{ designation: 'Landet trotzdem' }])

    // And it waits on the list for a person, like every other conflict.
    const conflicts = await http()
      .get('/sync/conflicts')
      .set('x-test-identity', onDevice(office(), 'geraet-im-keller'))
      .expect(200)
    expect(
      (conflicts.body as { recordId: string }[]).some((entry) => entry.recordId === stray),
    ).toBe(true)
  })

  it('on both is refused as a mistake of the client, in the words of the rule', async () => {
    const doubled = newId<'contact'>()

    const refused = await transmit(
      app,
      office(),
      [created('contacts', doubled, { customerId, siteId, familyName: 'Doppelt' })],
      400,
    )

    // No form can make one: a contact is made on the screen of what it
    // belongs to. So this is a client that needs fixing, and the sentence
    // says what to fix, where the database only said that something is wrong.
    expect(refused.message).toBe(contactParentText.several)

    const { rows } = await admin.query('select id from contacts where id = $1', [doubled])
    expect(rows).toEqual([])
  })

  it('without a family name is refused as a mistake of the client, with the sentence of the rule', async () => {
    // The column is `not null` and took an empty name all the same, and a
    // contact that named none at all met the database, which only said that
    // something is wrong. The forms ask the same rule before anything is
    // queued (opengewerk-haustechnik#85).
    const without: Record<string, string>[] = [
      { customerId, role: 'Hausmeister' },
      { customerId, familyName: '   ' },
    ]

    for (const fields of without) {
      const nameless = created('contacts', newId<'contact'>(), fields)
      const refused = await transmit(app, office(), [nameless], 400)

      expect(refused.message).toBe(contactFamilyNameMissing)
      expect(refused.operationId).toBe(nameless.id)
    }

    const { rows } = await admin.query(
      `select id from contacts where family_name is null or btrim(family_name) = ''`,
    )
    expect(rows).toEqual([])
  })
})

/**
 * The other checks on the tables of the sync, each asked before the write
 * (#118). Whose mistake a broken one is follows from what the operation set:
 * every field of the rule, and the break is in its own values, which its form
 * asked about; only some, and the break came from a value somebody else
 * changed in the meantime.
 */
describe('a rule over the fields of one record', () => {
  const answered = (answer: Awaited<ReturnType<typeof transmit>>) =>
    answer.receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

  async function invoice(serviceFrom: string, serviceUntil: string) {
    const made = await http()
      .post('/documents')
      .set('x-test-identity', office())
      .send({
        customerId,
        kind: 'final_invoice',
        documentDate: '2026-09-22',
        serviceFrom,
        serviceUntil,
      })
      .expect(201)

    return made.body as { id: string; version: number }
  }

  async function period(id: string) {
    const { rows } = await admin.query<{ from: string; until: string }>(
      `select to_char(service_from, 'YYYY-MM-DD') as from, to_char(service_until, 'YYYY-MM-DD') as until
         from documents where id = $1`,
      [id],
    )

    return rows[0]
  }

  it('turns a service period sent backwards in one piece away, in its words', async () => {
    const document = await invoice('2026-09-01', '2026-09-05')

    const refused = await transmit(
      app,
      office(),
      [
        change({
          entity: 'documents',
          recordId: document.id,
          baseVersion: document.version,
          patches: [
            { field: 'serviceFrom', from: '2026-09-01', to: '2026-09-10' },
            { field: 'serviceUntil', from: '2026-09-05', to: '2026-09-08' },
          ],
        }),
      ],
      400,
    )

    // Both days came from the device, and the form asks the same rule of
    // them before it queues anything: a client that sends this needs fixing.
    expect(refused.message).toBe('Der letzte Tag der Leistung liegt vor dem ersten.')
    expect(await period(document.id)).toEqual({ from: '2026-09-01', until: '2026-09-05' })
  })

  /**
   * A line from a device with a text longer than a line holds (0091), in the
   * words of the route; left to the check in the database, the whole
   * transmission went with a sentence written for a developer.
   */
  it('turns a line away whose designation is longer than a line holds, in its words', async () => {
    const document = await invoice('2026-09-01', '2026-09-05')

    const refused = await transmit(
      app,
      office(),
      [
        change({
          entity: 'document_lines',
          recordId: newId<'document-line'>(),
          kind: 'create',
          patches: [
            { field: 'documentId', from: null, to: document.id },
            { field: 'kind', from: null, to: 'item' },
            { field: 'position', from: null, to: 1 },
            { field: 'designation', from: null, to: 'x'.repeat(1001) },
            { field: 'quantityMilli', from: null, to: 1000 },
            { field: 'unit', from: null, to: 'piece' },
            { field: 'unitPriceCents', from: null, to: 100 },
          ],
        }),
      ],
      400,
    )

    expect(refused.message).toBe('Die Bezeichnung einer Position hat höchstens 1.000 Zeichen.')
  })

  it('makes a conflict of two changes that each fit and do not fit together, and the rest lands', async () => {
    const document = await invoice('2026-09-01', '2026-09-05')

    // The office moves the first day on by two. Fine with the last day as it
    // stands.
    const first = await transmit(app, office(), [
      change({
        entity: 'documents',
        recordId: document.id,
        baseVersion: document.version,
        patches: [{ field: 'serviceFrom', from: '2026-09-01', to: '2026-09-03' }],
      }),
    ])
    expect(answered(first)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    // A device that still saw the first of September moves the last day to
    // the second. Fine with what it saw, and the field it sets nobody else
    // touched, so the merge alone lets it through; together with the first
    // day as it now is, it ends before it begins.
    const fine = newId<'site'>()
    const second = await transmit(app, office(), [
      change({
        entity: 'documents',
        recordId: document.id,
        baseVersion: document.version,
        patches: [{ field: 'serviceUntil', from: '2026-09-05', to: '2026-09-02' }],
      }),
      created('sites', fine, { customerId, designation: 'Landet neben dem Beleg' }),
    ])

    expect(answered(second)).toEqual([
      {
        outcome: 'conflict',
        reason: 'changed_elsewhere',
        fields: ['serviceFrom', 'serviceUntil'],
      },
      { outcome: 'applied', reason: null, fields: [] },
    ])
    expect(await period(document.id)).toEqual({ from: '2026-09-03', until: '2026-09-05' })

    const { rows } = await admin.query('select designation from sites where id = $1', [fine])
    expect(rows).toEqual([{ designation: 'Landet neben dem Beleg' }])
  })

  it('turns a title with an amount and a line before the first place away, in their words', async () => {
    const quote = await http()
      .post('/documents')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'quote', documentDate: '2026-09-22' })
      .expect(201)
    const line = (fields: Record<string, string | number>) =>
      created('document_lines', newId<'document-line'>(), {
        documentId: quote.body.id,
        designation: 'Elektroinstallation',
        unit: 'piece',
        ...fields,
      })

    const title = await transmit(
      app,
      office(),
      [line({ kind: 'title', position: 1, quantityMilli: 1000, unitPriceCents: 5000 })],
      400,
    )
    expect(title.message).toBe('Ein Titel trägt weder Menge noch Preis.')

    const placed = await transmit(
      app,
      office(),
      [line({ kind: 'item', position: 0, quantityMilli: 1000, unitPriceCents: 5000 })],
      400,
    )
    expect(placed.message).toBe('Positionen zählen ab 1.')

    const { rows } = await admin.query('select id from document_lines where document_id = $1', [
      quote.body.id,
    ])
    expect(rows).toEqual([])
  })
})

describe('what a device gets back', () => {
  it('hands the contacts of a supplier with the right on suppliers and the others with the one on customers, at the routes and in the sync', async () => {
    const supplier = (
      await http()
        .post('/suppliers')
        .set('x-test-identity', office())
        .send({ name: 'Großhandel Rhein' })
    ).body as { id: string }
    const ofSupplier = (
      await http()
        .post('/contacts')
        .set('x-test-identity', office())
        .send({ supplierId: supplier.id, familyName: 'Lieferkontakt' })
    ).body as { id: string }
    const customer = (
      await http()
        .post('/customers')
        .set('x-test-identity', office())
        .send({ kind: 'private', name: 'Kundin Rhein' })
    ).body as { id: string }
    const ofCustomer = (
      await http()
        .post('/contacts')
        .set('x-test-identity', office())
        .send({ customerId: customer.id, familyName: 'Kundenkontakt' })
    ).body as { id: string }
    const officeRights = [...permissionsOfRoles(['office'])]
    const without = (right: string) =>
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: officeRights.filter((each) => each !== right),
      })
    const noCustomers = without('customer.read')
    const noSuppliers = without('supplier.read')
    type Pulled = {
      changes: { entity: string; rows: Record<string, unknown>[] }[]
      narrowed: Record<string, string>
    }
    const pulled = async (who: string) =>
      (await http().get('/sync?since=0').set('x-test-identity', who).expect(200)).body as Pulled
    const contactsIn = (body: Pulled) =>
      body.changes.find((change) => change.entity === 'contacts')?.rows ?? []
    const atSupplier = `/suppliers/${supplier.id}/contacts`

    // Whoever reads the suppliers and not the customers: the supplier's contacts, nothing else.
    await http().get('/contacts').set('x-test-identity', noCustomers).expect(403)

    const ofTheSupplier = (
      await http().get(atSupplier).set('x-test-identity', noCustomers).expect(200)
    ).body as { id: string }[]
    const supplierSide = await pulled(noCustomers)

    expect(ofTheSupplier.map((contact) => contact.id)).toEqual([ofSupplier.id])
    expect(contactsIn(supplierSide).map((row) => row['id'])).toContain(ofSupplier.id)
    expect(contactsIn(supplierSide).map((row) => row['id'])).not.toContain(ofCustomer.id)
    expect(contactsIn(supplierSide).every((row) => row['supplierId'] !== null)).toBe(true)

    // Whoever reads the customers and not the suppliers: everything but the supplier's.
    await http().get(atSupplier).set('x-test-identity', noSuppliers).expect(403)

    const listed = (await http().get('/contacts').set('x-test-identity', noSuppliers).expect(200))
      .body as { id: string; supplierId: string | null }[]
    const customerSide = await pulled(noSuppliers)

    expect(listed.map((contact) => contact.id)).not.toContain(ofSupplier.id)
    expect(listed.map((contact) => contact.id)).toContain(ofCustomer.id)
    expect(listed.every((contact) => contact.supplierId === null)).toBe(true)
    expect(contactsIn(customerSide).map((row) => row['id'])).not.toContain(ofSupplier.id)
    expect(contactsIn(customerSide).map((row) => row['id'])).toContain(ofCustomer.id)
    expect(contactsIn(customerSide).every((row) => row['supplierId'] === null)).toBe(true)

    // Both: everything, and a device told so drops what it held under another combination.
    const both = await pulled(office())

    expect(contactsIn(both).map((row) => row['id'])).toEqual(
      expect.arrayContaining([ofSupplier.id, ofCustomer.id]),
    )
    expect(
      new Set([supplierSide, customerSide, both].map((body) => body.narrowed['contacts'])).size,
    ).toBe(3)
  })

  it('holds nothing of an entity whose right to read a role leaves out, and is told to drop it', async () => {
    const board = await installation('Ohne Leserecht')
    const withoutInstallations = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'installation.read'),
    })
    type Pulled = {
      changes: { entity: string; rows: Record<string, unknown>[] }[]
      narrowed: Record<string, string>
    }
    const pulled = async (who: string) =>
      (await http().get('/sync?since=0').set('x-test-identity', who).expect(200)).body as Pulled
    const ids = (body: Pulled) =>
      (body.changes.find((change) => change.entity === 'installations')?.rows ?? []).map(
        (row) => row['id'],
      )

    const refused = await pulled(withoutInstallations)
    const allowed = await pulled(office())

    expect(ids(refused)).toEqual([])
    expect(refused.narrowed['installations']).toBe('none')
    expect(refused.narrowed['documents']).not.toBe('none')
    expect(ids(allowed)).toContain(board.id)
    expect(allowed.narrowed['installations']).not.toBe('none')
  })

  // A protocol goes as the prints show it (GHSA-cf5m-c47g-5jrv): one that
  // names the customer, by a value or by the signature of that side, only
  // with the right to see customers, an acceptance of a job alone only with
  // the right to see jobs. A role of its own may see installations alone.
  it('holds a protocol that names the customer only with the right to see customers, and an acceptance of a job only with the right to see jobs', async () => {
    const wallbox = await installation('Wallbox der Protokolle')
    const job = (
      await http()
        .post('/jobs')
        .set('x-test-identity', office())
        .send({ customerId, kind: 'service', designation: 'Abnahme der Protokolle' })
        .expect(201)
    ).body as { id: string }
    const signature = {
      name: 'Familie Berg',
      path: 'M10,10L200,120',
      signedAt: '2026-11-02T10:00:00.000Z',
    }
    const [named, signedOnly, bare, plain, acceptance, ofTheClient, broken, brokenPlain, listed] = [
      newId(),
      newId(),
      newId(),
      newId(),
      newId(),
      newId(),
      newId(),
      newId(),
      newId(),
    ]
    const protocol = (
      id: string,
      key: string,
      on: { installation?: string; job?: string },
      values: Record<string, unknown> | string,
    ) =>
      admin.query(
        `insert into form_records
           (id, tenant_id, definition_key, definition_version, installation_id, job_id, performed_on, status, values)
         values ($1, $2, $3, 1, $4, $5, '2026-11-02', 'draft', $6)`,
        [
          id,
          north.id,
          key,
          on.installation ?? null,
          on.job ?? null,
          typeof values === 'string' ? values : JSON.stringify(values),
        ],
      )

    await protocol(
      named,
      'vde-0100-722',
      { installation: wallbox.id },
      {
        operator: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim',
      },
    )
    await protocol(
      signedOnly,
      'vde-0100-722',
      { installation: wallbox.id },
      {
        operator_signature: signature,
      },
    )
    await protocol(bare, 'vde-0100-722', { installation: wallbox.id }, { operator: '' })
    await protocol(plain, 'vde-0100-600', { installation: wallbox.id }, { tester: 'Paul Prüfer' })
    await protocol(acceptance, 'acceptance', { job: job.id }, { result: 'accepted' })
    await protocol(
      ofTheClient,
      'acceptance',
      { job: job.id },
      {
        result: 'accepted',
        client: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim',
      },
    )

    // Values that are no JSON: of a form that takes the customer, taken to
    // name them; of any other form, as they are.
    await protocol(broken, 'vde-0100-722', { installation: wallbox.id }, 'kein JSON')
    await protocol(brokenPlain, 'vde-0100-600', { installation: wallbox.id }, 'kein JSON')
    // JSON, but no object.
    await protocol(listed, 'vde-0100-722', { installation: wallbox.id }, '["Familie Berg"]')

    const officeRights = [...permissionsOfRoles(['office'])]
    const without = (right: string) =>
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: officeRights.filter((each) => each !== right),
      })
    type Pulled = {
      changes: { entity: string; rows: Record<string, unknown>[] }[]
      narrowed: Record<string, string>
    }
    const pulled = async (who: string) =>
      (await http().get('/sync?since=0').set('x-test-identity', who).expect(200)).body as Pulled
    const ids = (body: Pulled) =>
      (body.changes.find((change) => change.entity === 'form_records')?.rows ?? []).map(
        (row) => row['id'],
      )

    const all = await pulled(office())
    const noCustomers = await pulled(without('customer.read'))
    const noJobs = await pulled(without('job.read'))

    expect(ids(all)).toEqual(
      expect.arrayContaining([named, signedOnly, bare, plain, acceptance, ofTheClient]),
    )
    expect(ids(noCustomers)).toEqual(expect.arrayContaining([bare, plain, acceptance, brokenPlain]))
    expect(ids(noCustomers)).not.toContain(broken)
    expect(ids(noCustomers)).not.toContain(listed)
    expect(ids(noCustomers)).not.toContain(named)
    expect(ids(noCustomers)).not.toContain(signedOnly)
    expect(ids(noCustomers)).not.toContain(ofTheClient)
    expect(ids(noJobs)).toEqual(expect.arrayContaining([named, signedOnly, bare, plain]))
    expect(ids(noJobs)).not.toContain(acceptance)
    expect(ids(noJobs)).not.toContain(ofTheClient)
    // A device told another value drops what it holds and asks again.
    expect(
      new Set([all, noCustomers, noJobs].map((body) => body.narrowed['form_records'])).size,
    ).toBe(3)
  })

  // Whether a protocol is kept depends on its values (GHSA-cf5m-c47g-5jrv):
  // one that comes to name the customer after a device took it, and one that
  // names it no longer, change what the device is told, so that it drops what
  // it holds and lets go of it instead of holding it as it was, and takes it
  // again.
  it('tells a device to drop its protocols when one comes to name the customer, and again when it names them no longer', async () => {
    const wallbox = await installation('Wallbox, später mit Betreiber')
    const id = newId()
    const noCustomers = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    })
    type Pulled = {
      changes: { entity: string; rows: Record<string, unknown>[] }[]
      narrowed: Record<string, string>
    }
    const pulled = async () =>
      (await http().get('/sync?since=0').set('x-test-identity', noCustomers).expect(200))
        .body as Pulled
    const ids = (body: Pulled) =>
      (body.changes.find((change) => change.entity === 'form_records')?.rows ?? []).map(
        (row) => row['id'],
      )

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', '{"operator":""}')`,
      [id, north.id, wallbox.id],
    )

    const before = await pulled()

    expect(ids(before)).toContain(id)

    await admin.query('update form_records set values = $2 where id = $1', [
      id,
      JSON.stringify({ operator: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim' }),
    ])

    const named = await pulled()

    expect(ids(named)).not.toContain(id)
    expect(named.narrowed['form_records']).not.toBe(before.narrowed['form_records'])

    // A change to the one kept changes nothing: the device holds none of them.
    await admin.query('update form_records set performed_on = $2 where id = $1', [id, '2026-11-03'])

    const changed = await pulled()

    expect(changed.narrowed['form_records']).toBe(named.narrowed['form_records'])

    await admin.query(`update form_records set values = '{"operator":""}' where id = $1`, [id])

    const cleared = await pulled()

    expect(ids(cleared)).toContain(id)
    expect(cleared.narrowed['form_records']).not.toBe(named.narrowed['form_records'])

    // Kept and deleted between two exchanges: a deleted protocol stays among
    // those kept, or the device would hold it as it was.
    await admin.query('update form_records set values = $2, deleted_at = now() where id = $1', [
      id,
      JSON.stringify({ operator: 'Familie Berg' }),
    ])

    const gone = await pulled()

    expect(ids(gone)).not.toContain(id)
    expect(gone.narrowed['form_records']).not.toBe(cleared.narrowed['form_records'])
  })

  // A conflict about a protocol kept from the person is narrowed like a pull,
  // and comes without the values of the server (GHSA-cf5m-c47g-5jrv).
  it('lists a conflict about a protocol that names the customer without its values for whoever may not see customers', async () => {
    const wallbox = await installation('Wallbox im Konflikt')
    const id = newId()
    const noCustomers = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
      }),
      'telefon-ohne-kunden',
    )
    const stored = JSON.stringify({ operator: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim' })

    // Seen on the device without its operator, which the office put in since.
    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', '{"operator":""}')`,
      [id, north.id, wallbox.id],
    )
    await admin.query('update form_records set values = $2 where id = $1', [id, stored])

    const answer = await push(noCustomers, 'telefon-ohne-kunden', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'values', from: '{"operator":""}', to: '{"operator":"Familie Lind"}' }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('conflict')

    const conflicts = (
      await http().get('/sync/conflicts').set('x-test-identity', noCustomers).expect(200)
    ).body as Record<string, unknown>[]
    const open = conflicts.filter((entry) => entry['recordId'] === id)

    expect(open).toHaveLength(1)
    expect(shownOf(open[0])).toEqual(nothingShown)
    expect(JSON.stringify(open)).not.toContain('Familie Berg')
  })

  // A conflict met while the protocol named the customer keeps what it
  // found; the list shows what the protocol holds now, so that the operator
  // it found does not come out once he is taken out again.
  it('lists a conflict about a protocol with what it holds now, not the operator it found', async () => {
    const wallbox = await installation('Wallbox, Betreiber wieder geleert')
    const id = newId()
    const noCustomers = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
      }),
      'telefon-ohne-kunden-2',
    )
    const listed = async () =>
      (
        (await http().get('/sync/conflicts').set('x-test-identity', noCustomers).expect(200))
          .body as Record<string, unknown>[]
      ).filter((entry) => entry['recordId'] === id)

    // Seen on the device without its operator, which the office put in since.
    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', '{"operator":""}')`,
      [id, north.id, wallbox.id],
    )
    await admin.query('update form_records set values = $2 where id = $1', [
      id,
      JSON.stringify({ operator: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim' }),
    ])

    // The device writes a remark and names nobody itself.
    const answer = await push(noCustomers, 'telefon-ohne-kunden-2', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [
          { field: 'values', from: '{"operator":""}', to: '{"operator":"","remark":"Zähler neu"}' },
        ],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('conflict')
    expect((await listed()).map(shownOf)).toEqual([nothingShown])

    // The office takes the operator out again.
    await admin.query('update form_records set values = $2 where id = $1', [
      id,
      JSON.stringify({ operator: '' }),
    ])

    const [shown] = await listed()

    // The push met a protocol kept from the person, which is one that is not
    // there for it: no fields, and nothing of the server kept.
    expect(shown).toMatchObject({ reason: 'record_missing', fields: [] })
    expect(JSON.parse(String((shown?.['found'] as Record<string, unknown>)['values']))).toEqual({
      operator: '',
    })
    expect(JSON.stringify(shown)).not.toContain('Familie Berg')
  })

  // Somebody without the right to see customers who enters the operator on
  // site keeps the protocol and goes on with it, in the same transmission
  // and in the next: what it holds is what they wrote. Once the office
  // changes it, it is kept from them again.
  it('keeps a protocol for whoever entered the operator, until somebody else changes it', async () => {
    const wallbox = await installation('Wallbox, Betreiber vor Ort')
    const id: string = newId()
    const identity = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    })
    const noCustomers = onDevice(identity, 'telefon-vor-ort')
    const empty = '{"operator":""}'
    const berg = '{"operator":"Familie Berg"}'
    const pulled = async () =>
      (
        (
          (await http().get('/sync?since=0').set('x-test-identity', identity).expect(200)).body as {
            changes: { entity: string; rows: Record<string, unknown>[] }[]
          }
        ).changes.find((change) => change.entity === 'form_records')?.rows ?? []
      ).map((row) => row['id'])

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
      [id, north.id, wallbox.id, empty],
    )

    const onSite = await push(noCustomers, 'telefon-vor-ort', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'values', from: empty, to: berg }],
      }),
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 2,
        patches: [{ field: 'performedOn', from: '2026-11-02', to: '2026-11-03' }],
      }),
    ])
    const later = await push(noCustomers, 'telefon-vor-ort', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 3,
        patches: [{ field: 'performedOn', from: '2026-11-03', to: '2026-11-04' }],
      }),
    ])

    expect([...onSite.receipts, ...later.receipts].map((receipt) => receipt.outcome)).toEqual([
      'applied',
      'applied',
      'applied',
    ])
    expect(await pulled()).toContain(id)

    // The office writes the operator anew.
    await admin.query(
      `begin; set local app.user_id = 'office-user';
       update form_records set values = '{"operator":"Familie Berg, Birkenweg 7"}' where id = '${id}';
       commit;`,
    )

    expect(await pulled()).not.toContain(id)
    expect(
      (
        await push(noCustomers, 'telefon-vor-ort', [
          change({
            entity: 'form_records',
            recordId: id,
            baseVersion: 5,
            patches: [{ field: 'performedOn', from: '2026-11-04', to: '2026-11-05' }],
          }),
        ])
      ).receipts.map((receipt) => [receipt.outcome, receipt.reason]),
    ).toEqual([['conflict', 'record_missing']])
  })

  // Only what the person wrote without the right to see customers stays in
  // their sight: a change of the day of the test while they had the right,
  // and a protocol they signed with it, are kept from them once it is gone,
  // and so is one they entered without it and changed since by another way.
  it('keeps no protocol with the operator for whoever wrote it last while they could see customers', async () => {
    const wallbox = await installation('Wallbox, Betreiber im Büro')
    const changed: string = newId()
    const signed: string = newId()
    const entered: string = newId()
    const rights = [...permissionsOfRoles(['office'])]
    const withCustomers = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights,
    })
    const withoutCustomers = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: rights.filter((right) => right !== 'customer.read'),
    })
    const berg = '{"operator":"Familie Berg"}'
    const pulled = async () =>
      (
        (
          (await http().get('/sync?since=0').set('x-test-identity', withoutCustomers).expect(200))
            .body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
        ).changes.find((change) => change.entity === 'form_records')?.rows ?? []
      ).map((row) => row['id'])

    await admin.query(
      `begin; set local app.user_id = 'office-user';
       insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ('${changed}', '${north.id}', 'vde-0100-722', 1, '${wallbox.id}', '2026-11-02', 'draft', '${berg}'),
              ('${entered}', '${north.id}', 'vde-0100-722', 1, '${wallbox.id}', '2026-11-02', 'draft', '{"operator":""}');
       set local app.user_id = 'test';
       insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ('${signed}', '${north.id}', 'vde-0100-722', 1, '${wallbox.id}', '2026-11-02', 'signed', '${berg}');
       commit;`,
    )

    const withTheRight = await push(onDevice(withCustomers, 'telefon-office'), 'telefon-office', [
      change({
        entity: 'form_records',
        recordId: changed,
        baseVersion: 1,
        patches: [{ field: 'performedOn', from: '2026-11-02', to: '2026-11-03' }],
      }),
    ])
    const withoutTheRight = await push(
      onDevice(withoutCustomers, 'telefon-vor-ort'),
      'telefon-vor-ort',
      [
        change({
          entity: 'form_records',
          recordId: entered,
          baseVersion: 1,
          patches: [{ field: 'values', from: '{"operator":""}', to: berg }],
        }),
      ],
    )

    expect(
      [...withTheRight.receipts, ...withoutTheRight.receipts].map((receipt) => receipt.outcome),
    ).toEqual(['applied', 'applied'])
    const before = await pulled()

    expect(before).toContain(entered)
    expect(before).not.toContain(changed)
    expect(before).not.toContain(signed)

    // The same person changes it by another way, which says nothing of the right.
    await admin.query(
      `begin; set local app.user_id = 'test';
       update form_records set performed_on = '2026-11-04' where id = '${entered}';
       commit;`,
    )

    expect(await pulled()).not.toContain(entered)
  })

  // The protocol stays with whoever wrote it last without the right, and
  // with nobody else: a colleague without it, on a device of their own, gets
  // neither the protocol nor an answer that tells it apart from one that is
  // not there, and their conflict says nothing of the operator.
  it('keeps a protocol a colleague entered the operator in from somebody else without the right', async () => {
    const wallbox = await installation('Wallbox, Betreiber von Anna')
    const id: string = newId()
    const rights = [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read')
    const anna = onDevice(
      JSON.stringify({ userId: 'anna', tenantId: north.id, roles: ['office'], rights }),
      'telefon-anna',
    )
    const bert = onDevice(
      JSON.stringify({ userId: 'bert', tenantId: north.id, roles: ['office'], rights }),
      'telefon-bert',
    )
    const empty = '{"operator":""}'
    const berg = '{"operator":"Familie Berg"}'
    const pulled = async (who: string) =>
      (
        (
          (await http().get('/sync?since=0').set('x-test-identity', who).expect(200)).body as {
            changes: { entity: string; rows: Record<string, unknown>[] }[]
          }
        ).changes.find((change) => change.entity === 'form_records')?.rows ?? []
      ).map((row) => row['id'])

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
      [id, north.id, wallbox.id, empty],
    )

    const entered = await push(anna, 'telefon-anna', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'values', from: empty, to: berg }],
      }),
    ])

    expect(entered.receipts.map((receipt) => receipt.outcome)).toEqual(['applied'])
    expect(await pulled(anna)).toContain(id)
    expect(await pulled(bert)).not.toContain(id)

    const guessed = await push(bert, 'telefon-bert', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 2,
        patches: [{ field: 'values', from: berg, to: '{"operator":"Familie Berg, Birkenweg 7"}' }],
      }),
    ])

    expect(guessed.receipts.map((receipt) => [receipt.outcome, receipt.reason])).toEqual([
      ['conflict', 'record_missing'],
    ])

    const listed = (
      (await http().get('/sync/conflicts').set('x-test-identity', bert).expect(200)).body as Record<
        string,
        unknown
      >[]
    ).filter((entry) => entry['recordId'] === id)

    expect(listed).toHaveLength(1)
    expect(shownOf(listed[0])).toEqual(nothingShown)
    expect(JSON.stringify(listed)).not.toContain('Familie Berg')
  })

  // The list goes by what was measured as a conflict was written and reads
  // no value of it again: a push keeps the marks with the conflict, one
  // marked as naming nobody shows what it keeps, whatever that is, and one
  // from before the marks counts as naming the customer.
  it('lists what a conflict keeps by the marks measured as it was written', async () => {
    const wallbox = await installation('Wallbox, Merkmale des Konflikts')
    const id: string = newId()
    const noCustomers = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
      }),
      'telefon-marken',
    )
    const berg = '{"operator":"Familie Berg"}'
    const listed = async () =>
      (
        (await http().get('/sync/conflicts').set('x-test-identity', noCustomers).expect(200))
          .body as Record<string, unknown>[]
      ).filter((entry) => entry['recordId'] === id)

    // In sight, naming nobody, and signed, so that a change is kept as a conflict.
    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'signed', '{"operator":""}')`,
      [id, north.id, wallbox.id],
    )

    const answer = await push(noCustomers, 'telefon-marken', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'values', from: '{"operator":""}', to: berg }],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual(['conflict'])
    expect(
      (await admin.query('select kept_marks from sync_conflicts where record_id = $1', [id])).rows,
    ).toEqual([{ kept_marks: ['customer'] }])
    expect(shownOf((await listed())[0])).toEqual(nothingShown)

    await admin.query(`update sync_conflicts set kept_marks = '{}' where record_id = $1`, [id])

    expect(shownOf((await listed())[0])).toMatchObject({
      wanted: { values: berg },
      seen: { values: '{"operator":""}' },
    })

    await admin.query('update sync_conflicts set kept_marks = null where record_id = $1', [id])

    expect(shownOf((await listed())[0])).toEqual(nothingShown)
  })

  // Whoever may not read protocols at all gets none by a pull, and their
  // conflict about one shows nothing of what the device sent either, though
  // it names nobody.
  it('lists a conflict about a protocol without what the device sent, for whoever may not read protocols', async () => {
    const id: string = newId()
    const noInstallations = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter(
          (right) => right !== 'installation.read',
        ),
      }),
      'telefon-ohne-anlagen',
    )

    const answer = await push(noInstallations, 'telefon-ohne-anlagen', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'performedOn', from: null, to: '2026-11-03' }],
      }),
    ])

    expect(answer.receipts.map((receipt) => [receipt.outcome, receipt.reason])).toEqual([
      ['conflict', 'record_missing'],
    ])

    const listed = (
      (await http().get('/sync/conflicts').set('x-test-identity', noInstallations).expect(200))
        .body as Record<string, unknown>[]
    ).filter((entry) => entry['recordId'] === id)

    expect(listed).toHaveLength(1)
    expect(shownOf(listed[0])).toEqual(nothingShown)
  })

  // A device hangs nothing on a record its person is not given: a note under
  // a job somebody else is on is answered as one under a job that is not
  // there, and nothing is written (GHSA-2g8f-93q4-fqj4). Under the job the
  // person is on, the note lands.
  it('hangs no note on a job out of sight, and answers it as one on a job that is not there', async () => {
    const technician = 'monteur-mit-auftrag'
    const who = onDevice(
      JSON.stringify({ userId: technician, tenantId: north.id, roles: ['technician'] }),
      'telefon-monteur',
    )
    const { rows: others } = await admin.query<{ id: string }>(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Fremd') returning id",
      [north.id],
    )
    const foreignCustomer = others[0]?.id ?? ''
    const { rows: jobs } = await admin.query<{ id: string; designation: string }>(
      `insert into jobs (tenant_id, customer_id, kind, status, designation)
       values ($1, $2, 'service', 'active', 'Sein Auftrag'), ($1, $3, 'service', 'active', 'Fremder Auftrag')
       returning id, designation`,
      [north.id, customerId, foreignCustomer],
    )
    const own = jobs.find((job) => job.designation === 'Sein Auftrag')?.id ?? ''
    const foreign = jobs.find((job) => job.designation === 'Fremder Auftrag')?.id ?? ''

    await admin.query(
      "insert into auth_users (id, name, email) values ($1, 'Monteur', 'monteur-mit-auftrag@x.de')",
      [technician],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{technician}')",
      [north.id, technician],
    )
    await admin.query(
      'insert into job_assignments (tenant_id, job_id, user_id) values ($1, $2, $3)',
      [north.id, own, technician],
    )

    const note = (jobId: string) =>
      change({
        entity: 'job_notes',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'jobId', from: null, to: jobId },
          { field: 'text', from: null, to: 'Zähler getauscht' },
          { field: 'writtenAt', from: null, to: '2026-12-03T10:00:00.000Z' },
        ],
      })
    const answered = async (jobId: string) =>
      (
        (await push(who, 'telefon-monteur', [note(jobId)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(await answered(own)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(await answered(foreign)).toEqual(await answered(newId()))
    expect(await answered(foreign)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['jobId'] },
    ])
    expect(
      (await admin.query('select count(*)::int as n from job_notes where job_id = $1', [foreign]))
        .rows,
    ).toEqual([{ n: 0 }])

    // A request for an early start is asked about its job only once the
    // person sees it, so its answer says no more either.
    const request = (jobId: string) =>
      change({
        entity: 'early_start_requests',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'jobId', from: null, to: jobId },
          { field: 'signerName', from: null, to: 'Klaus Lehmann' },
          { field: 'signedAt', from: null, to: '2026-12-03T10:00:00.000Z' },
          { field: 'deviceInfo', from: null, to: 'Firefox auf Android' },
          { field: 'path', from: null, to: 'M100,300L200,120L300,280L400,100' },
          { field: 'contentFingerprint', from: null, to: 'a'.repeat(64) },
        ],
      })
    const requested = async (jobId: string) =>
      (
        (await push(who, 'telefon-monteur', [request(jobId)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(await requested(foreign)).toEqual(await requested(newId()))
    expect(await requested(foreign)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['jobId'] },
    ])

    // A photo in a signed acceptance of his own job that is a file of the
    // other job is answered as one that is not there.
    const { rows: files } = await admin.query<{ id: string }>(
      "insert into attachments (tenant_id, job_id, title) values ($1, $2, 'Foto am fremden Auftrag') returning id",
      [north.id, foreign],
    )
    const outOfSight = files[0]?.id ?? ''
    const scribble = {
      name: 'Max',
      path: 'M10,10L200,120L400,80',
      signedAt: '2026-11-02T10:00:00.000Z',
    }
    const acceptance = (photo: string) =>
      change({
        entity: 'form_records',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'definitionKey', from: null, to: 'acceptance' },
          { field: 'definitionVersion', from: null, to: 1 },
          { field: 'performedOn', from: null, to: '2026-11-02' },
          { field: 'status', from: null, to: 'signed' },
          { field: 'jobId', from: null, to: own },
          {
            field: 'values',
            from: null,
            to: JSON.stringify({
              client: 'Familie Weber',
              work: 'Zählerschrank',
              result: 'accepted',
              building_work: false,
              vob_agreed: false,
              client_signature: scribble,
              contractor_signature: scribble,
              photo,
            }),
          },
        ],
      })
    const signedWith = async (photo: string, signing = who) =>
      (
        (await push(signing, 'telefon-monteur', [acceptance(photo)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    // And to whoever sees it as one this protocol no longer has (#1398).
    for (const signing of [who, office()]) {
      for (const photo of [outOfSight, newId()]) {
        expect(await signedWith(photo, signing)).toEqual([
          { outcome: 'conflict', reason: 'record_missing', fields: ['values'] },
        ])
      }
    }

    // Beside a job out of sight, its customer is out of sight as well: a task
    // on the other job and its customer is answered as one on ids that are
    // not there.
    const task = (onCustomer: string, onJob: string) =>
      change({
        entity: 'tasks',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'title', from: null, to: 'Ersatzteil bestellen' },
          { field: 'dueOn', from: null, to: '2026-12-10' },
          { field: 'assigneeUserId', from: null, to: technician },
          { field: 'status', from: null, to: 'open' },
          { field: 'customerId', from: null, to: onCustomer },
          { field: 'jobId', from: null, to: onJob },
        ],
      })
    const tasked = async (onCustomer: string, onJob: string) =>
      (
        (await push(who, 'telefon-monteur', [task(onCustomer, onJob)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(await tasked(foreignCustomer, foreign)).toEqual(await tasked(newId(), newId()))
    expect(await tasked(foreignCustomer, foreign)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['customerId'] },
    ])
    expect(await tasked(customerId, own)).toEqual([
      { outcome: 'applied', reason: null, fields: [] },
    ])

    // A time on the other job, and a protocol at an installation of another
    // customer, are answered as ones on ids that are not there.
    const time = (jobId: string) =>
      change({
        entity: 'time_entries',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'kind', from: null, to: 'work' },
          { field: 'jobId', from: null, to: jobId },
          { field: 'startedAt', from: null, to: '2026-12-03T07:00:00.000Z' },
          { field: 'endedAt', from: null, to: '2026-12-03T09:00:00.000Z' },
        ],
      })
    const timed = async (jobId: string) =>
      (
        (await push(who, 'telefon-monteur', [time(jobId)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(await timed(foreign)).toEqual(await timed(newId()))
    expect(await timed(foreign)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['jobId'] },
    ])
    expect(await timed(own)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    const elsewhere = await installationOf(app, north.id)
    const protocol = (installationId: string) =>
      change({
        entity: 'form_records',
        recordId: newId(),
        kind: 'create',
        patches: [
          { field: 'definitionKey', from: null, to: 'vde-0100-600' },
          { field: 'definitionVersion', from: null, to: 1 },
          { field: 'performedOn', from: null, to: '2026-12-03' },
          { field: 'status', from: null, to: 'draft' },
          { field: 'installationId', from: null, to: installationId },
          { field: 'values', from: null, to: JSON.stringify({}) },
        ],
      })
    const recorded = async (installationId: string) =>
      (
        (await push(who, 'telefon-monteur', [protocol(installationId)])).receipts as unknown as {
          outcome: string
          reason: string
          fields: string[]
        }[]
      ).map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(await recorded(elsewhere)).toEqual(await recorded(newId()))
    expect(await recorded(elsewhere)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['installationId'] },
    ])
    expect(
      (
        await admin.query(
          'select count(*)::int as n from form_records where installation_id = $1',
          [elsewhere],
        )
      ).rows,
    ).toEqual([{ n: 0 }])
  })

  it('takes what a device recorded at the site of a job its person was taken off lately', async () => {
    const technician = 'monteur-abgezogen'
    const who = JSON.stringify({ userId: technician, tenantId: north.id, roles: ['technician'] })

    await admin.query(
      "insert into auth_users (id, name, email) values ($1, 'Monteur', 'monteur-abgezogen@x.de')",
      [technician],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{technician}')",
      [north.id, technician],
    )

    // A job at a site with an installation and an appliance of the register,
    // and a photo the office put on the job; the job itself names neither.
    const placeWithJob = async () => {
      const installation = await installationOf(app, north.id)
      const { rows: places } = await admin.query<{ customer_id: string; site_id: string }>(
        'select s.customer_id, s.id as site_id from installations i join sites s on s.id = i.site_id where i.id = $1',
        [installation],
      )
      const place = { customerId: places[0]?.customer_id ?? '', siteId: places[0]?.site_id ?? '' }
      const { rows: jobs } = await admin.query<{ id: string }>(
        `insert into jobs (tenant_id, customer_id, site_id, kind, status, designation)
         values ($1, $2, $3, 'service', 'active', 'Prüfung') returning id`,
        [north.id, place.customerId, place.siteId],
      )
      const job = jobs[0]?.id ?? ''
      const { rows: appliances } = await admin.query<{ id: string }>(
        `insert into appliances (tenant_id, site_id, inventory_number, designation, protection_class, mobility, cord_length_milli)
         values ($1, $2, '001', 'Bohrmaschine', 'I', 'portable', 3000) returning id`,
        [north.id, place.siteId],
      )
      const { rows: photos } = await admin.query<{ id: string }>(
        "insert into attachments (tenant_id, job_id, title) values ($1, $2, 'Foto vom Büro') returning id",
        [north.id, job],
      )
      const { rows: assignments } = await admin.query<{ id: string }>(
        `insert into job_assignments (tenant_id, job_id, user_id, deleted_at)
         values ($1, $2, $3, now()) returning id`,
        [north.id, job, technician],
      )

      return {
        ...place,
        installation,
        job,
        appliance: appliances[0]?.id ?? '',
        photo: photos[0]?.id ?? '',
        assignment: assignments[0]?.id ?? '',
      }
    }
    const scribble = {
      name: 'Max',
      path: 'M10,10L200,120L400,80',
      signedAt: '2026-11-02T10:00:00.000Z',
    }
    const recorded = (place: Awaited<ReturnType<typeof placeWithJob>>) => [
      created('job_notes', newId(), {
        jobId: place.job,
        text: 'Zähler getauscht',
        writtenAt: '2026-12-03T10:00:00.000Z',
      }),
      created('form_records', newId(), {
        definitionKey: 'dguv-v3',
        definitionVersion: 1,
        performedOn: '2026-12-03',
        status: 'draft',
        values: JSON.stringify({}),
        applianceId: place.appliance,
      }),
      created('form_records', newId(), {
        definitionKey: 'vde-0100-600',
        definitionVersion: 1,
        performedOn: '2026-12-03',
        status: 'draft',
        values: JSON.stringify({}),
        installationId: place.installation,
      }),
      created('form_records', newId(), {
        definitionKey: 'acceptance',
        definitionVersion: 1,
        performedOn: '2026-11-02',
        status: 'signed',
        jobId: place.job,
        values: JSON.stringify({
          client: 'Familie Berg',
          work: 'Zählerschrank',
          result: 'accepted',
          building_work: false,
          vob_agreed: false,
          client_signature: scribble,
          contractor_signature: scribble,
          photo: place.photo,
        }),
      }),
    ]
    const answered = async (place: Awaited<ReturnType<typeof placeWithJob>>) =>
      (await transmit(app, who, recorded(place))).receipts.map(({ outcome, reason, fields }) => [
        outcome,
        reason,
        fields,
      ])

    // Taken off today: the protocols at the site and the photo of the office
    // arrive with the note, as the device recorded them while it held the job.
    const lately = await placeWithJob()

    expect(await answered(lately)).toEqual([
      ['applied', null, []],
      ['applied', null, []],
      ['applied', null, []],
      ['applied', null, []],
    ])

    // Never what a right keeps from the person: without the right to read
    // files, the photo of the office is one that is not there.
    const withoutFiles = JSON.stringify({
      userId: technician,
      tenantId: north.id,
      roles: [],
      rights: [...permissionsOfRoles(['technician'])].filter(
        (right) => right !== 'attachment.read',
      ),
    })
    const acceptance = recorded(lately)[3]

    expect(
      (await transmit(app, withoutFiles, acceptance ? [acceptance] : [])).receipts.map(
        ({ outcome, reason, fields }) => [outcome, reason, fields],
      ),
    ).toEqual([['conflict', 'record_missing', ['values']]])

    // Taken off longer ago than a closed job stays on a device: out of sight.
    await admin.query(
      'update job_assignments set deleted_at = now() - make_interval(days => $2) where id = $1',
      [lately.assignment, closedJobsStayDays + 1],
    )

    expect(await answered(lately)).toEqual([
      ['conflict', 'record_missing', ['jobId']],
      ['conflict', 'record_missing', ['applianceId']],
      ['conflict', 'record_missing', ['installationId']],
      ['conflict', 'record_missing', ['values']],
    ])

    // A customer restricted on a request for deletion stays out of sight with
    // what hangs on it, the job its person left today as well.
    const restricted = await placeWithJob()

    // As the office does it: the log names whoever restricted.
    const office = await admin.connect()
    let broken = false

    try {
      await office.query('begin')
      await office.query("select set_config('app.user_id', 'test', true)")
      await office.query(
        `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         values ($1, $2, current_date, 'letter', 'restricted', now(), current_date, 'test')`,
        [north.id, restricted.customerId],
      )
      await office.query('commit')
    } catch (error) {
      broken = await office.query('rollback').then(
        () => false,
        () => true,
      )
      throw error
    } finally {
      office.release(broken)
    }

    expect((await answered(restricted))[0]).toEqual(['conflict', 'record_missing', ['jobId']])
  })

  it('opens the customer beside a job only with the right to read customers, however many are restricted', async () => {
    const withoutCustomers = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: [],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    })

    // A member of the business, whom a task falls to.
    await admin.query(
      "insert into auth_users (id, name, email) values ('test', 'Test', 'test@x.de') on conflict do nothing",
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'test', '{office}') on conflict do nothing",
      [north.id],
    )
    await admin.query(
      `insert into jobs (tenant_id, customer_id, kind, status, designation)
       values ($1, $2, 'service', 'active', 'Im Büro gesehen')`,
      [north.id, customerId],
    )

    const task = () =>
      created('tasks', newId(), {
        title: 'Rückruf',
        dueOn: '2026-12-10',
        assigneeUserId: 'test',
        status: 'open',
        customerId,
      })
    const answered = async (who: string) =>
      (await transmit(app, who, [task()])).receipts.map(({ outcome, reason, fields }) => [
        outcome,
        reason,
        fields,
      ])
    const refused = [['conflict', 'record_missing', ['customerId']]]

    expect(await answered(withoutCustomers)).toEqual(refused)

    // Another customer restricted: the answer does not change with it.
    const { rows } = await admin.query<{ id: string }>(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Gesperrt') returning id",
      [north.id],
    )
    const restricting = await admin.connect()
    let broken = false

    try {
      await restricting.query('begin')
      await restricting.query("select set_config('app.user_id', 'test', true)")
      await restricting.query(
        `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         values ($1, $2, current_date, 'letter', 'restricted', now(), current_date, 'test')`,
        [north.id, rows[0]?.id],
      )
      await restricting.query('commit')
    } catch (error) {
      broken = await restricting.query('rollback').then(
        () => false,
        () => true,
      )
      throw error
    } finally {
      restricting.release(broken)
    }

    expect(await answered(withoutCustomers)).toEqual(refused)
    expect(await answered(as(north.id, 'office'))).toEqual([['applied', null, []]])
  })

  // A device without the right to see customers that sends a change to a
  // protocol naming the operator gets the answer it would get for a protocol
  // that is not there, whether or not it guessed the operator, and changes
  // nothing (GHSA-qg23-8ww6-j93h).
  it('answers a change to a protocol naming the operator alike, whatever the device guessed', async () => {
    const wallbox = await installation('Wallbox, geraten')
    const id: string = newId()
    const noCustomers = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
      }),
      'telefon-raten',
    )
    const berg = '{"operator":"Familie Berg"}'
    const lind = '{"operator":"Familie Lind"}'

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
      [id, north.id, wallbox.id, berg],
    )

    const answers = []

    for (const guess of [berg, lind]) {
      answers.push(
        (
          await push(noCustomers, 'telefon-raten', [
            change({
              entity: 'form_records',
              recordId: id,
              baseVersion: 1,
              patches: [{ field: 'values', from: guess, to: guess }],
            }),
          ])
        ).receipts[0],
      )
    }

    answers.push(
      (
        await push(noCustomers, 'telefon-raten', [
          change({ entity: 'form_records', recordId: id, kind: 'delete', baseVersion: 1 }),
        ])
      ).receipts[0],
    )

    expect(answers.map((receipt) => [receipt?.outcome, receipt?.reason])).toEqual([
      ['conflict', 'record_missing'],
      ['conflict', 'record_missing'],
      ['conflict', 'record_missing'],
    ])
    expect(
      (
        await admin.query('select values, version, deleted_at from form_records where id = $1', [
          id,
        ])
      ).rows,
    ).toEqual([{ values: berg, version: 1, deleted_at: null }])
  })

  // What a conflict keeps of the device it sent while the person still had
  // the right to see customers may name the operator: what the device had
  // seen, or what it wanted to write. Once the right is gone and the protocol
  // names nobody any more, the protocol is in sight again, and the conflict
  // still comes without fields and values (GHSA-cf5m-c47g-5jrv).
  it('lists a conflict without what the device sent while it saw the operator, once the right is gone', async () => {
    const wallbox = await installation('Wallbox, Recht entzogen')
    const seenNamed: string = newId()
    const wantedNamed: string = newId()
    const person = (rights: readonly string[]) =>
      onDevice(
        JSON.stringify({ userId: 'test', tenantId: north.id, roles: ['office'], rights }),
        'telefon-recht-entzogen',
      )
    const withCustomers = person([...permissionsOfRoles(['office'])])
    const withoutCustomers = person(
      [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    )
    const empty = '{"operator":""}'
    const berg = JSON.stringify({ operator: 'Familie Berg\nBirkenweg 7, 69214 Eppelheim' })
    const lind = '{"operator":"Familie Lind"}'
    const listed = async (who: string) =>
      Object.fromEntries(
        (
          (await http().get('/sync/conflicts').set('x-test-identity', who).expect(200))
            .body as Record<string, unknown>[]
        )
          .filter((entry) => [seenNamed, wantedNamed].includes(entry['recordId'] as string))
          .map((entry) => [entry['recordId'], entry]),
      )
    const protocol = async (id: string, values: string, meanwhile: string) => {
      await admin.query(
        `insert into form_records
           (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
         values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
        [id, north.id, wallbox.id, values],
      )
      // The office writes it anew meanwhile.
      await admin.query('update form_records set values = $2 where id = $1', [id, meanwhile])
    }

    await protocol(seenNamed, berg, JSON.stringify({ operator: 'Familie Berg, Birkenweg 9' }))
    await protocol(wantedNamed, empty, JSON.stringify({ operator: '', remark: 'neu' }))

    const answer = await push(withCustomers, 'telefon-recht-entzogen', [
      change({
        entity: 'form_records',
        recordId: seenNamed,
        baseVersion: 1,
        patches: [{ field: 'values', from: berg, to: empty }],
      }),
      change({
        entity: 'form_records',
        recordId: wantedNamed,
        baseVersion: 1,
        patches: [{ field: 'values', from: empty, to: lind }],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual(['conflict', 'conflict'])

    // The office takes the operator out, and the person loses the right.
    await admin.query('update form_records set values = $2 where id = $1', [seenNamed, empty])

    const without = await listed(withoutCustomers)

    expect(shownOf(without[seenNamed])).toEqual(nothingShown)
    expect(shownOf(without[wantedNamed])).toEqual(nothingShown)
    expect(JSON.stringify(without)).not.toContain('Familie')
    // With the right, each conflict shows what it keeps.
    expect(await listed(withCustomers)).toMatchObject({
      [seenNamed]: { fields: ['values'], seen: { values: berg }, wanted: { values: empty } },
      [wantedNamed]: { fields: ['values'], seen: { values: empty }, wanted: { values: lind } },
    })
  })

  // A draft that went to another form since its conflict came, one without a
  // field for the customer: what the conflict keeps is measured against every
  // form that takes him, and a change sent to a protocol that is not there
  // keeps what it wanted to write only where that names nobody.
  it('lists a conflict without what the device sent naming the operator, also after the form changed and where there is no protocol', async () => {
    const wallbox = await installation('Wallbox, Formular gewechselt')
    const changedForm: string = newId()
    const nowhere: string = newId()
    const person = (rights: readonly string[]) =>
      onDevice(
        JSON.stringify({ userId: 'test', tenantId: north.id, roles: ['office'], rights }),
        'telefon-formular',
      )
    const withCustomers = person([...permissionsOfRoles(['office'])])
    const withoutCustomers = person(
      [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    )
    const berg = JSON.stringify({ operator: 'Familie Berg' })
    const listed = async (who: string) =>
      Object.fromEntries(
        (
          (await http().get('/sync/conflicts').set('x-test-identity', who).expect(200))
            .body as Record<string, unknown>[]
        )
          .filter((entry) => [changedForm, nowhere].includes(entry['recordId'] as string))
          .map((entry) => [entry['recordId'], entry]),
      )

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
      [changedForm, north.id, wallbox.id, berg],
    )
    await admin.query('update form_records set values = $2 where id = $1', [
      changedForm,
      JSON.stringify({ operator: 'Familie Berg, Birkenweg 9' }),
    ])

    const answer = await push(withCustomers, 'telefon-formular', [
      change({
        entity: 'form_records',
        recordId: changedForm,
        baseVersion: 1,
        patches: [{ field: 'values', from: berg, to: '{"operator":""}' }],
      }),
      change({
        entity: 'form_records',
        recordId: nowhere,
        baseVersion: 1,
        patches: [{ field: 'values', from: null, to: berg }],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual(['conflict', 'conflict'])

    // The draft goes to a form without a field for the customer.
    await admin.query(
      `update form_records set definition_key = 'vde-0100-600', definition_version = 1, values = '{}'
        where id = $1`,
      [changedForm],
    )

    const without = await listed(withoutCustomers)

    expect(shownOf(without[changedForm])).toEqual(nothingShown)
    expect(shownOf(without[nowhere])).toEqual(nothingShown)
    expect(JSON.stringify(without)).not.toContain('Familie')
    expect(await listed(withCustomers)).toMatchObject({
      [changedForm]: { seen: { values: berg } },
      [nowhere]: { wanted: { values: berg } },
    })
  })

  // What a conflict keeps of a protocol of a job, the work of an acceptance
  // with the designation and number of the job, goes out only with the right
  // to see jobs. Without it nothing of a protocol out of sight, since an
  // acceptance hangs on a job whatever its values say, and of one in sight
  // nothing that names a job (GHSA-cf5m-c47g-5jrv).
  it('lists a conflict without what the device sent of a job, once the right to see jobs is gone', async () => {
    const board = await installation('Unterverteilung, Recht auf Aufträge entzogen')
    const nowhereWithJob: string = newId()
    const nowhereHarmless: string = newId()
    const inSightWork: string = newId()
    const inSightJob: string = newId()
    const inSightHarmless: string = newId()
    const nowhereAtBoard: string = newId()
    const person = (rights: readonly string[]) =>
      onDevice(
        JSON.stringify({ userId: 'test', tenantId: north.id, roles: ['office'], rights }),
        'telefon-auftrag',
      )
    const withJobs = person([...permissionsOfRoles(['office'])])
    const withoutJobs = person(
      [...permissionsOfRoles(['office'])].filter((right) => right !== 'job.read'),
    )
    const work = '{"work":"Badsanierung Obergeschoss, Auftrag 2026-117","client":""}'
    const ids = [
      nowhereWithJob,
      nowhereHarmless,
      inSightWork,
      inSightJob,
      inSightHarmless,
      nowhereAtBoard,
    ]
    const listed = async (who: string) =>
      Object.fromEntries(
        (
          (await http().get('/sync/conflicts').set('x-test-identity', who).expect(200))
            .body as Record<string, unknown>[]
        )
          .filter((entry) => ids.includes(entry['recordId'] as string))
          .map((entry) => [entry['recordId'], entry]),
      )

    // Three protocols of the board, each written anew by the office meanwhile.
    for (const id of [inSightWork, inSightJob, inSightHarmless]) {
      await admin.query(
        `insert into form_records
           (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
         values ($1, $2, 'vde-0100-600', 1, $3, '2026-11-02', 'draft', '{"tester":"Paul"}')`,
        [id, north.id, board.id],
      )
      await admin.query('update form_records set values = $2 where id = $1', [
        id,
        '{"tester":"Paula"}',
      ])
    }

    const answer = await push(withJobs, 'telefon-auftrag', [
      change({
        entity: 'form_records',
        recordId: nowhereWithJob,
        baseVersion: 1,
        patches: [
          { field: 'jobId', from: null, to: newId() },
          { field: 'values', from: null, to: work },
        ],
      }),
      change({
        entity: 'form_records',
        recordId: nowhereHarmless,
        baseVersion: 1,
        patches: [{ field: 'values', from: null, to: '{"result":"accepted"}' }],
      }),
      change({
        entity: 'form_records',
        recordId: inSightWork,
        baseVersion: 1,
        patches: [{ field: 'values', from: work, to: '{"tester":"Paul Prüfer"}' }],
      }),
      change({
        entity: 'form_records',
        recordId: inSightJob,
        baseVersion: 1,
        patches: [{ field: 'jobId', from: newId(), to: newId() }],
      }),
      change({
        entity: 'form_records',
        recordId: inSightHarmless,
        baseVersion: 1,
        patches: [{ field: 'values', from: '{"tester":"Paul"}', to: '{"tester":"Paul Prüfer"}' }],
      }),
      // A protocol the device put at the board, which is not there.
      change({
        entity: 'form_records',
        recordId: nowhereAtBoard,
        baseVersion: 1,
        patches: [
          { field: 'installationId', from: null, to: board.id },
          { field: 'values', from: null, to: '{"tester":"Paul"}' },
        ],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual([
      'conflict',
      'conflict',
      'conflict',
      'conflict',
      'conflict',
      'conflict',
    ])

    const without = await listed(withoutJobs)

    for (const id of [nowhereWithJob, nowhereHarmless, inSightWork, inSightJob]) {
      expect(shownOf(without[id])).toEqual(nothingShown)
    }

    expect(without).toMatchObject({
      [nowhereAtBoard]: { wanted: { values: '{"tester":"Paul"}' } },
      [inSightHarmless]: {
        fields: ['values'],
        seen: { values: '{"tester":"Paul"}' },
        wanted: { values: '{"tester":"Paul Prüfer"}' },
      },
    })
    expect(JSON.stringify(without)).not.toContain('Badsanierung')
    // With the right, each conflict shows what it keeps.
    expect(await listed(withJobs)).toMatchObject({
      [nowhereWithJob]: { wanted: { values: work } },
      [nowhereHarmless]: { wanted: { values: '{"result":"accepted"}' } },
      [inSightWork]: { seen: { values: work } },
      [inSightJob]: { fields: ['jobId'] },
      [inSightHarmless]: { seen: { values: '{"tester":"Paul"}' } },
    })
  })

  // Values nested deeper than a stack reaches are measured all the same, and
  // the list of conflicts of whoever sent them still answers.
  it('lists a conflict whose values are nested thousands deep', async () => {
    const id: string = newId()
    const noCustomers = onDevice(
      JSON.stringify({
        userId: 'test',
        tenantId: north.id,
        roles: ['office'],
        rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
      }),
      'telefon-tief',
    )
    const deep = `{"remark":${'['.repeat(6000)}${']'.repeat(6000)}}`

    const answer = await push(noCustomers, 'telefon-tief', [
      change({
        entity: 'form_records',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'values', from: null, to: deep }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('conflict')

    const listed = (
      (await http().get('/sync/conflicts').set('x-test-identity', noCustomers).expect(200))
        .body as Record<string, unknown>[]
    ).filter((entry) => entry['recordId'] === id)

    expect(listed).toHaveLength(1)
  })

  // PostgreSQL parses JSON on its stack and breaks off the whole statement
  // where it is nested deeper than that reaches, `pg_input_is_valid`
  // included. A protocol nested twenty thousand deep, written past the
  // checks of a transmission, neither breaks the pull of whoever may not see
  // customers nor reaches them: the rule counts brackets before it parses.
  it('pulls without the right to see customers past a protocol nested twenty thousand deep', async () => {
    const wallbox = await installation('Wallbox, tief verschachtelt')
    const id: string = newId()
    const noCustomers = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    })
    const deep = `{"operator":"","tester_signature":{"name":"Paul","extra":${'['.repeat(20000)}${']'.repeat(20000)}}}`

    await admin.query(
      `insert into form_records
         (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
       values ($1, $2, 'vde-0100-722', 1, $3, '2026-11-02', 'draft', $4)`,
      [id, north.id, wallbox.id, deep],
    )

    try {
      const pulled = (
        await http().get('/sync?since=0').set('x-test-identity', noCustomers).expect(200)
      ).body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }

      expect(
        (pulled.changes.find((change) => change.entity === 'form_records')?.rows ?? []).map(
          (row) => row['id'],
        ),
      ).not.toContain(id)
    } finally {
      // Past the triggers, as the row came: it would otherwise be in every later pull.
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from form_records where id = '${id}'; commit;`,
      )
    }
  })

  // The rule a conflict is measured by in TypeScript is the one a row is
  // measured by in SQL, value for value.
  it('takes a value to name the customer in TypeScript exactly where SQL takes a row to', async () => {
    const wallbox = await installation('Wallbox, Regel in zwei Sprachen')
    const texts = [
      '{"operator":""}',
      '{"operator":"Familie Berg"}',
      '{"operator":null}',
      '{"operator":0}',
      '{"operator":false}',
      '{"operator":{}}',
      '{"operator":[]}',
      '{"operator":" "}',
      '{"operator_signature":{"path":"M0,0"}}',
      '{"operator_signature":{}}',
      '{"operator_signature":[]}',
      '{"operator_signature":null}',
      '{"operator_signature":"Berg"}',
      '{"operator":"","operator":"Familie Berg"}',
      '{"operator":"Familie Berg","operator":""}',
      '{"other":"Familie Berg"}',
      '{}',
      '[]',
      '"Familie Berg"',
      'null',
      '42',
      'kein JSON',
      '',
      '{"operator":"\\u0000"}',
      // No JSON for PostgreSQL, but for JavaScript, and the operator is empty.
      '{"other":"\\u0000","operator":""}',
      // A key written twice, the last one empty: the text still names him.
      '{"operator":"Familie Berg","\\u006fperator":""}',
      '{"remark":"a","remark":"b"}',
      '{"operator":"","remark":{"a":1,"a":2}}',
      '{ "operator" : "" , "remark" : [ "operator" , "operator" ] }',
      // Half of a pair of surrogates, which PostgreSQL refuses, a whole pair,
      // which it takes, and an escaped backslash before u0000, which is text.
      '{"operator":"","remark":"\\uD800"}',
      '{"operator":"","\\uDC00":"x"}',
      '{"operator":"","remark":"\\uD83D\\uDE00"}',
      '{"operator":"","remark":"\\\\u0000"}',
      // Numbers PostgreSQL refuses and JavaScript reads as infinite or zero,
      // and more brackets than the rules read.
      '{"operator":"","remark":1e1000000}',
      '{"operator":"","remark":-1e1000000}',
      '{"operator":"","remark":1e-1000000}',
      // At the limits of PostgreSQL, beyond those of JavaScript: on either
      // side of the largest weight, of the most digits after the point, also
      // for zero and with digits after the point in the text, and one with
      // more than a thousand digits.
      '{"operator":"","remark":1e309}',
      '{"operator":"","remark":1e-1001}',
      '{"operator":"","remark":1e131071}',
      '{"operator":"","remark":1e131072}',
      '{"operator":"","remark":9999.9e131067}',
      '{"operator":"","remark":0.0001e131074}',
      '{"operator":"","remark":0.0001e131076}',
      '{"operator":"","remark":1e-16383}',
      '{"operator":"","remark":1e-16384}',
      '{"operator":"","remark":1.5e-16382}',
      '{"operator":"","remark":1.5e-16383}',
      '{"operator":"","remark":0e-16383}',
      '{"operator":"","remark":0e-16384}',
      '{"operator":"","remark":-0.0e131072}',
      '{"operator":"","remark":1e1073741823}',
      '{"operator":"","remark":1e1073741824}',
      `{"operator":"","remark":${'7'.repeat(1500)}}`,
      `{"operator":"","remark":${'['.repeat(6000)}${']'.repeat(6000)}}`,
      `{"operator":"","remark":${'['.repeat(4000)}${']'.repeat(4000)}}`,
      // Texts and ids with an e and digits, which are no numbers.
      '{"operator":"","defects":"Sicherung E1234 getauscht"}',
      '{"operator":"","photo":"0e123456-4567-7abc-8def-0123456789ab"}',
      // A key written twice in an inner object, its first value one
      // PostgreSQL refuses, and an exponent in a text, which is only text.
      '{"operator":"","remark":{"a":"Familie Berg\\u0000","a":"ok"}}',
      '{"operator":"","remark":{"a":1e1000000,"a":1}}',
      '{"operator":"","remark":"Prüfgerät E2026"}',
    ]
    const rows = texts.flatMap((values) =>
      ['vde-0100-722', 'vde-0100-600'].map((key) => ({ id: newId(), key, values })),
    )

    for (const row of rows) {
      await admin.query(
        `insert into form_records
           (id, tenant_id, definition_key, definition_version, installation_id, performed_on, status, values)
         values ($1, $2, $3, 1, $4, '2026-11-02', 'draft', $5)`,
        [row.id, north.id, row.key, wallbox.id, row.values],
      )
    }

    const readable = readableFormRecords({
      userId: 'test',
      tenantId: north.id,
      roles: ['office'],
      rights: [...permissionsOfRoles(['office'])].filter((right) => right !== 'customer.read'),
    } as never)
    const shown = new Set(
      (
        await database.forTenant({ tenantId: north.id, userId: 'test' } as never, (tx) =>
          tx
            .select({ id: formRecords.id })
            .from(formRecords)
            .where(and(inArray(formRecords.id, rows.map((row) => row.id) as never[]), readable)),
        )
      ).map((row) => row.id as string),
    )

    expect(
      rows
        .filter((row) => valuesNameTheCustomer(row.key, 1, row.values) === shown.has(row.id))
        .map((row) => `${row.key}: ${row.values}`),
    ).toEqual([])
    expect(shown.size).toBeGreaterThan(0)
    expect(shown.size).toBeLessThan(rows.length)

    // A key written twice names him, whatever the last one says.
    const twice = rows.find((row) => row.key === 'vde-0100-722' && row.values.includes('u006f'))

    expect(twice).toBeDefined()
    expect(shown.has(twice?.id ?? '')).toBe(false)
  })

  it('sees a record that was deleted, which is why it is only marked', async () => {
    const board = await installation('Wird gelöscht')

    const before = await http().get('/sync').set('x-test-identity', technician()).expect(200)
    const cursor = (before.body as { cursor: number }).cursor

    await http().delete(`/installations/${board.id}`).set('x-test-identity', office()).expect(200)

    const after = await http()
      .get(`/sync?since=${cursor}`)
      .set('x-test-identity', technician())
      .expect(200)

    const installations = (
      after.body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
    ).changes.find((entry) => entry.entity === 'installations')
    const deleted = installations?.rows.find((row) => row['id'] === board.id)

    // Without this the record would simply stop appearing, and a device that
    // was offline would keep it on its screen forever.
    expect(deleted).toBeDefined()
    expect(deleted?.['deletedAt']).not.toBeNull()

    // And it is out of the ordinary list at the same time.
    const listed = await http().get('/installations').set('x-test-identity', office()).expect(200)
    expect((listed.body as { id: string }[]).some((entry) => entry.id === board.id)).toBe(false)
  })

  it('sees one a device deleted through its outbox, for the same reason', async () => {
    const board = await installation('Vom Gerät gelöscht')

    const before = await http().get('/sync').set('x-test-identity', technician()).expect(200)
    const cursor = (before.body as { cursor: number }).cursor

    const answer = await push(technician(), 'telefon-anna', [
      change({ recordId: board.id, kind: 'delete', baseVersion: board.version }),
    ])
    expect(answer.receipts[0]?.outcome).toBe('applied')

    const after = await http()
      .get(`/sync?since=${cursor}`)
      .set('x-test-identity', technician())
      .expect(200)

    const rows = (
      after.body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
    ).changes.find((entry) => entry.entity === 'installations')?.rows
    const gone = rows?.find((row) => row['id'] === board.id)

    // The path that matters most: a technician deletes something on a phone.
    // Removing the row here would be the one place where the deletion never
    // reaches the other device, because there would be nothing left to send.
    expect(gone).toBeDefined()
    expect(gone?.['deletedAt']).not.toBeNull()
  })

  it('moves its cursor forward and does not hand the same change out twice', async () => {
    const first = await http().get('/sync').set('x-test-identity', technician()).expect(200)
    const cursor = (first.body as { cursor: number }).cursor

    const quiet = await http()
      .get(`/sync?since=${cursor}`)
      .set('x-test-identity', technician())
      .expect(200)
    expect((quiet.body as { changes: unknown[] }).changes).toEqual([])

    await installation('Nach dem Stand')

    const next = await http()
      .get(`/sync?since=${cursor}`)
      .set('x-test-identity', technician())
      .expect(200)
    const changes = next.body as {
      changes: { entity: string }[]
      cursor: number
      hasMore: boolean
    }

    expect(changes.changes.map((entry) => entry.entity)).toContain('installations')
    expect(changes.cursor).toBeGreaterThan(cursor)
    // Nothing ran into the limit, so the cursor is the highest there is and
    // the device has everything.
    expect(changes.hasMore).toBe(false)
  })

  it('leaves nothing behind when one entity has more waiting than fits', async () => {
    const start = await http().get('/sync').set('x-test-identity', technician()).expect(200)
    const from = (start.body as { cursor: number }).cursor

    const boards = [
      await installation('Verteilung eins'),
      await installation('Verteilung zwei'),
      await installation('Verteilung drei'),
    ]

    // One change on another entity, made last, so it carries the highest
    // sequence number of the lot. That is the whole setup: the limit bites on
    // `installations`, and the number that looked like a safe cursor comes
    // from somewhere else entirely.
    await http()
      .post('/customers')
      .set('x-test-identity', office())
      .send({ kind: 'business', name: 'Zuletzt angelegt' })
      .expect(201)

    const pull = (since: number) =>
      database.forTenant({ userId: 'test', tenantId: north.id }, (tx) => changesSince(tx, since, 2))

    const first = await pull(from)
    const second = await pull(first.cursor)

    const seen = new Set(
      [...first.changes, ...second.changes]
        .filter((entry) => entry.entity === 'installations')
        .flatMap((entry) => entry.rows.map((row) => String(row['id']))),
    )

    // The third one is what used to fall out of the window, and it would never
    // come back: no error, no hint, and it hits exactly the device that was
    // away for a long time. This is the assertion that matters, so it comes
    // before the flag.
    for (const board of boards) {
      expect(seen.has(board.id)).toBe(true)
    }

    // Two of the three fit, so the cursor stops at the second one rather than
    // at the customer, and the answer says to come back.
    expect(first.hasMore).toBe(true)
    expect(second.hasMore).toBe(false)
  })

  /**
   * The totals an issued document froze (#1035) reach the device as the text
   * of their JSON, the form every value of JSON travels in and the one the
   * screens read; as an object they would be refused there.
   */
  it('hands the totals an issued document froze as the text of their JSON', async () => {
    const draft = await issuableDraft(app, office(), customerId)

    await http().post(`/documents/${draft}/issue`).set('x-test-identity', office()).expect(201)

    const { rows } = await admin.query<{ totals: unknown }>(
      "select content -> 'totals' as totals from document_snapshots where document_id = $1",
      [draft],
    )
    let cursor = 0
    let found: Record<string, unknown> | undefined

    for (let page = 0; page < 50 && !found; page += 1) {
      const answer = (
        await http()
          .get(`/sync?since=${String(cursor)}`)
          .set('x-test-identity', office())
      ).body as {
        changes: { entity: string; rows: Record<string, unknown>[] }[]
        cursor: number
        hasMore: boolean
      }

      found = answer.changes
        .find((change) => change.entity === 'documents')
        ?.rows.find((row) => row['id'] === draft)
      cursor = answer.cursor

      if (!answer.hasMore) {
        break
      }
    }

    expect(typeof found?.['issuedTotals']).toBe('string')
    expect(JSON.parse(String(found?.['issuedTotals']))).toEqual(rows[0]?.totals)
  })
})

describe('a conflict', () => {
  it('stays on the list until somebody says it is decided', async () => {
    const board = await installation('Zu entscheiden')

    await push(technician(), 'telefon-anna', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: board.designation, to: 'Anna' }],
      }),
    ])
    await push(technician(), 'telefon-bernd', [
      change({
        recordId: board.id,
        baseVersion: board.version,
        patches: [{ field: 'designation', from: board.designation, to: 'Bernd' }],
      }),
    ])

    // The second phone's change is the one that conflicts, and its device decides.
    const bernd = onDevice(technician(), 'telefon-bernd')
    const listed = await http().get('/sync/conflicts').set('x-test-identity', bernd).expect(200)
    const mine = (listed.body as { id: string; recordId: string }[]).find(
      (entry) => entry.recordId === board.id,
    )
    if (!mine) {
      throw new Error('Kein Konflikt zum Entscheiden')
    }

    await http()
      .post(`/sync/conflicts/${mine.id}/resolve`)
      .set('x-test-identity', bernd)
      .expect(201)

    const left = await http().get('/sync/conflicts').set('x-test-identity', bernd).expect(200)
    expect((left.body as { id: string }[]).some((entry) => entry.id === mine.id)).toBe(false)

    // And not twice. A conflict that could be closed again and again would let
    // a list quietly disagree with itself about how much is still open.
    await http()
      .post(`/sync/conflicts/${mine.id}/resolve`)
      .set('x-test-identity', bernd)
      .expect(404)
  })
})

/**
 * The positions of a document, over the queue. The rule that matters is not on
 * the line at all: whether it may be touched follows from the status of the
 * document it hangs on, which is the case `gateFrom` exists for.
 */
describe('a document line from a device', () => {
  async function draftDocument() {
    const created = await http()
      .post('/documents')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'final_invoice', documentDate: '2026-09-20' })
      .expect(201)

    return created.body as { id: string }
  }

  function linePatches(over: Record<string, string | number> = {}) {
    const values: Record<string, string | number> = {
      position: 1,
      designation: 'Montage vor Ort',
      quantityMilli: 2000,
      unit: 'hour',
      unitPriceCents: 5000,
      ...over,
    }

    return Object.entries(values).map(([field, to]) => ({ field, from: null, to }))
  }

  it('lands while the document is a draft', async () => {
    const document = await draftDocument()
    const lineId = newId<'document-line'>()

    const answer = await push(technician(), 'tablet-1', [
      change({
        entity: 'document_lines',
        recordId: lineId,
        kind: 'create',
        patches: [...linePatches(), { field: 'documentId', from: null, to: document.id }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')

    // And the server worked the total out itself: 2 hours at 50.00 euros.
    const lines = await http()
      .get(`/documents/${document.id}/lines`)
      .set('x-test-identity', office())
      .expect(200)
    expect((lines.body as { netCents: number }[])[0]?.netCents).toBe(10000)
  })

  it('divides by the price unit it sends, and is for one unit without one (#456)', async () => {
    const document = await draftDocument()
    const perHundred = newId<'document-line'>()
    const plain = newId<'document-line'>()

    const answer = await push(technician(), 'tablet-1', [
      change({
        entity: 'document_lines',
        recordId: perHundred,
        kind: 'create',
        patches: [
          ...linePatches({
            quantityMilli: 300_000,
            unit: 'piece',
            unitPriceCents: 350,
            priceBase: 100,
          }),
          { field: 'documentId', from: null, to: document.id },
        ],
      }),
      // What a device of a version before #456 sends: no price unit at all.
      change({
        entity: 'document_lines',
        recordId: plain,
        kind: 'create',
        patches: [
          ...linePatches({ position: 2 }),
          { field: 'documentId', from: null, to: document.id },
        ],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual(['applied', 'applied'])

    const lines = await http()
      .get(`/documents/${document.id}/lines`)
      .set('x-test-identity', office())
      .expect(200)

    expect(
      (lines.body as { id: string; priceBase: number; netCents: number }[]).map((line) => [
        line.id,
        line.priceBase,
        line.netCents,
      ]),
    ).toEqual([
      [perHundred, 100, 1050],
      [plain, 1, 10000],
    ])
  })

  it('refuses the whole transfer for a price unit no form lets through (#456)', async () => {
    const document = await draftDocument()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'tablet-1',
        operations: [
          change({
            entity: 'document_lines',
            recordId: newId<'document-line'>(),
            kind: 'create',
            patches: [
              ...linePatches({ priceBase: 50 }),
              { field: 'documentId', from: null, to: document.id },
            ],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toContain('Ein Preis gilt je 1, 10, 100 oder 1000 Einheiten.')
  })

  it('refuses a lump sum per 100 from a device as well (#456)', async () => {
    const document = await draftDocument()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'tablet-1',
        operations: [
          change({
            entity: 'document_lines',
            recordId: newId<'document-line'>(),
            kind: 'create',
            patches: [
              ...linePatches({ unit: 'flat_rate', quantityMilli: 1000, priceBase: 100 }),
              { field: 'documentId', from: null, to: document.id },
            ],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toContain('Eine Pauschale hat keine Preiseinheit.')
  })

  it('is refused once the document is issued, with the reason the document gets', async () => {
    // One line already on it, because an invoice without one is not issued.
    const document = { id: await issuableDraft(app, office(), customerId) }
    await http()
      .post(`/documents/${document.id}/issue`)
      .set('x-test-identity', office())
      .expect(201)

    const answer = await push(technician(), 'tablet-1', [
      change({
        entity: 'document_lines',
        recordId: newId<'document-line'>(),
        kind: 'create',
        patches: [...linePatches(), { field: 'documentId', from: null, to: document.id }],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'record_is_fixed',
    })
  })

  /**
   * The other half of the same rule. `netCents` is the server's, because a
   * client that rounded differently would put an amount in the books that does
   * not follow from the two numbers printed beside it.
   */
  it('cannot set the line total itself', async () => {
    const document = await draftDocument()

    const answer = await push(technician(), 'tablet-1', [
      change({
        entity: 'document_lines',
        recordId: newId<'document-line'>(),
        kind: 'create',
        patches: [
          ...linePatches(),
          { field: 'documentId', from: null, to: document.id },
          { field: 'netCents', from: null, to: 1 },
        ],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
    })
  })

  it('is refused when the document it names is not there', async () => {
    const answer = await push(technician(), 'tablet-1', [
      change({
        entity: 'document_lines',
        recordId: newId<'document-line'>(),
        kind: 'create',
        patches: [...linePatches(), { field: 'documentId', from: null, to: newId<'document'>() }],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'record_missing',
    })
  })
})

describe('the rights the queue asks for', () => {
  /**
   * Asked of the policy list rather than kept beside it. `document_lines` was
   * added to the policies and forgotten here, and the failure was a 400 on
   * every transmission carrying a position: well formed, allowed, and refused
   * as an unknown kind of record. A list that has to be remembered twice is a
   * list that is wrong once.
   */
  it('cover every entity a device may send', () => {
    const without = syncEntities.filter((entity) => permissionFor(entity, 'create') === null)

    expect(without).toEqual([])
  })

  it('ask for writing, not for reading', () => {
    for (const entity of syncEntities) {
      expect(permissionFor(entity, 'update')).toMatch(/\.(write|create)$/)
    }
  })

  it('ask a change to a job for the narrowest right that covers it (#128)', () => {
    const finished = [{ field: 'status', from: 'active', to: 'completed' }]
    const renamed = [{ field: 'designation', from: 'Zählerschrank', to: 'Wallbox' }]

    expect(permissionFor('jobs', 'update', finished)).toBe('job.progress')
    expect(permissionFor('jobs', 'update', [...finished, ...renamed])).toBe('job.write')
    expect(permissionFor('jobs', 'create', finished)).toBe('job.write')
    expect(permissionFor('jobs', 'delete')).toBe('job.write')
  })
})

/**
 * What the site reports about a job (#128). The site app offered "Auftrag
 * abschließen" and "Notiz schreiben" from the start, and a technician's
 * device had both refused, because either one needed `job.write`. Since then
 * a technician may report and still may not decide what the job is, and
 * since #220 what happened is a note of its own rather than the description.
 */
describe('the progress of a job from the site', () => {
  async function aJob() {
    const job = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Zählerschrank tauschen' })
      .expect(201)

    return job.body as { id: string; version: number; status: string }
  }

  async function row(id: string) {
    const { rows } = await admin.query<{
      status: string
      description: string | null
      designation: string
    }>('select status, description, designation from jobs where id = $1', [id])

    return rows[0]
  }

  it('is a finished job, sent by a technician', async () => {
    const job = await aJob()

    const answer = await push(technician(), 'telefon-anna', [
      change({
        entity: 'jobs',
        recordId: job.id,
        baseVersion: job.version,
        patches: [{ field: 'status', from: job.status, to: 'completed' }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')
    expect(await row(job.id)).toMatchObject({ status: 'completed' })
  })

  it('does not write over what the office put down as the job (#220)', async () => {
    const job = await aJob()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            entity: 'jobs',
            recordId: job.id,
            baseVersion: job.version,
            patches: [
              { field: 'status', from: job.status, to: 'completed' },
              { field: 'description', from: null, to: 'Zählerschrank getauscht.' },
            ],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(missingPermission('job.write'))
    expect(await row(job.id)).toMatchObject({ status: job.status, description: null })
  })

  it('does not rename a job, not even alongside finishing it', async () => {
    const job = await aJob()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            entity: 'jobs',
            recordId: job.id,
            baseVersion: job.version,
            patches: [
              { field: 'status', from: job.status, to: 'completed' },
              { field: 'designation', from: 'Zählerschrank tauschen', to: 'Wallbox' },
            ],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(missingPermission('job.write'))
    expect(await row(job.id)).toMatchObject({
      status: job.status,
      designation: 'Zählerschrank tauschen',
    })
  })

  it('does not cancel a job, which is a decision about the order', async () => {
    const job = await aJob()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          change({
            entity: 'jobs',
            recordId: job.id,
            baseVersion: job.version,
            patches: [{ field: 'status', from: job.status, to: 'cancelled' }],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(missingPermission('job.write'))
  })

  async function aCancelledJob() {
    const job = await aJob()
    const cancelled = await push(office(), 'rechner-zentrale', [
      change({
        entity: 'jobs',
        recordId: job.id,
        baseVersion: job.version,
        patches: [{ field: 'status', from: job.status, to: 'cancelled' }],
      }),
    ])
    expect(cancelled.receipts[0]?.outcome).toBe('applied')

    const { rows } = await admin.query<{ version: number }>(
      'select version from jobs where id = $1',
      [job.id],
    )

    return { id: job.id, version: rows[0]?.version ?? 0 }
  }

  /**
   * The right was asked on the status a change sets, and a cancelled job set
   * to completed or active looked like progress: a technician took up again
   * what the office had called off. Whether a job may leave its status is now
   * asked of the stored row.
   */
  it.each(['completed', 'active'])(
    'does not take a cancelled job up again as %s, which is the office’s to decide',
    async (to) => {
      const job = await aCancelledJob()

      const answer = await push(technician(), 'telefon-anna', [
        change({
          entity: 'jobs',
          recordId: job.id,
          baseVersion: job.version,
          patches: [{ field: 'status', from: 'cancelled', to }],
        }),
      ])

      expect(answer.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'record_is_fixed' })
      expect(await row(job.id)).toMatchObject({ status: 'cancelled' })
    },
  )

  it('lets the office take a cancelled job up again', async () => {
    const job = await aCancelledJob()

    const answer = await push(office(), 'rechner-zentrale', [
      change({
        entity: 'jobs',
        recordId: job.id,
        baseVersion: job.version,
        patches: [{ field: 'status', from: 'cancelled', to: 'active' }],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')
    expect(await row(job.id)).toMatchObject({ status: 'active' })
  })

  it('does not create a job either; the office takes the order', async () => {
    const send = (kind: string, expected: number) =>
      http()
        .post('/sync')
        .set('x-test-identity', technician())
        .send({
          deviceId: 'telefon-anna',
          operations: [
            change({
              entity: 'jobs',
              recordId: newId<'job'>(),
              kind: 'create',
              patches: [
                { field: 'customerId', from: null, to: customerId },
                { field: 'kind', from: null, to: kind },
                { field: 'designation', from: null, to: 'Notdienst' },
              ],
            }),
          ],
        })
        .expect(expected)

    const project = await send('project', 400)

    expect(project.body.message).toBe(missingPermission('job.write'))

    // A service call only while on call, with the moment of the call (#293).
    const service = await send('service', 201)

    expect(service.body.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'record_is_fixed',
    })
  })
})

/**
 * A note from the site (#220): what happened, written by whoever was there,
 * an entry of its own beside the job and never the job's description.
 */
describe('a note from the site', () => {
  async function aJob() {
    const job = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Treppenhauslicht' })
      .expect(201)

    return job.body as { id: string }
  }

  function writing(recordId: string, values: Record<string, string>) {
    return change({
      entity: 'job_notes',
      recordId,
      kind: 'create',
      patches: Object.entries(values).map(([field, to]) => ({ field, from: null, to })),
    })
  }

  async function note(id: string) {
    const { rows } = await admin.query<{
      job_id: string
      text: string
      written_at: Date
      created_by: string | null
    }>('select job_id, text, written_at, created_by from job_notes where id = $1', [id])

    return rows[0]
  }

  it('is written by the technician on the job, with the moment of the device and the author of the request', async () => {
    const job = await aJob()
    const id = newId<'job-note'>()

    const answer = await push(technician(), 'telefon-anna', [
      writing(id, {
        jobId: job.id,
        text: 'Bewegungsmelder EG getauscht, die Leuchte im 2. OG flackert noch.',
        writtenAt: '2026-09-25T08:42:00.000Z',
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')
    expect(await note(id)).toEqual({
      job_id: job.id,
      text: 'Bewegungsmelder EG getauscht, die Leuchte im 2. OG flackert noch.',
      written_at: new Date('2026-09-25T08:42:00.000Z'),
      // Whoever sent it, from the request; the device names nobody.
      created_by: 'test',
    })
  })

  it('stays as it was written', async () => {
    const job = await aJob()
    const id = newId<'job-note'>()

    await push(technician(), 'telefon-anna', [
      writing(id, {
        jobId: job.id,
        text: 'Zugang über den Hof.',
        writtenAt: new Date().toISOString(),
      }),
    ])

    // Sent by the office, which may change a job: a note it may not change either.
    const answer = await push(office(), 'office-computer', [
      change({
        entity: 'job_notes',
        recordId: id,
        baseVersion: 1,
        patches: [{ field: 'text', from: 'Zugang über den Hof.', to: 'Anders.' }],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'online_only' })
    expect((await note(id))?.text).toBe('Zugang über den Hof.')
    // Nor behind the policy: the database grants reading and inserting.
    await expect(
      database.forTenant({ tenantId: north.id, userId: 'test' }, (tx) =>
        tx.execute(sql`update job_notes set text = 'Anders.' where id = ${id}`),
      ),
    ).rejects.toThrow()
  })

  it('says something', async () => {
    const job = await aJob()

    const refused = await http()
      .post('/sync')
      .set('x-test-identity', technician())
      .send({
        deviceId: 'telefon-anna',
        operations: [
          writing(newId<'job-note'>(), {
            jobId: job.id,
            text: '   ',
            writtenAt: new Date().toISOString(),
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe('Eine Notiz braucht einen Text.')
  })
})

/**
 * A transmission refused as a whole still says which operation it was refused
 * over (#120). An entry already queued on a device cannot be corrected there,
 * and without the name the device could only send the same stack again, for
 * ever, and pulled nothing in the meantime.
 */
describe('a transmission refused over one operation', () => {
  it('names it for a mistake of the client, and still lands nothing', async () => {
    const waiting = created('sites', newId<'site'>(), { customerId, designation: 'Wartet mit' })
    const doubled = created('contacts', newId<'contact'>(), {
      customerId,
      siteId,
      familyName: 'Doppelt',
    })

    const refused = await transmit(app, office(), [waiting, doubled], 400)

    expect(refused.message).toBe(contactParentText.several)
    expect(refused.operationId).toBe(doubled.id)

    // Refused as a whole, as before: the site in front of it waits with it
    // and goes out once the device has let the contact go.
    const { rows } = await admin.query('select id from sites where id = $1', [waiting.recordId])
    expect(rows).toEqual([])
  })

  it('names it for a right the person no longer has', async () => {
    const site = created('sites', newId<'site'>(), { customerId, designation: 'Ohne Recht' })

    const refused = await transmit(app, technician(), [site], 400)

    expect(refused.message).toBe(
      'Objekte bearbeiten darf dieser Zugang nicht. Der Inhaber vergibt die Rollen unter „Zugänge“.',
    )
    expect(refused.operationId).toBe(site.id)
  })

  it('names it for a check in the database that nothing asked before', async () => {
    // A customer without a name. The column is `not null`, and no check of the
    // sync asks, like every column a form cannot leave empty. Should one ever
    // get through, the device can at least let it go.
    const nameless = created('customers', newId<'customer'>(), { kind: 'private' })

    const refused = await transmit(app, office(), [nameless], 400)

    expect(refused.message).toBe('Die Angaben passen nicht zum Datenmodell.')
    expect(refused.operationId).toBe(nameless.id)
  })
})

/**
 * The number of a job (#145). Drawn from the job number range when the job is
 * created, the same way whichever way it arrives: over the route from the
 * office or out of an outbox, with or without a network.
 */
describe('the number of a job', () => {
  function counterOf(number: string | null): number {
    const match = /^AU-\d{4}-(\d{4})$/.exec(number ?? '')

    if (!match?.[1]) {
      throw new Error(`No job number: ${String(number)}`)
    }

    return Number(match[1])
  }

  async function numberOf(id: string) {
    const { rows } = await admin.query<{ number: string | null }>(
      'select number from jobs where id = $1',
      [id],
    )

    return rows[0]?.number ?? null
  }

  it('is drawn when a job is created, over the route and out of an outbox, one after the other', async () => {
    const routed = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Wallbox setzen' })
      .expect(201)
    const queued = newId<'job'>()

    const answer = await push(office(), 'office-computer', [
      change({
        entity: 'jobs',
        recordId: queued,
        kind: 'create',
        patches: [
          { field: 'customerId', from: null, to: customerId },
          { field: 'kind', from: null, to: 'project' },
          { field: 'designation', from: null, to: 'Photovoltaik auf dem Carport' },
        ],
      }),
    ])

    expect(answer.receipts[0]?.outcome).toBe('applied')

    const first = counterOf((routed.body as { number: string | null }).number)

    expect(counterOf(await numberOf(queued))).toBe(first + 1)
  })

  it('is not taken from a device, which could hand out one the range never gave', async () => {
    const queued = newId<'job'>()

    const answer = await push(office(), 'office-computer', [
      change({
        entity: 'jobs',
        recordId: queued,
        kind: 'create',
        patches: [
          { field: 'customerId', from: null, to: customerId },
          { field: 'kind', from: null, to: 'service' },
          { field: 'designation', from: null, to: 'Nummer vom Gerät' },
          { field: 'number', from: null, to: 'AU-1999-0001' },
        ],
      }),
    ])

    expect(answer.receipts[0]).toMatchObject({ outcome: 'conflict', reason: 'set_by_server' })
    expect(await numberOf(queued)).toBeNull()
  })

  it('is not changed over the route either', async () => {
    const created = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Zähler tauschen' })
      .expect(201)
    const { id, number } = created.body as { id: string; number: string }

    await http()
      .patch(`/jobs/${id}`)
      .set('x-test-identity', office())
      .send({ number: 'AU-1999-0001', designation: 'Zähler tauschen, zwei Stück' })
      .expect(200)

    expect(await numberOf(id)).toBe(number)
  })
})

/**
 * The country of an address from a device (#144). A customer and a site may
 * be created without a network, so the country is asked here and not only in
 * the database, where a wrong one would take the whole transmission down.
 */
describe('the country of an address from a device', () => {
  async function countryOf(id: string) {
    const { rows } = await admin.query<{ country: string }>(
      'select country from customers where id = $1',
      [id],
    )

    return rows[0]?.country
  }

  it('is a code of two capital letters, and Germany when the device sends none', async () => {
    const abroad = newId<'customer'>()
    const home = newId<'customer'>()

    const answer = await push(office(), 'office-computer', [
      change({
        entity: 'customers',
        recordId: abroad,
        kind: 'create',
        patches: [
          { field: 'kind', from: null, to: 'private' },
          { field: 'name', from: null, to: 'Familie Gruber' },
          { field: 'country', from: null, to: 'AT' },
        ],
      }),
      change({
        entity: 'customers',
        recordId: home,
        kind: 'create',
        patches: [
          { field: 'kind', from: null, to: 'private' },
          { field: 'name', from: null, to: 'Familie Berg' },
        ],
      }),
    ])

    expect(answer.receipts.map((receipt) => receipt.outcome)).toEqual(['applied', 'applied'])
    expect(await countryOf(abroad)).toBe('AT')
    expect(await countryOf(home)).toBe('DE')
  })

  it('is refused in any other shape, with the sentence the form would say', async () => {
    const refused = await http()
      .post('/sync')
      .set('x-test-identity', office())
      .send({
        deviceId: 'office-computer',
        operations: [
          change({
            entity: 'customers',
            recordId: newId<'customer'>(),
            kind: 'create',
            patches: [
              { field: 'kind', from: null, to: 'private' },
              { field: 'name', from: null, to: 'Familie Huber' },
              { field: 'country', from: null, to: 'Österreich' },
            ],
          }),
        ],
      })
      .expect(400)

    expect(refused.body.message).toBe(
      'Das Land steht als Ländercode aus zwei Großbuchstaben da, etwa DE.',
    )
  })

  it('is held to that by the database for every other way in', async () => {
    const refused = await http()
      .patch(`/customers/${customerId}`)
      .set('x-test-identity', office())
      .send({ country: 'at' })
      .expect(400)

    expect(refused.body.message).toBe('Die Angaben passen nicht zum Datenmodell.')
    expect(await countryOf(customerId)).toBe('DE')

    await http()
      .patch(`/sites/${siteId}`)
      .set('x-test-identity', office())
      .send({ country: 'Deutschland' })
      .expect(400)
  })
})

describe('a text sent through the sync', () => {
  it('is held to the length of the foundation, the values of a form to the length of their check', async () => {
    const long = created('customers', newId<'customer'>(), {
      kind: 'private',
      name: 'x'.repeat(longestSyncText + 1),
    })
    const refused = await transmit(app, office(), [long], 400)

    expect(refused.operationId).toBe(long.id)
    expect(refused.message).toMatch(/länger als 100\.000 Zeichen/)
    expect(syncRoutes(null).longerTexts).toEqual({
      documents: { fieldValues: longestFormValues },
      form_records: { values: longestFormValues },
    })
  })
})
