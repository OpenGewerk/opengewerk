import {
  coreDeadlineKinds,
  type DeadlineKind,
  deadlineRegistry,
  type DocumentId,
  type TenantId,
} from '@opengewerk/domain'
import { Database, type MailTransport, newId, type OutgoingMail } from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { aMailServer, testKey } from '@opengewerk/platform-server/testing'

import { deadlines, jobs, mailOutbox, tasks } from '../database/schema/index.js'
import {
  applicationDatabaseUrl,
  connect,
  outboxInsertWaits,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { whileWaiting } from '../database/test-locks.js'
import { runMailCycle } from '../mail/worker.js'
import { deadlineDue, dueDeadlines } from '../notifications/notify.js'
import { type DeadlineJob, type DeadlineRow, runDeadlineCycle, runDeadlinesOf } from './engine.js'
import { deadlineKinds } from './registry.js'
import { deadlineSourceQueries } from './sources.js'

/**
 * The deadline engine of #283, run against a database.
 *
 * What it has to hold, from the acceptance of the issue: a deadline comes out
 * of its source with kind, source, due day, lead and person; when its lead
 * comes, its actions happen once, also after an instance that was down; it
 * follows its source, and one whose source is done or gone no longer fires;
 * the follow-up of an open quote makes a task; and a deadline stays in the
 * business it came from.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId

const people = {
  olga: { name: 'Olga Inhaberin', tenant: north, roles: ['owner'] },
  britta: { name: 'Britta Büro', tenant: north, roles: ['office'] },
  max: { name: 'Max Monteur', tenant: north, roles: ['technician'] },
  susi: { name: 'Susi Süd', tenant: south, roles: ['owner'] },
} as const

/**
 * The quote goes out on the 10th; its follow-up falls due fourteen days
 * later. Years ahead, like the mail tests, because a message gets its time
 * of the next attempt from the database, which runs on the real clock.
 */
const issued = new Date('2037-09-10T08:00:00Z')
const before = new Date('2037-09-12T08:00:00Z')
const dueDay = new Date('2037-09-24T07:00:00Z')

let admin: Pool
let database: Database
let customers: Record<TenantId, string>

function engine(over: Partial<DeadlineJob> = {}): DeadlineJob {
  return { database, ...over }
}

async function aQuote(
  over: {
    tenant?: TenantId
    number?: string
    issuedBy?: string | null
    issuedAt?: Date
    site?: string
    customer?: string
  } = {},
): Promise<DocumentId> {
  const tenant = over.tenant ?? north
  const id = newId<'document'>() as DocumentId

  await admin.query(
    `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at, issued_by, subject, site_id)
     values ($1, $2, $3, 'quote', 'issued', $4, $5, $6, $7, 'Wallbox in der Garage', $8)`,
    [
      id,
      tenant,
      over.customer ?? customers[tenant],
      over.number ?? 'A-2037-0001',
      (over.issuedAt ?? issued).toISOString().slice(0, 10),
      over.issuedAt ?? issued,
      over.issuedBy === undefined ? 'britta' : over.issuedBy,
      over.site ?? null,
    ],
  )

  return id
}

/** A draft order confirmation after the quote: somebody is on it. */
async function follow(quote: DocumentId, tenant: TenantId = north): Promise<string> {
  const id = newId<'document'>()

  await admin.query(
    `insert into documents (id, tenant_id, customer_id, kind, status, document_date, predecessor_document_id, subject)
     values ($1, $2, $3, 'order_confirmation', 'draft', '2037-09-15', $4, 'Auftragsbestätigung')`,
    [id, tenant, customers[tenant], quote],
  )

  return id
}

async function kept(tenant: TenantId = north): Promise<DeadlineRow[]> {
  return database.forTenant({ tenantId: tenant }, (tx) => tx.select().from(deadlines))
}

async function only(tenant: TenantId = north): Promise<DeadlineRow> {
  const rows = await kept(tenant)

  expect(rows).toHaveLength(1)

  return rows[0] as DeadlineRow
}

async function tasksOf(tenant: TenantId = north) {
  return database.forTenant({ tenantId: tenant }, (tx) => tx.select().from(tasks))
}

/** Ends a session of a test, rolled back, and drops it from the pool where that fails. */
async function ended(client: PoolClient): Promise<void> {
  let broken = false

  await client.query('rollback').catch(() => {
    broken = true
  })
  client.release(broken)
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
  // Who answers for a deadline in the end is whoever leads the business, and
  // that is read from the roles it has.
  await shipRoles(admin, north, south)

  for (const [userId, person] of Object.entries(people)) {
    await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
      userId,
      person.name,
      `${userId}@example.de`,
    ])
    await admin.query('insert into memberships (tenant_id, user_id, roles) values ($1, $2, $3)', [
      person.tenant,
      userId,
      [...person.roles],
    ])
  }

  customers = {} as Record<TenantId, string>

  for (const tenant of [north, south]) {
    const id = newId<'customer'>()

    await admin.query(
      `insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')`,
      [id, tenant],
    )
    customers[tenant] = id
  }

  database = Database.connect(applicationDatabaseUrl())
})

