import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  closedJobsStayDays,
  type IsoDate,
  retentionEndsOn,
  type RoleKey,
  shippedRules,
} from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  applicationDatabaseUrl,
  connect,
  refusedBy,
  resetToMigrated,
} from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { type Somebody, testIdentities as identities } from './test-identity.js'

/**
 * Working time (#76): recorded by the person it belongs to, through the outbox
 * and without a network, never changed, corrected by a new entry, kept for as
 * long as § 17 MiLoG wants it, with a place only by consent, and read by the
 * others only where the right says so.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }

const people = {
  max: { tenant: north.id, roles: ['technician'] },
  jonas: { tenant: north.id, roles: ['technician'] },
  britta: { tenant: north.id, roles: ['office'] },
} as const

type Person = keyof typeof people

let admin: Pool
let database: Database
let app: INestApplication
let jobId: string

function http() {
  return request(app.getHttpServer())
}

function as(person: Person): string {
  const { tenant, roles } = people[person]

  return JSON.stringify({
    userId: person,
    tenantId: tenant,
    roles: [...roles] as RoleKey[],
  } satisfies Somebody)
}

type Values = Record<string, string | number | boolean | null>

function creating(recordId: string, values: Values) {
  return {
    id: newId<'operation'>(),
    entity: 'time_entries',
    recordId,
    kind: 'create',
    baseVersion: null,
    patches: Object.entries(values).map(([field, to]) => ({ field, from: null, to })),
    recordedAt: new Date().toISOString(),
  }
}

async function push(operations: unknown[], who: Person = 'max', expected = 201) {
  const answer = await http()
    .post('/sync')
    .set('x-test-identity', as(who))
    .send({ deviceId: `handy-${who}`, operations })
    .expect(expected)

  return answer.body as {
    receipts: { outcome: string; reason: string | null; fields: string[] }[]
    message?: string
  }
}

/** A morning at the job, as a device records it when somebody presses stop. */
function aMorning(over: Values = {}): Values {
  return {
    kind: 'work',
    jobId,
    startedAt: '2026-09-21T07:00:00+02:00',
    endedAt: '2026-09-21T12:00:00+02:00',
    ...over,
  }
}