beforeEach(async () => {
  // Past every rule that keeps a row, as the superuser.
  await admin.query('delete from mail_outbox')
  await admin.query('delete from deadlines')
  await admin.query('delete from deadline_settings')
  await admin.query('delete from tasks')
  await admin.query('delete from jobs')
  // An issued document is never deleted, not even by the superuser: the
  // trigger of 0002 holds it. Between two tests it goes all the same, with
  // the triggers off for exactly this one transaction.
  await admin.query(
    'begin; set local session_replication_role = replica; delete from documents; commit;',
  )
  await admin.query('update memberships set blocked_at = null')
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

describe('the kinds of this instance', () => {
  it('are the core kinds and the recurring inspection of the package Elektro', () => {
    // The first kind of a trade comes with the recurring inspection of
    // Elektro (#301), from its package, the test of an appliance with #303,
    // the entry in an installer directory with #306; the core names none (ADR 0008).
    expect(deadlineKinds.kinds.map((kind) => [kind.key, kind.trade])).toEqual([
      ...coreDeadlineKinds.map((kind) => [kind.key, null]),
      ['elektro.recurring_inspection', 'elektro'],
      ['elektro.appliance_inspection', 'elektro'],
      ['elektro.installer_registration', 'elektro'],
    ])
  })
})

describe('a quote that went out', () => {
  it('gets a follow-up with kind, source, due day and person, and no reminder yet', async () => {
    const quote = await aQuote()

    expect(await runDeadlinesOf(engine(), north, before)).toMatchObject({
      created: 1,
      reminded: 0,
    })

    const deadline = await only()

    expect(deadline).toMatchObject({
      kind: 'quote.follow_up',
      sourceId: quote,
      sourceLabel: 'A-2037-0001',
      documentId: quote,
      customerId: customers[north],
      anchorOn: '2037-09-10',
      dueOn: '2037-09-24',
      leadDays: null,
      naturalUserId: 'britta',
      status: 'open',
      remindedFor: null,
    })
    expect(await tasksOf()).toHaveLength(0)
  })

  it('makes a task for whoever issued it on the day it is due, written by nobody', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, before)

    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ reminded: 1 })

    const [task] = await tasksOf()

    expect(task).toMatchObject({
      title: 'Angebot A-2037-0001 nachfassen',
      notes: 'Wiedervorlage eines Angebots',
      dueOn: '2037-09-24',
      assigneeUserId: 'britta',
      customerId: customers[north],
      status: 'open',
      createdBy: null,
    })
    expect(await only()).toMatchObject({ remindedFor: '2037-09-24', taskId: task?.id })
  })

  it('reminds once, however often the engine comes by', async () => {
    await aQuote()

    for (let run = 0; run < 3; run += 1) {
      await runDeadlinesOf(engine(), north, dueDay)
    }

    expect(await tasksOf()).toHaveLength(1)
  })

  it('follows its source at night and reminds from six in the morning', async () => {
    await aQuote()

    // Half past five and half past six in Berlin, in summer time.
    expect(await runDeadlinesOf(engine(), north, new Date('2037-09-24T03:30:00Z'))).toMatchObject({
      created: 1,
      reminded: 0,
    })
    expect(await tasksOf()).toHaveLength(0)
    expect(await runDeadlinesOf(engine(), north, new Date('2037-09-24T04:30:00Z'))).toMatchObject({
      created: 0,
      reminded: 1,
    })
  })

  it('catches up once after an instance that was down past the day', async () => {
    await aQuote()

    // Nothing ran between the quote and three weeks after its day.
    const late = new Date('2037-10-15T09:00:00Z')

    expect(await runDeadlinesOf(engine(), north, late)).toMatchObject({ created: 1, reminded: 1 })
    expect(await runDeadlinesOf(engine(), north, late)).toMatchObject({ created: 0, reminded: 0 })
    expect(await tasksOf()).toHaveLength(1)
  })

  it('reminds its lead before the day, from the setting of the kind and from its own', async () => {
    await aQuote()
    await admin.query(
      `insert into deadline_settings (tenant_id, kind, lead_days) values ($1, 'quote.follow_up', 3)`,
      [north],
    )

    // Three days before the 24th is the 21st: the 20th is too early.
    expect(await runDeadlinesOf(engine(), north, new Date('2037-09-20T09:00:00Z'))).toMatchObject({
      reminded: 0,
    })

    await admin.query('update deadlines set lead_days = 5')

    expect(await runDeadlinesOf(engine(), north, new Date('2037-09-20T09:00:00Z'))).toMatchObject({
      reminded: 1,
    })
  })

  it('follows the interval the business sets, while it is open', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, before)
    await admin.query(
      `insert into deadline_settings (tenant_id, kind, interval_days) values ($1, 'quote.follow_up', 21)`,
      [north],
    )

    expect(await runDeadlinesOf(engine(), north, before)).toMatchObject({ moved: 1 })
    expect(await only()).toMatchObject({ anchorOn: '2037-09-10', dueOn: '2037-10-01' })
  })

  it('stays done when the interval changes, because it was done for its day', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, before)
    await admin.query(
      `update deadlines set status = 'done', closed_at = now(), closed_by = 'britta'`,
    )
    await admin.query(
      `insert into deadline_settings (tenant_id, kind, interval_days) values ($1, 'quote.follow_up', 21)`,
      [north],
    )

    await runDeadlinesOf(engine(), north, before)

    expect(await only()).toMatchObject({ status: 'done', dueOn: '2037-09-24' })
  })

  it('drops out when a document follows the quote, and comes back when that is thrown away', async () => {
    const quote = await aQuote()
    await runDeadlinesOf(engine(), north, before)

    const confirmation = await follow(quote)

    expect(await runDeadlinesOf(engine(), north, before)).toMatchObject({ dropped: 1 })
    expect(await only()).toMatchObject({ status: 'dropped', closedBy: null })

    // A dropped deadline fires no more, not even on its day.
    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ reminded: 0 })
    expect(await tasksOf()).toHaveLength(0)

    await admin.query('update documents set deleted_at = now() where id = $1', [confirmation])

    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({
      reopened: 1,
      reminded: 1,
    })
    expect(await only()).toMatchObject({ status: 'open', closedAt: null })
  })

  it('closes the task of its day when it drops out, and opens it again when it comes back (#1166)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])

    const confirmation = await follow(quote)

    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ dropped: 1 })
    expect(await tasksOf()).toMatchObject([{ status: 'done' }])

    await admin.query('update documents set deleted_at = now() where id = $1', [confirmation])

    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({
      reopened: 1,
      reminded: 0,
    })
    expect(await only()).toMatchObject({ status: 'open', remindedFor: '2037-09-24' })
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])
  })

  it('closes the task of the old day when it moves while it is open, and makes one for the new day (#1310)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)

    const [old] = await tasksOf()

    expect(old).toMatchObject({ status: 'open' })
    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set issued_at = issued_at + interval '7 days' where id = '${quote}'; commit;`,
    )
    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ moved: 1, reminded: 0 })
    expect(await tasksOf()).toMatchObject([{ id: old?.id, status: 'done' }])
    expect(await only()).toMatchObject({ status: 'open', dueOn: '2037-10-01' })

    await runDeadlinesOf(engine(), north, new Date(dueDay.getTime() + 7 * 86_400_000))
    expect((await tasksOf()).map((task) => task.status).sort()).toEqual(['done', 'open'])
  })

  it('opens the task of a day again that a deadline moved away from and back to (#1310)', async () => {
    const quote = await aQuote()
    const moveBy = (days: number) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update documents set issued_at = issued_at + interval '${String(days)} days' where id = '${quote}'; commit;`,
      )

    await runDeadlinesOf(engine(), north, dueDay)
    await moveBy(7)
    await runDeadlinesOf(engine(), north, dueDay)
    expect(await tasksOf()).toMatchObject([{ status: 'done' }])
    await moveBy(-7)
    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ moved: 1, reminded: 0 })
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])

    // Nobody did anything, so no later pass takes it for done.
    await runDeadlinesOf(engine(), north, dueDay)
    expect(await only()).toMatchObject({ status: 'open', dueOn: '2037-09-24' })
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])
  })

  it('takes a task somebody deleted for no work done, when the deadline comes back to its day (#1310)', async () => {
    const quote = await aQuote()
    const moveBy = (days: number) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update documents set issued_at = issued_at + interval '${String(days)} days' where id = '${quote}'; commit;`,
      )

    await runDeadlinesOf(engine(), north, dueDay)
    await moveBy(7)
    await runDeadlinesOf(engine(), north, dueDay)
    await admin.query('update tasks set deleted_at = now()')
    await moveBy(-7)
    await runDeadlinesOf(engine(), north, dueDay)
    await runDeadlinesOf(engine(), north, dueDay)

    expect(await only()).toMatchObject({ status: 'open', dueOn: '2037-09-24' })
    // Nor does it come back, or another for it: somebody took it away, and the
    // deadline is in the list of those that are open.
    expect(await tasksOf()).toMatchObject([{ deletedAt: expect.any(Date) as unknown }])
  })

  it('keeps open the task of a day one deadline moves away from and another comes back to (#1310)', async () => {
    const { job, site } = await quotesSharingTasks()
    const first = await aQuote({ site })
    const second = await aQuote({ site, number: 'A-2037-0002' })
    const move = (quote: string, days: number) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update documents set issued_at = issued_at + interval '${String(days)} days' where id = '${quote}'; commit;`,
      )

    await runDeadlinesOf(job, north, dueDay)
    await move(first, 7)
    await runDeadlinesOf(job, north, dueDay)
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])
    await move(first, -7)
    await move(second, 7)
    await runDeadlinesOf(job, north, dueDay)
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])
    await move(first, 7)
    await runDeadlinesOf(job, north, dueDay)
    expect(await tasksOf()).toMatchObject([{ status: 'done' }])
  })

  /** One task for every quote at the same site that is due the same day, and that site. */
  async function quotesSharingTasks() {
    const job = engine({
      registry: deadlineRegistry([
        {
          key: 'probe.site_follow_up',
          trade: null,
          title: 'Angebote am Objekt',
          about: 'Angebote eines Objekts, gemeinsam nachgefasst.',
          source: 'quote',
          intervalDays: 14,
          leadDays: 0,
          responsible: 'source',
          actions: ['task', 'reminder'],
          taskTitle: 'Angebote am Objekt {objekt} nachfassen',
        },
      ]),
    })
    const site = newId<'site'>()

    await admin.query(
      'insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, $4)',
      [site, north, customers[north], 'Garage'],
    )

    return { job, site }
  }

  it('leaves a task it shares with a deadline still open, and closes it with the last one (#1166)', async () => {
    const { job, site } = await quotesSharingTasks()
    const first = await aQuote({ site })
    const second = await aQuote({ site, number: 'A-2037-0002' })

    await runDeadlinesOf(job, north, dueDay)

    const [task] = await tasksOf()

    expect(await tasksOf()).toHaveLength(1)
    expect((await kept()).map((row) => row.taskId)).toEqual([task?.id, task?.id])

    await follow(first)
    expect(await runDeadlinesOf(job, north, dueDay)).toMatchObject({ dropped: 1 })
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])

    await follow(second)
    expect(await runDeadlinesOf(job, north, dueDay)).toMatchObject({ dropped: 1 })
    expect(await tasksOf()).toMatchObject([{ status: 'done' }])
  })

  // The task is that of the old day, and nothing would close it later.
  it('closes a task it shared with a deadline that moved to another day since (#1166)', async () => {
    const { job, site } = await quotesSharingTasks()
    const first = await aQuote({ site })
    const second = await aQuote({ site, number: 'A-2037-0002' })

    await runDeadlinesOf(job, north, dueDay)
    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set issued_at = issued_at + interval '7 days' where id = '${second}'; commit;`,
    )
    expect(await runDeadlinesOf(job, north, dueDay)).toMatchObject({ moved: 1 })

    await follow(first)
    expect(await runDeadlinesOf(job, north, dueDay)).toMatchObject({ dropped: 1 })
    expect(await tasksOf()).toMatchObject([{ status: 'done' }])
  })

  it('drops out when a maintenance contract is made out of the quote (#312)', async () => {
    const quote = await aQuote()
    await runDeadlinesOf(engine(), north, before)

    await admin.query(
      `insert into maintenance_contracts (tenant_id, number, designation, customer_id, quote_id, starts_on,
         first_visit_on, interval_months, term_months, renewal, notice_months, price_kind)
       values ($1, 'WV-2037-0001', 'Wartung', $2, $3, '2037-09-15', '2038-12-01', 12, 24, 'none', 0, 'effort')`,
      [north, customers[north], quote],
    )

    expect(await runDeadlinesOf(engine(), north, before)).toMatchObject({ dropped: 1 })
    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ reminded: 0 })
    expect(await tasksOf()).toHaveLength(0)
    await admin.query('delete from maintenance_contracts')
  })

  it('drops out when the office marks the quote as declined, and comes back when that is taken back (#841)', async () => {
    const quote = await aQuote()
    await runDeadlinesOf(engine(), north, before)

    await admin.query(
      `insert into offer_declines (tenant_id, document_id, declined_on) values ($1, $2, '2037-09-11')`,
      [north, quote],
    )

    expect(await runDeadlinesOf(engine(), north, before)).toMatchObject({ dropped: 1 })
    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ reminded: 0 })
    expect(await tasksOf()).toHaveLength(0)

    await admin.query('delete from offer_declines')

    expect(await runDeadlinesOf(engine(), north, dueDay)).toMatchObject({ reopened: 1 })
  })

  it('is done when the task its reminder made is done, by whoever did it', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    await database.forTenant({ tenantId: north, userId: 'max' }, (tx) =>
      tx
        .update(tasks)
        .set({ status: 'done' })
        .where(eq(tasks.id, task?.id as never)),
    )
    await runDeadlinesOf(engine(), north, dueDay)

    expect(await only()).toMatchObject({ status: 'done', closedBy: 'max' })
  })

  it('goes to the owner when whoever issued it is blocked or nobody did', async () => {
    await admin.query(`update memberships set blocked_at = now() where user_id = 'britta'`)
    // To the one who leads the business, not to whoever has been in it
    // longest: Max worked here before Olga did.
    await admin.query(
      `update memberships set created_at = created_at - interval '1 day' where user_id = 'max'`,
    )
    await aQuote()
    await aQuote({ number: 'A-2037-0002', issuedBy: null })

    await runDeadlinesOf(engine(), north, dueDay)

    expect((await tasksOf()).map((task) => task.assigneeUserId)).toEqual(['olga', 'olga'])
  })

  it('goes to the person the business named for the kind, before whoever issued it', async () => {
    await admin.query(
      `insert into deadline_settings (tenant_id, kind, responsible_user_id) values ($1, 'quote.follow_up', 'max')`,
      [north],
    )
    await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)

    expect((await tasksOf()).map((task) => task.assigneeUserId)).toEqual(['max'])
  })
})

describe('the businesses', () => {
  it('each keep their own deadlines', async () => {
    await aQuote({ tenant: south, number: 'A-2037-0100', issuedBy: 'susi' })
    await aQuote()

    await runDeadlineCycle(engine({ now: () => dueDay }))

    expect((await kept(north)).map((row) => row.sourceLabel)).toEqual(['A-2037-0001'])
    expect((await kept(south)).map((row) => row.sourceLabel)).toEqual(['A-2037-0100'])
    expect((await tasksOf(south)).map((task) => task.assigneeUserId)).toEqual(['susi'])
    expect((await kept(north))[0]?.tenantId).toBe(north)
  })
})

describe('the actions', () => {
  const everything: DeadlineKind = {
    key: 'probe.everything',
    trade: null,
    title: 'Probe',
    about: 'Eine Frist, die alles tut.',
    source: 'quote',
    intervalDays: 14,
    leadDays: 0,
    responsible: 'source',
    actions: ['task', 'reminder', 'service_job', 'status'],
    taskTitle: 'Probe zu {quelle}',
  }

  function sentTo(sent: OutgoingMail[]): MailTransport {
    return {
      send: (mail) => {
        sent.push(mail)

        return Promise.resolve()
      },
      verify: () => Promise.resolve(),
      close: () => undefined,
    }
  }

  it('write a task, a service job, a change of status and a message, each once', async () => {
    const registry = deadlineRegistry([everything])
    const changed: string[] = []
    const job = engine({
      registry,
      statusHandlers: {
        'probe.everything': (_tx, deadline) => {
          changed.push(deadline.sourceLabel)

          return Promise.resolve()
        },
      },
    })

    await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
    await aQuote()
    await runDeadlinesOf(job, north, dueDay)
    await runDeadlinesOf(job, north, dueDay)

    expect(await tasksOf()).toHaveLength(1)
    expect(changed).toEqual(['A-2037-0001'])

    const serviceJobs = await database.forTenant({ tenantId: north }, (tx) =>
      tx.select().from(jobs),
    )

    expect(serviceJobs).toHaveLength(1)
    expect(serviceJobs[0]).toMatchObject({
      kind: 'service',
      status: 'draft',
      designation: 'Probe: A-2037-0001',
      customerId: customers[north],
    })
    expect(serviceJobs[0]?.number).toMatch(/^AU-\d{4}-\d{4}$/)

    const sent: OutgoingMail[] = []
    const mailJob = {
      database,
      connect: () => sentTo(sent),
      key: testKey,
      origin: 'https://opengewerk.example.de',
      deadlineKinds: registry,
      now: () => new Date(dueDay.getTime() + 60_000),
    }

    await runMailCycle(mailJob)
    await runMailCycle(mailJob)

    // The task it made is due today as well and has its own message; the
    // one about the deadline comes once beside it.
    const aboutTheDeadline = sent.filter((mail) => mail.subject.startsWith('Frist am'))

    expect(aboutTheDeadline).toHaveLength(1)
    expect(aboutTheDeadline[0]?.to).toEqual({ name: 'Britta Büro', address: 'britta@example.de' })
    expect(aboutTheDeadline[0]?.subject).toBe('Frist am 24.09.2037: Probe, A-2037-0001')
    expect(aboutTheDeadline[0]?.text).toContain('https://opengewerk.example.de/fristen')

    const rows = await database.forTenant({ tenantId: north }, (tx) =>
      tx.select().from(mailOutbox).where(eq(mailOutbox.kind, 'deadline_due')),
    )

    expect(rows).toHaveLength(1)
    expect(rows[0]?.cause).toMatch(/^deadline_due:.+:2037-09-24$/)
  })

  it('write no message about the deadline where the business set its kind to remind not at all (opengewerk-haustechnik#269)', async () => {
    const registry = deadlineRegistry([everything])
    const job = engine({
      registry,
      statusHandlers: { 'probe.everything': () => Promise.resolve() },
    })
    const now = new Date(dueDay.getTime() + 60_000)

    await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
    await aQuote()
    await runDeadlinesOf(job, north, dueDay)

    const [raised] = await dueDeadlines(database, north, now, registry, 'mail')

    expect(raised).toBeDefined()

    await admin.query(
      `insert into deadline_settings (tenant_id, kind, reminder) values ($1, 'probe.everything', 'none')`,
      [north],
    )

    // Not asked for any more, on either way, and not sent when it was asked
    // for before the setting changed.
    expect(await dueDeadlines(database, north, now, registry, 'mail')).toEqual([])
    expect(await dueDeadlines(database, north, now, registry, 'push')).toEqual([])
    expect(
      await deadlineDue(database, north, raised!, {
        origin: 'https://opengewerk.example.de',
        deadlineKinds: registry,
      }),
    ).toEqual([])
    // The task it made is there; only the message stays away.
    expect(await tasksOf()).toHaveLength(1)
  })

  it('write no message about a deadline a deletion empties while it is written (GHSA-vjv2-xvpr-pp34)', async () => {
    const registry = deadlineRegistry([everything])
    const job = engine({
      registry,
      statusHandlers: { 'probe.everything': () => Promise.resolve() },
    })
    const now = new Date(dueDay.getTime() + 60_000)

    await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
    await aQuote()
    await runDeadlinesOf(job, north, dueDay)

    const [raised] = await dueDeadlines(database, north, now, registry, 'mail')
    const deleting = await admin.connect()

    expect(raised).toBeDefined()

    try {
      // A deletion of the site under way: it empties what the deadline names
      // and holds the counter of the business until it ends.
      await deleting.query('begin')
      await deleting.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                set_config('app.reason', 'Gelöscht', true)`,
        [north],
      )
      await deleting.query(`update deadlines set source_label = 'Gelöscht' where id = $1`, [
        raised!.deadlineId,
      ])

      const writing = deadlineDue(database, north, raised!, {
        origin: 'https://opengewerk.example.de',
        deadlineKinds: registry,
      })

      // It read the deadline before the deletion ended, and waits to write.
      await outboxInsertWaits(admin)

      await deleting.query('commit')

      expect(await writing).toEqual([])
    } finally {
      // Ends the transaction also when a check above failed; after the commit
      // it only warns.
      await ended(deleting)
    }

    expect(
      await database.forTenant({ tenantId: north }, (tx) =>
        tx.select().from(mailOutbox).where(eq(mailOutbox.kind, 'deadline_due')),
      ),
    ).toEqual([])
  })

  /**
   * A deletion of a customer by hand, as `eraseRecords` goes: it locks him for
   * update, takes the write locks of the business with its first logged change
   * and then writes on. Held open in a session of its own, which looks for a
   * deadlock last, so that the pass is the one broken off if there is one.
   */
  async function aDeletionOf(customer: string, table: 'customers' | 'sites' = 'customers') {
    const deleting = await admin.connect()

    try {
      await deleting.query('begin')
      await deleting.query("set local deadlock_timeout = '10s'")
      await deleting.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'olga', true),
                set_config('app.reason', 'Gelöscht', true)`,
        [north],
      )
      await deleting.query(`select id from ${table} where id = $1 for update`, [customer])
    } catch (error) {
      await ended(deleting)

      throw error
    }

    return deleting
  }

  // The pass claims the deadline, which locks it and then takes the write
  // locks; the deletion holds those and labels the deadlines of the customer
  // (opengewerk#1174). The pass waits for the customer before the claim.
  it('waits for a deletion of the customer before it claims the deadline, and both go through (#1174)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, before)

    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])

      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query(
        `update deadlines set source_label = 'Gelöscht' where customer_id = $1`,
        [customers[north]],
      )
      await deleting.query('commit')

      expect(await running).toMatchObject({ reminded: 1 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ sourceLabel: 'Gelöscht', remindedFor: '2037-09-24' })
  })

  // The task of the reminder keys onto the customer, which checks him with a
  // share lock after the claim took the write locks; the deletion locked him
  // and waits for those (opengewerk#1174).
  it('waits for a deletion of the customer before the task of its reminder keys onto him (#1174)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, before)

    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])
      await deleting.query('commit')

      expect(await running).toMatchObject({ reminded: 1 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await tasksOf()).toMatchObject([{ customerId: customers[north] }])
  })

  // The same with the site the task names, which a deletion of the site locks
  // first (opengewerk#1174).
  it('waits for a deletion of the site before the task of its reminder keys onto it (#1174)', async () => {
    const site = newId<'site'>()

    await admin.query(
      'insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, $4)',
      [site, north, customers[north], 'Garage'],
    )
    await aQuote({ site })
    await runDeadlinesOf(engine(), north, before)

    const deleting = await aDeletionOf(site, 'sites')

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])
      await deleting.query('commit')

      expect(await running).toMatchObject({ reminded: 1 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await tasksOf()).toMatchObject([{ siteId: site }])
  })

  /**
   * The quotes in the order of their numbers, so that the pass writes the
   * deadline of the first before it writes that of the second.
   */
  const quotesInOrder = {
    ...deadlineSourceQueries,
    quote: async (tx: Parameters<typeof deadlineSourceQueries.quote>[0]) =>
      [...(await deadlineSourceQueries.quote(tx))].sort((one, other) =>
        one.sourceLabel.localeCompare(other.sourceLabel),
      ),
  }

  async function anotherCustomer(): Promise<string> {
    const id = newId<'customer'>()

    await admin.query(
      `insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Kern')`,
      [id, north],
    )

    return id
  }

  // The same rows in another order are the same plan: the sources and the
  // deadlines come without one (#1208).
  it('takes the same deadlines in another order as the same plan, and writes them (#1208)', async () => {
    let calls = 0
    const turning = {
      ...deadlineSourceQueries,
      quote: async (tx: Parameters<typeof deadlineSourceQueries.quote>[0]) => {
        const rows = [...(await deadlineSourceQueries.quote(tx))].sort((one, other) =>
          one.sourceLabel.localeCompare(other.sourceLabel),
        )

        calls += 1

        return calls % 2 === 0 ? rows.reverse() : rows
      },
    }

    await aQuote()
    await aQuote({ number: 'A-2037-0002' })

    expect(await runDeadlinesOf(engine({ sources: turning }), north, before)).toMatchObject({
      created: 2,
    })
  })

  // A plan that changed under the locks would want other locks, taken under
  // the tasks the pass holds: out of order. The pass starts over in a new
  // transaction instead (#1208).
  it('starts over in a new transaction when its plan changed under the locks (#1208)', async () => {
    const seen: object[] = []
    const emptiedOnce = {
      ...deadlineSourceQueries,
      quote: async (tx: Parameters<typeof deadlineSourceQueries.quote>[0]) => {
        seen.push(tx)

        // Planned again under the locks of the first transaction: gone.
        return seen.length === 2 ? [] : deadlineSourceQueries.quote(tx)
      },
    }

    await aQuote()

    expect(await runDeadlinesOf(engine({ sources: emptiedOnce }), north, before)).toMatchObject({
      created: 1,
    })
    // Planned and planned again in the first, then both again in a second.
    expect(seen).toHaveLength(4)
    expect(seen[1]).toBe(seen[0])
    expect(seen[2]).not.toBe(seen[0])
    expect(seen[3]).toBe(seen[2])
  })

  // The first deadline of the pass takes the write locks; the second keys
  // onto a customer a deletion has locked, and that deletion waits for those
  // locks (opengewerk#1208). The pass locks both customers first.
  it('locks the customers of the deadlines it writes before the first, beside a deletion (#1208)', async () => {
    const kern = await anotherCustomer()

    await aQuote()
    await aQuote({ number: 'A-2037-0002', customer: kern })

    const deleting = await aDeletionOf(kern)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine({ sources: quotesInOrder }), north, before)

      await whileWaiting(admin, running, deleting)
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])
      await deleting.query('commit')

      expect(await running).toMatchObject({ created: 2 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }
  })

  // The same with the site the second deadline names (#1208).
  it('locks the sites of the deadlines it writes before the first, beside a deletion (#1208)', async () => {
    const site = newId<'site'>()

    await admin.query(
      'insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, $4)',
      [site, north, customers[north], 'Garage'],
    )
    await aQuote()
    await aQuote({ number: 'A-2037-0002', site })

    const deleting = await aDeletionOf(site, 'sites')

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine({ sources: quotesInOrder }), north, before)

      await whileWaiting(admin, running, deleting)
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])
      await deleting.query('commit')

      expect(await running).toMatchObject({ created: 2 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }
  })

  // The pass planned to move the deadline to the new number of its quote and
  // then waited for the deletion of the customer, which labelled the deadline
  // and ended the quote. Planned again under the locks, it writes nothing it
  // read before the wait (#1208).
  it('plans again after it waited for a deletion, and writes back nothing the deletion emptied (#1208)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, before)
    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set number = 'A-2037-0009' where id = '${quote}'; commit;`,
    )

    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])

      running = runDeadlinesOf(engine(), north, before)

      await whileWaiting(admin, running, deleting)
      await deleting.query(
        `insert into offer_declines (tenant_id, document_id, declined_on) values ($1, $2, '2037-09-11')`,
        [north, quote],
      )
      await deleting.query(
        `update deadlines set source_label = 'Gelöscht' where customer_id = $1`,
        [customers[north]],
      )
      await deleting.query('commit')

      expect(await running).toMatchObject({ moved: 0, dropped: 1 })
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ status: 'dropped', sourceLabel: 'Gelöscht' })
  })

  // A deadline whose task is done is done as well (`complete`), which locks
  // its row and then takes the write locks; the deletion of its customer holds
  // those and labels his deadlines (opengewerk#1208).
  it('locks the customer of a deadline it closes after its task before it closes it (#1208)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update tasks set status = 'done' where id = '${String(task?.id)}'; commit;`,
    )

    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])

      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query(
        `update deadlines set source_label = 'Gelöscht' where customer_id = $1`,
        [customers[north]],
      )
      await deleting.query('commit')
      await running
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ status: 'done', sourceLabel: 'Gelöscht' })
  })

  // The task is deleted while the pass waits for the customer of its deadline:
  // read as done before, it says nothing about the work any more (#1310).
  it('leaves a deadline open whose done task is deleted while the pass waits (#1310)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update tasks set status = 'done' where id = '${String(task?.id)}'; commit;`,
    )

    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await admin.query('update tasks set deleted_at = now() where id = $1', [task?.id])
      await deleting.query('rollback')
      await running
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ status: 'open' })
  })

  // A task done after the pass locked what `complete` closes leaves its
  // deadline to the next pass: its customer is not locked, and a deletion of
  // him may wait for this one (#1208).
  it('closes no deadline after its task that it did not lock first, and the next pass does (#1208)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    if (!task) {
      throw new Error('The pass made no task')
    }

    let calls = 0
    const doneMeanwhile = {
      ...deadlineSourceQueries,
      quote: async (...[tx, only]: Parameters<typeof deadlineSourceQueries.quote>) => {
        // Not the question before a reminder, which names its source (#1310).
        if (only === undefined) {
          calls += 1

          // Planned again under the locks: the task is done after them.
          if (calls === 2) {
            await tx.update(tasks).set({ status: 'done' }).where(eq(tasks.id, task.id))
          }
        }

        return deadlineSourceQueries.quote(tx, only)
      },
    }

    await aQuote({ number: 'A-2037-0002' })

    expect(await runDeadlinesOf(engine({ sources: doneMeanwhile }), north, dueDay)).toMatchObject({
      created: 1,
    })
    expect(calls).toBe(2)
    const ofTask = async () => (await kept()).find((row) => row.taskId === task.id)

    expect(await ofTask()).toMatchObject({ status: 'open' })

    await runDeadlinesOf(engine(), north, dueDay)

    expect(await ofTask()).toMatchObject({ status: 'done' })
  })

  // The same with the deletion of the site of that deadline (#1208).
  it('locks the site of a deadline it closes after its task before it closes it (#1208)', async () => {
    const site = newId<'site'>()

    await admin.query(
      'insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, $4)',
      [site, north, customers[north], 'Garage'],
    )
    await aQuote({ site })
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update tasks set status = 'done' where id = '${String(task?.id)}'; commit;`,
    )

    const deleting = await aDeletionOf(site, 'sites')

    let running: Promise<unknown> | undefined

    try {
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])

      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query(`update deadlines set source_label = 'Gelöscht' where site_id = $1`, [
        site,
      ])
      await deleting.query('commit')
      await running
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ status: 'done', sourceLabel: 'Gelöscht' })
  })

  // Whether a task shared with another deadline is done depends on that
  // deadline being open. Opened again while the pass drops the first one, it
  // must not find the task closed under it (opengewerk#1208, from #1166).
  it('waits for a deadline opened again that shares the task of one it drops, and leaves the task open (#1208)', async () => {
    const job = engine({
      registry: deadlineRegistry([
        {
          key: 'probe.site_follow_up',
          trade: null,
          title: 'Angebote am Objekt',
          about: 'Angebote eines Objekts, gemeinsam nachgefasst.',
          source: 'quote',
          intervalDays: 14,
          leadDays: 0,
          responsible: 'source',
          actions: ['task', 'reminder'],
          taskTitle: 'Angebote am Objekt {objekt} nachfassen',
        },
      ]),
    })
    const site = newId<'site'>()

    await admin.query(
      'insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, $4)',
      [site, north, customers[north], 'Garage'],
    )

    const first = await aQuote({ site })

    await aQuote({ site, number: 'A-2037-0002' })
    await runDeadlinesOf(job, north, dueDay)

    const [one, other] = (await kept()).sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel))

    // The second was ticked off as done, and its task opened again by hand.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update deadlines set status = 'done', closed_at = now() where id = '${String(other?.id)}'; commit;`,
    )
    await follow(first)

    const office = await admin.connect()

    let running: Promise<unknown> | undefined

    try {
      await office.query('begin')
      await office.query("set local deadlock_timeout = '10s'")
      await office.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'olga', true),
                set_config('app.reason', 'deadline', true)`,
        [north],
      )
      // Opening it again: the row first, as an update locks it.
      await office.query('select id from deadlines where id = $1 for no key update', [other?.id])

      running = runDeadlinesOf(job, north, dueDay)

      await whileWaiting(admin, running, office)
      await office.query(
        `update deadlines set status = 'open', closed_at = null, closed_by = null where id = $1`,
        [other?.id],
      )
      await office.query('commit')

      expect(await running).toMatchObject({ dropped: 1 })
    } finally {
      await ended(office)
      await running?.catch(() => undefined)
    }

    expect(one?.taskId).toBe(other?.taskId)
    expect(await tasksOf()).toMatchObject([{ status: 'open' }])
  })

  // Somebody marks the deadline done while the pass, which read it open,
  // drops it because its quote was followed: it stays done (#1208).
  it('leaves a deadline done that somebody marked done after the pass read it (#1208)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)

    const [deadline] = await kept()

    await follow(quote)

    const office = await admin.connect()

    let running: Promise<unknown> | undefined

    try {
      await office.query('begin')
      await office.query("set local deadlock_timeout = '10s'")
      await office.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'olga', true),
                set_config('app.reason', 'deadline', true)`,
        [north],
      )
      await office.query('select id from deadlines where id = $1 for no key update', [deadline?.id])

      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, office)
      await office.query(
        `update deadlines set status = 'done', closed_at = now(), closed_by = 'olga' where id = $1`,
        [deadline?.id],
      )
      await office.query('commit')

      expect(await running).toMatchObject({ dropped: 0 })
    } finally {
      await ended(office)
      await running?.catch(() => undefined)
    }

    expect(await only()).toMatchObject({ status: 'done', closedBy: 'olga' })
  })

  /**
   * A person who changes a row, in a session of their own: the row first, as
   * an update locks it, and the write locks of the business with the change.
   * It looks for a deadlock last, so that the pass is the one broken off.
   */
  async function aPersonAt(table: 'tasks' | 'deadlines', id: unknown) {
    const person = await admin.connect()

    try {
      await person.query('begin')
      await person.query("set local deadlock_timeout = '10s'")
      await person.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'olga', true),
                set_config('app.reason', 'deadline', true)`,
        [north],
      )
      await person.query(`select id from ${table} where id = $1 for no key update`, [id])
    } catch (error) {
      await ended(person)

      throw error
    }

    return person
  }

  // The pass drops the deadline of a paid invoice and closes the task of its
  // day, while somebody changes that task (#1208, from the review of #1166).
  it('locks the task of a deadline it drops before its first write, beside a person who changes it (#1208)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()

    await follow(quote)

    const person = await aPersonAt('tasks', task?.id)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, person)
      await person.query(`update tasks set title = 'Angebot nachfassen, angerufen' where id = $1`, [
        task?.id,
      ])
      await person.query('commit')

      expect(await running).toMatchObject({ dropped: 1 })
    } finally {
      await ended(person)
      await running?.catch(() => undefined)
    }

    expect(await tasksOf()).toMatchObject([
      { title: 'Angebot nachfassen, angerufen', status: 'done' },
    ])
  })

  // The same when the deadline comes back and the pass opens its task again.
  it('locks the task of a deadline that comes back before its first write (#1208)', async () => {
    const quote = await aQuote()

    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()
    const confirmation = await follow(quote)

    await runDeadlinesOf(engine(), north, dueDay)
    await admin.query('update documents set deleted_at = now() where id = $1', [confirmation])

    const person = await aPersonAt('tasks', task?.id)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, person)
      await person.query(`update tasks set title = 'Angebot nachfassen, angerufen' where id = $1`, [
        task?.id,
      ])
      await person.query('commit')

      expect(await running).toMatchObject({ reopened: 1 })
    } finally {
      await ended(person)
      await running?.catch(() => undefined)
    }

    expect(await tasksOf()).toMatchObject([
      { title: 'Angebot nachfassen, angerufen', status: 'open' },
    ])
  })

  // `complete` closes a deadline whose task is done, after the pass wrote a
  // new deadline; somebody ticks the same one off at the same time.
  it('locks a deadline it closes after its task before its first write, beside a person who marks it done (#1208)', async () => {
    await aQuote()
    await runDeadlinesOf(engine(), north, dueDay)

    const [task] = await tasksOf()
    const [deadline] = await kept()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update tasks set status = 'done' where id = '${String(task?.id)}'; commit;`,
    )
    // Something for the pass to write first: a deadline of a second quote.
    await aQuote({ number: 'A-2037-0002' })

    const person = await aPersonAt('deadlines', deadline?.id)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, dueDay)

      await whileWaiting(admin, running, person)
      await person.query(
        `update deadlines set status = 'done', closed_at = now(), closed_by = 'olga' where id = $1`,
        [deadline?.id],
      )
      await person.query('commit')

      expect(await running).toMatchObject({ created: 1 })
    } finally {
      await ended(person)
      await running?.catch(() => undefined)
    }

    expect((await kept()).find((row) => row.id === deadline?.id)).toMatchObject({
      status: 'done',
      closedBy: 'olga',
    })
  })

  // A deadline without a task that the pass moves after it wrote a new one,
  // while somebody marks it done (#1208).
  it('locks a deadline it moves before its first write, beside a person who marks it done (#1208)', async () => {
    const quote = await aQuote({ number: 'A-2037-0009' })

    await runDeadlinesOf(engine({ sources: quotesInOrder }), north, before)

    const [deadline] = await kept()

    await admin.query(
      `begin; set local session_replication_role = replica;
       update documents set number = 'A-2037-0008' where id = '${quote}'; commit;`,
    )
    await aQuote({ number: 'A-2037-0001' })

    const person = await aPersonAt('deadlines', deadline?.id)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine({ sources: quotesInOrder }), north, before)

      await whileWaiting(admin, running, person)
      await person.query(
        `update deadlines set status = 'done', closed_at = now(), closed_by = 'olga' where id = $1`,
        [deadline?.id],
      )
      await person.query('commit')

      expect(await running).toMatchObject({ created: 1 })
    } finally {
      await ended(person)
      await running?.catch(() => undefined)
    }
  })

  // `complete` closes the open task of a request for deletion whose deadline
  // dropped with the answer, after the pass wrote a new deadline; somebody
  // changes that task at the same time (#1208).
  it('locks the task of an answered request for deletion before its first write (#1208)', async () => {
    const task = newId<'task'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id)
         values ('${task}', '${north}', 'Löschanfrage beantworten', '2037-09-24', 'olga');
       insert into deadlines (tenant_id, kind, source_id, source_label, anchor_on, due_on, reminded_for,
                              task_id, status, closed_at)
         values ('${north}', 'privacy.erasure_request', '${newId()}', 'Löschanfrage', '2037-09-10',
                 '2037-09-24', '2037-09-24', '${task}', 'dropped', now());
       commit;`,
    )
    // Something for the pass to write first: the deadline of a quote.
    await aQuote()

    const person = await aPersonAt('tasks', task)

    let running: Promise<unknown> | undefined

    try {
      running = runDeadlinesOf(engine(), north, before)

      await whileWaiting(admin, running, person)
      await person.query(`update tasks set title = 'Löschanfrage beantwortet' where id = $1`, [
        task,
      ])
      await person.query('commit')

      expect(await running).toMatchObject({ created: 1 })
    } finally {
      await ended(person)
      await running?.catch(() => undefined)
    }

    expect((await tasksOf()).find((row) => row.id === task)).toMatchObject({
      title: 'Löschanfrage beantwortet',
      status: 'done',
    })
  })

  // A task of an answered request for deletion opened again after the pass
  // locked the tasks `complete` closes: its customer of old aside, the pass
  // holds no lock on it, and a person who holds it would wait for the write
  // locks of the pass. The next pass closes it (#1208).
  it('closes no task of an answered request for deletion that it did not lock first (#1208)', async () => {
    const task = newId<'task'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, status)
         values ('${task}', '${north}', 'Löschanfrage beantworten', '2037-09-24', 'olga', 'done');
       insert into deadlines (tenant_id, kind, source_id, source_label, anchor_on, due_on, reminded_for,
                              task_id, status, closed_at)
         values ('${north}', 'privacy.erasure_request', '${newId()}', 'Löschanfrage', '2037-09-10',
                 '2037-09-24', '2037-09-24', '${task}', 'dropped', now());
       commit;`,
    )
    await aQuote()

    let calls = 0
    const openedMeanwhile = {
      ...deadlineSourceQueries,
      quote: async (tx: Parameters<typeof deadlineSourceQueries.quote>[0]) => {
        calls += 1

        // Planned again under the locks: the task is open again after them.
        if (calls === 2) {
          await tx.update(tasks).set({ status: 'open' }).where(eq(tasks.id, task))
        }

        return deadlineSourceQueries.quote(tx)
      },
    }
    const taskNow = async () => (await tasksOf()).find((row) => row.id === task)

    expect(await runDeadlinesOf(engine({ sources: openedMeanwhile }), north, before)).toMatchObject(
      { created: 1 },
    )
    expect(calls).toBe(2)
    expect(await taskNow()).toMatchObject({ status: 'open' })

    await runDeadlinesOf(engine(), north, before)

    expect(await taskNow()).toMatchObject({ status: 'done' })
  })

  // A deadline that hangs on a document alone, as an overdue invoice does,
  // whose task is done: `complete` closes it, and a deletion of the customer of
  // the document reaches it by the document. The pass locks that customer
  // first (#1208). Its kind is none the pass follows here, so only `complete`
  // writes it.
  it('locks the customer of the document of a deadline it closes after its task (#1208)', async () => {
    // No quote, so that the pass, which follows quotes here, plans nothing.
    const quote = newId<'document'>()

    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at, issued_by, subject)
       values ($1, $2, $3, 'delivery_note', 'issued', 'LS-2037-0001', '2037-09-10', $4, 'britta', 'Wallbox in der Garage')`,
      [quote, north, customers[north], issued],
    )
    const task = newId<'task'>()
    const deadline = newId()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into tasks (id, tenant_id, title, due_on, assignee_user_id, status)
         values ('${task}', '${north}', 'Zahlung nachgehen', '2037-09-24', 'olga', 'done');
       insert into deadlines (id, tenant_id, kind, source_id, source_label, anchor_on, due_on, reminded_for,
                              task_id, document_id, status)
         values ('${deadline}', '${north}', 'invoice.overdue', '${quote}', 'RE-2037-0001', '2037-09-10',
                 '2037-09-24', '2037-09-24', '${task}', '${quote}', 'open');
       commit;`,
    )

    const job = engine({
      registry: deadlineRegistry(coreDeadlineKinds.filter((kind) => kind.source === 'quote')),
    })
    const deleting = await aDeletionOf(customers[north] as string)

    let running: Promise<unknown> | undefined

    try {
      await deleting.query('select public.file_naming_lock($1::uuid)', [north])

      running = runDeadlinesOf(job, north, dueDay)

      await whileWaiting(admin, running, deleting)
      await deleting.query(
        `update deadlines set source_label = 'Gelöscht' where document_id = $1`,
        [quote],
      )
      await deleting.query('commit')
      await running
    } finally {
      await ended(deleting)
      await running?.catch(() => undefined)
    }

    expect((await kept()).find((row) => row.id === deadline)).toMatchObject({
      status: 'done',
      sourceLabel: 'Gelöscht',
    })
  })

  it('roll back together when one of them fails, and try again the next time', async () => {
    // A kind that changes a status and has nobody to change it.
    const job = engine({ registry: deadlineRegistry([everything]), statusHandlers: {} })

    await aQuote()

    await expect(runDeadlinesOf(job, north, dueDay)).rejects.toThrow(/has no handler/)
    expect(await tasksOf()).toHaveLength(0)
    expect(await only()).toMatchObject({ remindedFor: null })
  })
})