async function row(id: string) {
  const { rows } = await admin.query<Record<string, unknown>>(
    'select * from time_entries where id = $1',
    [id],
  )

  return rows[0]
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()

  const customer = await http()
    .post('/customers')
    .set('x-test-identity', as('britta'))
    .send({ kind: 'private', name: 'Familie Berg' })
    .expect(201)
  const job = await http()
    .post('/jobs')
    .set('x-test-identity', as('britta'))
    .send({
      customerId: (customer.body as { id: string }).id,
      kind: 'service',
      designation: 'Zähler',
    })
    .expect(201)

  jobId = (job.body as { id: string }).id

  // Max and Jonas are on the job, so that their devices hold it and its
  // customer, as members of the business, which an assignment needs.
  await admin.query(
    "insert into auth_users (id, name, email) values ('max', 'Max', 'max@x.de'), ('jonas', 'Jonas', 'jonas@x.de')",
  )
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, 'max', '{technician}'), ($1, 'jonas', '{technician}')",
    [north.id],
  )
  await admin.query(
    `insert into job_assignments (tenant_id, job_id, user_id) values ($1, $2, 'max'), ($1, $2, 'jonas')`,
    [north.id, jobId],
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a time entry', () => {
  it('is recorded through the outbox, and the database says whose it is', async () => {
    // Whose time it is, a device does not say. Sent along, it is refused as a
    // field the server keeps, like the author of a task.
    const claimed = await push([creating(newId<'time-entry'>(), aMorning({ userId: 'britta' }))])

    expect(claimed.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'set_by_server',
      fields: ['userId'],
    })

    const id = newId<'time-entry'>()
    const { receipts } = await push([creating(id, aMorning())])

    expect(receipts.map((receipt) => receipt.outcome)).toEqual(['applied'])
    expect(await row(id)).toMatchObject({ user_id: 'max', kind: 'work', withdrawn: false })
  })

  it('is refused for the transmission when it runs backwards or longer than a day', async () => {
    const backwards = await push(
      [creating(newId<'time-entry'>(), aMorning({ endedAt: '2026-09-21T06:00:00+02:00' }))],
      'max',
      400,
    )
    const tooLong = await push(
      [creating(newId<'time-entry'>(), aMorning({ endedAt: '2026-09-22T08:00:00+02:00' }))],
      'max',
      400,
    )

    expect(backwards.message).toMatch(/nicht nach dem Beginn/)
    expect(tooLong.message).toMatch(/höchstens 24 Stunden/)
  })

  it('is never changed, not even past the application, and is corrected by a new entry', async () => {
    const id = newId<'time-entry'>()

    await push([creating(id, aMorning())])

    // The superuser, for whom row level security does not hold and triggers do.
    expect(
      (
        await refusedBy(
          admin.query("update time_entries set note = 'geändert' where id = $1", [id]),
        )
      ).code,
    ).toBe('OG001')
    expect(
      (await refusedBy(admin.query('delete from time_entries where id = $1', [id]))).code,
    ).toBe('OG001')

    const correction = newId<'time-entry'>()
    const { receipts } = await push([
      creating(
        correction,
        aMorning({
          endedAt: '2026-09-21T12:30:00+02:00',
          correctsEntryId: id,
          note: 'Ende vergessen',
        }),
      ),
    ])

    expect(receipts.map((receipt) => receipt.outcome)).toEqual(['applied'])
    expect(await row(id)).toMatchObject({ ended_at: new Date('2026-09-21T10:00:00Z') })

    // Corrected once: a second correction of the same entry is somebody else
    // having got there first.
    const again = await push([
      creating(newId<'time-entry'>(), aMorning({ correctsEntryId: id, note: 'doch anders' })),
    ])

    expect(again.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'changed_elsewhere',
      fields: ['correctsEntryId'],
    })

    const withoutReason = await push(
      [creating(newId<'time-entry'>(), aMorning({ correctsEntryId: correction }))],
      'max',
      400,
    )

    expect(withoutReason.message).toMatch(/Grund/)
  })

  it('is corrected a hundred times over at most (#1033)', async () => {
    const first = newId<'time-entry'>()
    const chain = [first, ...Array.from({ length: 100 }, () => newId<'time-entry'>())]
    const { receipts } = await push(
      chain.map((id, at) =>
        creating(
          id,
          at === 0
            ? aMorning()
            : aMorning({ correctsEntryId: chain[at - 1] ?? null, note: `Korrektur ${String(at)}` }),
        ),
      ),
    )

    expect(receipts).toHaveLength(chain.length)
    expect(receipts.every((receipt) => receipt.outcome === 'applied')).toBe(true)

    const oneMore = await push([
      creating(
        newId<'time-entry'>(),
        aMorning({ correctsEntryId: chain[100] ?? null, note: 'Korrektur 101' }),
      ),
    ])

    expect(oneMore.receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'record_is_fixed',
      fields: ['correctsEntryId'],
    })
  })

  it('of a colleague is not there to be corrected', async () => {
    const theirs = newId<'time-entry'>()

    await push([creating(theirs, aMorning())], 'jonas')

    const { receipts } = await push(
      [creating(newId<'time-entry'>(), aMorning({ correctsEntryId: theirs, note: 'falsch' }))],
      'max',
    )

    expect(receipts[0]).toMatchObject({
      outcome: 'conflict',
      reason: 'record_missing',
      fields: ['correctsEntryId'],
    })
  })

  it('arrives for a while after the office took its person off the job, recorded before', async () => {
    const job = await http()
      .post('/jobs')
      .set('x-test-identity', as('britta'))
      .send({
        customerId: (
          await admin.query<{ customer_id: string }>('select customer_id from jobs where id = $1', [
            jobId,
          ])
        ).rows[0]?.customer_id,
        kind: 'service',
        designation: 'Unterverteilung',
      })
      .expect(201)
    const left = (job.body as { id: string }).id
    const { rows } = await admin.query<{ id: string }>(
      `insert into job_assignments (tenant_id, job_id, user_id, deleted_at)
       values ($1, $2, 'jonas', now()) returning id`,
      [north.id, left],
    )
    const sent = async (who: Person = 'jonas') =>
      (await push([creating(newId<'time-entry'>(), aMorning({ jobId: left }))], who)).receipts.map(
        ({ outcome, reason, fields }) => [outcome, reason, fields],
      )

    // Taken off today: what the device recorded while it held the job arrives.
    expect(await sent()).toEqual([['applied', null, []]])
    // Max never was on it: the job of a colleague taken off it is out of his sight.
    expect(await sent('max')).toEqual([['conflict', 'record_missing', ['jobId']]])

    // Taken off longer ago than a closed job stays on a device: the job is out
    // of sight, as one Jonas never was on.
    await admin.query(
      `update job_assignments set deleted_at = now() - make_interval(days => $2) where id = $1`,
      [rows[0]?.id, closedJobsStayDays + 1],
    )

    expect(await sent()).toEqual([['conflict', 'record_missing', ['jobId']]])
  })

  it('arrives for as long again as the device held a closed job its person was taken off later', async () => {
    const customerId = (
      await admin.query<{ customer_id: string }>('select customer_id from jobs where id = $1', [
        jobId,
      ])
    ).rows[0]?.customer_id
    const closedOn = async (daysAgo: number, takenOff = true) => {
      const job = (
        (
          await http()
            .post('/jobs')
            .set('x-test-identity', as('britta'))
            .send({ customerId, kind: 'service', designation: 'Abgeschlossen' })
            .expect(201)
        ).body as { id: string }
      ).id

      // Closed back then: the trigger stamps the moment of the change, so it
      // stays out of this one update.
      const back = await admin.connect()
      let broken = false

      try {
        await back.query('begin')
        await back.query("set local session_replication_role = 'replica'")
        await back.query(
          `update jobs set status = 'completed', closed_at = now() - make_interval(days => $2) where id = $1`,
          [job, daysAgo],
        )
        await back.query('commit')
      } catch (error) {
        broken = await back.query('rollback').then(
          () => false,
          () => true,
        )
        throw error
      } finally {
        back.release(broken)
      }
      // Taken off two days ago, after the job was closed, or still on it.
      await admin.query(
        `insert into job_assignments (tenant_id, job_id, user_id, deleted_at)
         values ($1, $2, 'jonas', case when $3 then now() - interval '2 days' end)`,
        [north.id, job, takenOff],
      )

      return job
    }
    const sent = async (job: string) =>
      (
        await push([creating(newId<'time-entry'>(), aMorning({ jobId: job }))], 'jonas')
      ).receipts.map(({ outcome, reason, fields }) => [outcome, reason, fields])

    // Closed 40 days ago: the device let go of it ten days ago.
    expect(await sent(await closedOn(closedJobsStayDays + 10))).toEqual([['applied', null, []]])
    // Closed so long ago that the device let go of it more than 30 days ago.
    expect(await sent(await closedOn(2 * closedJobsStayDays + 1))).toEqual([
      ['conflict', 'record_missing', ['jobId']],
    ])
    // Still on it: the device let go of it when it had been closed for 30 days.
    expect(await sent(await closedOn(closedJobsStayDays + 10, false))).toEqual([
      ['applied', null, []],
    ])
    expect(await sent(await closedOn(2 * closedJobsStayDays + 1, false))).toEqual([
      ['conflict', 'record_missing', ['jobId']],
    ])
  })

  it('is corrected and taken back under its job long after its person left it', async () => {
    const customerId = (
      await admin.query<{ customer_id: string }>('select customer_id from jobs where id = $1', [
        jobId,
      ])
    ).rows[0]?.customer_id
    const aJob = async (designation: string) =>
      (
        (
          await http()
            .post('/jobs')
            .set('x-test-identity', as('britta'))
            .send({ customerId, kind: 'service', designation })
            .expect(201)
        ).body as { id: string }
      ).id
    const left = await aJob('Hausanschluss')
    const never = await aJob('Fremd')
    const { rows } = await admin.query<{ id: string }>(
      `insert into job_assignments (tenant_id, job_id, user_id, deleted_at)
       values ($1, $2, 'jonas', now()) returning id`,
      [north.id, left],
    )
    const entry = newId<'time-entry'>()
    const other = newId<'time-entry'>()
    const answered = async (values: Values) =>
      (await push([creating(newId<'time-entry'>(), aMorning(values))], 'jonas')).receipts.map(
        ({ outcome, reason, fields }) => [outcome, reason, fields],
      )

    expect(
      (
        await push(
          [
            creating(entry, aMorning({ jobId: left })),
            creating(
              other,
              aMorning({
                jobId: left,
                startedAt: '2026-09-22T07:00:00+02:00',
                endedAt: '2026-09-22T12:00:00+02:00',
              }),
            ),
          ],
          'jonas',
        )
      ).receipts.map((receipt) => receipt.outcome),
    ).toEqual(['applied', 'applied'])

    await admin.query(
      `update job_assignments set deleted_at = now() - make_interval(days => $2) where id = $1`,
      [rows[0]?.id, closedJobsStayDays + 1],
    )

    // Under the job of the entry it corrects: a trace, which arrives, and so
    // does taking the correction back.
    const correction = newId<'time-entry'>()

    expect(
      (
        await push(
          [
            creating(
              correction,
              aMorning({ jobId: left, correctsEntryId: entry, note: 'doch anders' }),
            ),
          ],
          'jonas',
        )
      ).receipts.map(({ outcome, reason, fields }) => [outcome, reason, fields]),
    ).toEqual([['applied', null, []]])
    expect(
      await answered({ jobId: left, correctsEntryId: correction, note: 'falsch', withdrawn: true }),
    ).toEqual([['applied', null, []]])
    // Under another job out of sight, or as a new time: no.
    expect(await answered({ jobId: never, correctsEntryId: other, note: 'woanders' })).toEqual([
      ['conflict', 'record_missing', ['jobId']],
    ])
    expect(await answered({ jobId: left })).toEqual([['conflict', 'record_missing', ['jobId']]])
  })

  it('is kept two years from the seventh day after the work, and may go the day after', async () => {
    const plant = async (day: string) => {
      const { rows } = await admin.query<{ id: string }>(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
           select $1, 'max', 'work', $2::date + time '08:00', $2::date + time '12:00'
             from (select set_config('app.user_id', 'max', false)) as acting
         returning id`,
        [north.id, day],
      )

      return rows[0]?.id ?? ''
    }
    const { rows } = await admin.query<{ gone: string; kept: string; today: string }>(
      `select to_char(current_date - interval '2 years' - interval '8 days', 'YYYY-MM-DD') as gone,
              to_char(current_date - interval '2 years' - interval '6 days', 'YYYY-MM-DD') as kept,
              to_char(current_date, 'YYYY-MM-DD') as today`,
    )
    const { gone, kept, today } = rows[0] as { gone: string; kept: string; today: string }

    // The same boundary in `domain` and in the database.
    expect(retentionEndsOn(gone as IsoDate, shippedRules) <= today).toBe(true)
    expect(retentionEndsOn(kept as IsoDate, shippedRules) > today).toBe(true)

    const old = await plant(gone)
    const recent = await plant(kept)

    // An entry goes only with the year of its person under the deletion
    // concept (#846), in the transaction that writes its line, and still not
    // before the two years. The file is planted past its key to an account.
    const person = newId<'person'>()

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into people (id, tenant_id, name, user_id) values ('${person}', '${north.id}', 'Max Monteur', 'max');
       commit;`,
    )

    const withItsYear = async (id: string, day: string) => {
      const client = await admin.connect()

      try {
        await client.query('begin')
        await client.query(`select set_config('app.user_id', 'lena', true)`)
        await client.query(
          `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
           values ($1, 'staff_year', staff_year_key($2, extract(year from $3::date)::int), 'Probe', false, 0, 'lena')`,
          [north.id, person, day],
        )
        await client.query('delete from time_entries where id = $1', [id])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    }

    try {
      expect(
        (await refusedBy(admin.query('delete from time_entries where id = $1', [old]))).code,
      ).toBe('OG001')
      expect((await refusedBy(withItsYear(recent, kept))).code).toBe('OG001')
      await withItsYear(old, gone)
      expect(await row(old)).toBeUndefined()
      expect(await row(recent)).toBeDefined()
    } finally {
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from erasures; delete from people where id = '${person}'; commit;`,
      )
    }
  })
})

describe('the place of a time entry', () => {
  const placed: Values = {
    startLatitudeMicro: 49_487_459,
    startLongitudeMicro: 8_466_039,
    endLatitudeMicro: 49_487_500,
    endLongitudeMicro: 8_466_100,
  }

  it('is dropped without consent, kept with it, and dropped again once it is withdrawn', async () => {
    const without = newId<'time-entry'>()

    await push([creating(without, aMorning(placed))], 'jonas')
    expect(await row(without)).toMatchObject({
      start_latitude_micro: null,
      end_longitude_micro: null,
    })

    const given = await http()
      .put('/time/consent')
      .set('x-test-identity', as('jonas'))
      .send({ given: true })
      .expect(200)

    expect(given.body).toMatchObject({ given: true })

    const withConsent = newId<'time-entry'>()

    await push([creating(withConsent, aMorning(placed))], 'jonas')
    expect(await row(withConsent)).toMatchObject({
      start_latitude_micro: 49_487_459,
      end_longitude_micro: 8_466_100,
    })

    await http()
      .put('/time/consent')
      .set('x-test-identity', as('jonas'))
      .send({ given: false })
      .expect(200)

    const withdrawn = newId<'time-entry'>()

    await push([creating(withdrawn, aMorning(placed))], 'jonas')
    expect(await row(withdrawn)).toMatchObject({ start_latitude_micro: null })

    // Every answer stays on record, and one person's answer is nobody else's.
    const { rows } = await admin.query<{ given: boolean }>(
      "select given from location_consents where user_id = 'jonas' order by id",
    )

    expect(rows.map((answer) => answer.given)).toEqual([true, false])
    expect(
      (await http().get('/time/consent').set('x-test-identity', as('max')).expect(200)).body,
    ).toEqual({ given: false, since: null })
  })

  it('is answered yes or no and nothing else', async () => {
    await http()
      .put('/time/consent')
      .set('x-test-identity', as('max'))
      .send({ given: 'ja' })
      .expect(400)
  })
})

describe('the time of the others', () => {
  it('reaches the device of whoever may read it, and not that of a colleague', async () => {
    await push([creating(newId<'time-entry'>(), aMorning())], 'jonas')

    const users = async (who: Person) => {
      const answer = await http().get('/sync?since=0').set('x-test-identity', as(who)).expect(200)
      const changes = (answer.body as { changes: { entity: string; rows: { userId: string }[] }[] })
        .changes

      return [
        ...new Set(
          changes.find((change) => change.entity === 'time_entries')?.rows.map((r) => r.userId) ??
            [],
        ),
      ].sort()
    }

    expect(await users('max')).toEqual(['max'])
    expect(await users('britta')).toEqual(['jonas', 'max'])
  })

  it('says what it narrowed to, so that a shared device knows when to let go', async () => {
    const narrowed = async (who: Person) =>
      (
        (await http().get('/sync?since=0').set('x-test-identity', as(who)).expect(200)).body as {
          narrowed: Record<string, string>
        }
      ).narrowed

    // Next to the part of the business each device holds since #140, which
    // its own tests look at.
    expect((await narrowed('max'))['time_entries']).toBe('user:max')
    expect((await narrowed('britta'))['time_entries']).toBe('all')
  })

  it('is shown with names to whoever may read it, and to nobody else', async () => {
    await http().get('/time/people').set('x-test-identity', as('max')).expect(403)
    await http().get('/time/people').set('x-test-identity', as('britta')).expect(200)
  })
})
