import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { IsoDate, TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { wageVisits } from '../wages/wages.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The wages of a month (#347): that the supplements come from the entries that
 * count and the settings of their day, the days away from the jobs and the
 * nights the office enters, who reads and enters them, and that no business
 * sees the people of another. What a supplement is, the tests in `domain` hold.
 */

const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }
const elsewhere = as(south.id, 'owner')

let admin: Pool
let database: Database
let app: INestApplication
// A business of its own for every test, which says and records itself what it needs.
let north: { readonly id: ReturnType<typeof newId<'tenant'>> }
let owner: string
let office: string
let technician: string
let jonas: string
let foreign: string
let job: string
let emergency: string

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put' | 'delete',
  path: string,
  status: number,
  body: Body = {},
  who = owner,
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

const set = (key: string, value: number, from = '2026-01-01') =>
  call('post', '/settings/parameters', 201, { key, from, value })

async function planted(statement: string, values: unknown[]): Promise<string> {
  return String(
    (await admin.query<{ id: string }>(`${statement} returning id`, values)).rows[0]?.id,
  )
}

/** Records time for somebody, in the clock of Germany. */
async function recorded(
  userId: string,
  from: string,
  until: string,
  change: {
    readonly jobId?: string | null
    readonly kind?: string
    readonly corrects?: string
    readonly withdrawn?: boolean
    readonly deleted?: boolean
  } = {},
): Promise<string> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query("select set_config('app.user_id', $1, true)", [userId])

    const { rows } = await client.query<{ id: string }>(
      `insert into time_entries (tenant_id, user_id, kind, job_id, started_at, ended_at, corrects_entry_id, withdrawn, deleted_at)
         values ($1, $2, $3, $4, $5::timestamp at time zone 'Europe/Berlin', $6::timestamp at time zone 'Europe/Berlin', $7, $8, $9)
       returning id`,
      [
        north.id,
        userId,
        change.kind ?? 'work',
        change.jobId === undefined ? job : change.jobId,
        from,
        until,
        change.corrects ?? null,
        change.withdrawn ?? false,
        change.deleted === true ? new Date() : null,
      ],
    )

    await client.query('commit')

    return String(rows[0]?.id)
  } catch (error) {
    await client.query('rollback')

    throw error
  } finally {
    client.release()
  }
}

async function month(of: string, who = owner) {
  const answer = (await call('get', `/wages/${of}`, 200, {}, who)) as unknown as {
    policySet: boolean
    people: {
      name: string
      workMinutes: number
      supplements: { kind: string; minutes: number; taxFreeBasisPoints: number }[]
      daysAway: {
        on: string
        stay: string
        minutes: number
        allowanceCents: number
        paidCents: number
        withoutJob: boolean
      }[]
      nights: string[]
    }[]
  }

  return { ...answer, person: answer.people.find((each) => each.name === 'Jonas Monteur') }
}

beforeAll(async () => {
  // The days below are of 2026, and a night is entered from the year before to the next one.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') })
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [south.id, south.name])
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('test', 'Petra Prüfer', 'petra@example.de'),
       ('jonas', 'Jonas Monteur', 'jonas@example.de'),
       ('frida', 'Frida Fremd', 'frida@example.de')`,
  )
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'test', '{owner}'), ($1, 'frida', '{technician}')`,
    [south.id],
  )
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  foreign = await planted(
    "insert into people (tenant_id, name, user_id) values ($1, 'Frida Fremd', 'frida')",
    [south.id],
  )
})

beforeEach(async () => {
  north = { id: newId<'tenant'>() }
  owner = as(north.id, 'owner')
  office = as(north.id, 'office')
  technician = as(north.id, 'technician')
  await admin.query("insert into tenants (id, name) values ($1, 'Elektro Nord GmbH')", [north.id])
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'test', '{owner}'), ($1, 'jonas', '{technician}')`,
    [north.id],
  )
  jonas = await planted(
    "insert into people (tenant_id, name, user_id) values ($1, 'Jonas Monteur', 'jonas')",
    [north.id],
  )

  const customer = await planted(
    "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg')",
    [north.id],
  )
  const site = await planted(
    "insert into sites (tenant_id, customer_id, designation) values ($1, $2, 'Haus Berg')",
    [north.id, customer],
  )

  job = await planted(
    `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
       values ($1, $2, $3, 'project', 'Zählerschrank erneuern')`,
    [north.id, customer, site],
  )
  emergency = await planted(
    `insert into jobs (tenant_id, customer_id, site_id, kind, designation, emergency_at)
       values ($1, $2, $3, 'service', 'Stromausfall', '2026-10-06T06:00:00Z')`,
    [north.id, customer, site],
  )
  await admin.query("insert into holiday_settings (tenant_id, state) values ($1, 'DE-BW')", [
    north.id,
  ])
})

afterAll(async () => {
  vi.useRealTimers()
  await app.close()
  await database.close()
  await admin.end()
})

describe('the wages of a month', () => {
  it('have no supplement until the business says what it pays, from the day it says on', async () => {
    // The 27th of September 2026 and the 4th of October are Sundays, the 3rd is a holiday.
    await recorded('jonas', '2026-09-27 08:00', '2026-09-27 10:00')
    await recorded('jonas', '2026-10-03 08:00', '2026-10-03 12:00')
    await recorded('jonas', '2026-10-04 08:00', '2026-10-04 10:00')
    expect(await month('2026-10')).toMatchObject({
      policySet: false,
      person: { workMinutes: 360, supplements: [] },
    })

    // Which one counts of several pays nothing by itself.
    await set('wage.only_highest', 1, '2026-03-01')
    await set('wage.only_highest', 0, '2026-04-01')
    await set('wage.eves', 1, '2026-03-01')
    await set('wage.eves', 0, '2026-04-01')
    expect((await month('2026-03')).policySet).toBe(false)
    await set('wage.holiday_basis_points', 12_500)
    // Agreed in the middle of the month: the Sunday before it brings nothing.
    await recorded('jonas', '2026-10-11 18:00', '2026-10-11 19:00')
    await set('wage.sunday_basis_points', 5_000, '2026-10-05')
    expect(await month('2026-10')).toMatchObject({
      policySet: true,
      person: {
        supplements: [
          { kind: 'sunday', minutes: 60, taxFreeBasisPoints: 5_000 },
          { kind: 'holiday', minutes: 240, taxFreeBasisPoints: 12_500 },
        ],
      },
    })
    expect((await month('2026-09')).person).toMatchObject({ workMinutes: 120, supplements: [] })
  })

  it('count time once that two entries have, for the hours and for the supplements', async () => {
    await set('wage.sunday_basis_points', 5_000)
    await recorded('jonas', '2026-10-04 08:00', '2026-10-04 12:00')
    await recorded('jonas', '2026-10-04 10:00', '2026-10-04 11:00', { kind: 'travel' })
    expect((await month('2026-10')).person).toMatchObject({
      workMinutes: 180,
      travelMinutes: 60,
      supplements: [{ kind: 'sunday', minutes: 240 }],
    })
  })

  it('count the entry that corrects another, and the emergency call by its job', async () => {
    await set('wage.sunday_basis_points', 5_000)
    await set('wage.holiday_basis_points', 12_500)
    await set('wage.emergency_basis_points', 3_000)
    // One that nothing corrects.
    await recorded('jonas', '2026-10-03 08:00', '2026-10-03 12:00')

    const wrong = await recorded('jonas', '2026-10-11 08:00', '2026-10-11 16:00')

    await recorded('jonas', '2026-10-11 08:00', '2026-10-11 09:00', { corrects: wrong })

    // One that belonged to another month: what corrects it is not read here.
    const misplaced = await recorded('jonas', '2026-10-18 08:00', '2026-10-18 12:00')

    await recorded('jonas', '2026-08-17 08:00', '2026-08-17 12:00', { corrects: misplaced })
    await recorded('jonas', '2026-10-13 08:00', '2026-10-13 09:30', { jobId: emergency })
    expect((await month('2026-10')).person?.supplements).toMatchObject([
      { kind: 'sunday', minutes: 60 },
      { kind: 'holiday', minutes: 240 },
      { kind: 'emergency', minutes: 90, taxFreeBasisPoints: 0 },
    ])
  })

  it('hold the days away with the nights the office enters, and what is paid for them', async () => {
    await set('wage.away_day_cents', 1_000)
    await set('wage.away_night_cents', 3_500)
    await recorded('jonas', '2026-11-03 07:00', '2026-11-03 16:30')
    await call('put', `/wages/people/${jonas}/nights/2026-11-10`, 204, {}, office)
    await call('put', `/wages/people/${jonas}/nights/2026-11-11`, 204, {}, office)
    // Said twice, it is one night.
    await call('put', `/wages/people/${jonas}/nights/2026-11-11`, 204, {}, office)

    const { person } = await month('2026-11', office)

    expect(person?.nights).toEqual(['2026-11-10', '2026-11-11'])
    expect(
      person?.daysAway.map((each) => [each.on, each.stay, each.allowanceCents, each.paidCents]),
    ).toEqual([
      ['2026-11-03', 'none', 1_400, 1_000],
      ['2026-11-10', 'edge', 1_400, 3_500],
      ['2026-11-11', 'whole', 2_800, 3_500],
      ['2026-11-12', 'edge', 1_400, 3_500],
    ])
    await call('delete', `/wages/people/${jonas}/nights/2026-11-11`, 204, {}, office)
    expect((await month('2026-11')).person?.daysAway).toHaveLength(3)
  })

  it('give the night over the turn of a month to both of its days', async () => {
    await call('put', `/wages/people/${jonas}/nights/2026-12-31`, 204)
    expect((await month('2026-12')).person?.daysAway).toMatchObject([{ on: '2026-12-31' }])
    expect((await month('2027-01')).person?.daysAway).toMatchObject([{ on: '2027-01-01' }])
  })

  it('come to the same answer in both months for a shift over their turn', async () => {
    // The 30th is one away beside the night before it, and needs none of its hours: those
    // after midnight count for the 1st, which has more than eight with them.
    await call('put', `/wages/people/${jonas}/nights/2026-11-29`, 204)
    await recorded('jonas', '2026-11-30 19:00', '2026-12-01 04:00')
    await recorded('jonas', '2026-12-01 12:00', '2026-12-01 17:00')

    const inNovember = (await month('2026-11')).person
    const inDecember = (await month('2026-12')).person

    expect(inNovember?.nights).toContain('2026-11-29')
    expect(inNovember?.daysAway.slice(-2)).toMatchObject([
      { on: '2026-11-29', stay: 'edge', allowanceCents: 1_400 },
      { on: '2026-11-30', stay: 'edge', allowanceCents: 1_400 },
    ])
    expect(inDecember?.daysAway[0]).toMatchObject({
      on: '2026-12-01',
      stay: 'none',
      minutes: 540,
      allowanceCents: 1_400,
    })
    // A night of the month before that is none of the 1st is not listed here.
    expect(inDecember?.nights).not.toContain('2026-11-29')
    await call('delete', `/wages/people/${jonas}/nights/2026-11-29`, 204)
    // Without it the 30th needs them.
    expect((await month('2026-11')).person?.daysAway.at(-1)).toMatchObject({
      on: '2026-11-30',
      minutes: 540,
    })
    expect((await month('2026-12')).person?.daysAway[0]?.on).not.toBe('2026-12-01')
  })

  it('leave out a night after the last day or before the first, entered before that was said', async () => {
    const nights = ['2026-06-04', '2026-06-10', '2026-06-11']
    const june = async () => {
      const { person } = await month('2026-06')

      // The office still sees every one of them, to take it out.
      expect(person?.nights).toEqual(nights)

      return person?.daysAway.map((each) => each.on)
    }

    for (const night of nights) {
      await call('put', `/wages/people/${jonas}/nights/${night}`, 204)
    }

    await admin.query("update people set left_on = '2026-06-05' where id = $1", [jonas])
    expect(await june()).toEqual(['2026-06-04', '2026-06-05'])
    await admin.query("update people set left_on = null, joined_on = '2026-06-10' where id = $1", [
      jonas,
    ])
    expect(await june()).toEqual(['2026-06-10', '2026-06-11', '2026-06-12'])
    await admin.query('update people set joined_on = null where id = $1', [jonas])

    for (const night of nights) {
      await call('delete', `/wages/people/${jonas}/nights/${night}`, 204)
    }
  })

  it('have what the last day of somebody left to the month after, and nobody else who is gone', async () => {
    const inMay = async () => (await month('2026-05')).person

    await set('wage.holiday_basis_points', 12_500)
    await admin.query("update people set left_on = '2026-04-30' where id = $1", [jonas])
    // Gone with April, and nothing of it is in May.
    expect(await inMay()).toBeUndefined()

    // Into the first of May, a holiday: the hours after midnight are none of April.
    await recorded('jonas', '2026-04-30 20:00', '2026-05-01 02:00')
    expect((await month('2026-04')).person).toMatchObject({ workMinutes: 360, supplements: [] })
    expect(await inMay()).toMatchObject({
      workMinutes: 0,
      supplements: [{ kind: 'high_holiday', minutes: 120 }],
      daysAway: [],
    })
    // Gone the day before that shift, it was not for the business any more.
    await admin.query("update people set left_on = '2026-04-29' where id = $1", [jonas])
    expect(await inMay()).toBeUndefined()

    // The way home from the last night away is a day of May, too.
    await admin.query("update people set left_on = '2026-03-31' where id = $1", [jonas])
    await call('put', `/wages/people/${jonas}/nights/2026-03-31`, 204)
    expect((await month('2026-04')).person).toMatchObject({
      workMinutes: 0,
      supplements: [],
      daysAway: [{ on: '2026-04-01', allowanceCents: 1_400 }],
    })
    expect(await inMay()).toBeUndefined()

    await call('delete', `/wages/people/${jonas}/nights/2026-03-31`, 204)
    await admin.query('update people set left_on = null where id = $1', [jonas])
  })

  it('wait for the deletion of a file, and leave no night behind it', async () => {
    const client = await admin.connect()
    const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid
    // Behind this deletion and no other session.
    const waiting = async () =>
      Number(
        (
          await admin.query<{ waiting: string }>(
            `select count(*) as waiting from pg_stat_activity
              where wait_event_type = 'Lock' and $1 = any(pg_blocking_pids(pid))`,
            [pid],
          )
        ).rows[0]?.waiting,
      )

    try {
      await client.query('begin')
      await client.query('update people set deleted_at = now() where id = $1', [jonas])

      let answered = false
      const night = call('put', `/wages/people/${jonas}/nights/2026-06-20`, 422).finally(() => {
        answered = true
      })
      // Its failure is awaited below.
      night.catch(() => undefined)

      // Counted, as the clock stands: waiting for something else it would never come here.
      for (let tries = 0; !answered && (await waiting()) === 0; tries += 1) {
        if (tries === 200) {
          throw new Error('The night waits, but not for the deletion.')
        }

        await new Promise((resolve) => setTimeout(resolve, 20))
      }

      // Answered by now, it looked past the row instead of waiting for it.
      expect(answered).toBe(false)
      await client.query('commit')
      expect((await night)['message']).toBe('Diese Person gibt es hier nicht.')
      expect(
        (await admin.query("select 1 from nights_away where night_of = '2026-06-20'")).rowCount,
      ).toBe(0)
    } finally {
      // Nothing to take back once it is committed, and a lock left behind otherwise.
      await client.query('rollback')
      client.release()
      await admin.query('update people set deleted_at = null where id = $1', [jonas])
      await admin.query("delete from nights_away where night_of = '2026-06-20'")
    }
  })

  it('refuse a month and a night that are none, and a setting out of its range', async () => {
    await call('get', '/wages/2026-13', 422)
    // Before the rules on supplements and meals begin there is a sentence, too.
    await call('get', '/wages/2019-12', 422)
    await call('get', '/wages/2020-01', 200)
    await call('put', `/wages/people/${jonas}/nights/2026-02-30`, 422)
    await call('put', `/wages/people/${newId()}/nights/2026-11-10`, 422)

    await call('put', `/wages/people/${jonas}/nights/2024-12-31`, 422)
    await call('put', `/wages/people/${jonas}/nights/2028-01-01`, 422)
    await call('put', `/wages/people/${jonas}/nights/2025-01-01`, 204)
    await call('delete', `/wages/people/${jonas}/nights/2025-01-01`, 204)
    // An answer alone would not say that the night is gone.
    const nights = async () =>
      (
        await admin.query<{ night: string }>(
          'select night_of::text as night from nights_away where person_id = $1 and night_of = any($2) order by 1',
          [jonas, ['2025-01-01', '2026-11-20']],
        )
      ).rows.map((row) => row.night)

    expect(await nights()).toEqual([])
    // Who has left spends no night away for the business any more; up to that day it counts.
    await admin.query("update people set left_on = '2026-11-20' where id = $1", [jonas])
    await call('put', `/wages/people/${jonas}/nights/2026-11-21`, 422)
    await call('put', `/wages/people/${jonas}/nights/2026-11-20`, 204)
    expect(await nights()).toEqual(['2026-11-20'])
    await admin.query("update people set left_on = '2026-11-19' where id = $1", [jonas])
    await call('delete', `/wages/people/${jonas}/nights/2026-11-20`, 204)
    expect(await nights()).toEqual([])
    await admin.query('update people set left_on = null where id = $1', [jonas])
    // Nor before the first day; one entered before that was put right can go.
    await admin.query("update people set joined_on = '2026-11-20' where id = $1", [jonas])
    await call('put', `/wages/people/${jonas}/nights/2026-11-19`, 422)
    await call('put', `/wages/people/${jonas}/nights/2026-11-20`, 204)
    await admin.query("update people set joined_on = '2026-11-21' where id = $1", [jonas])
    await call('delete', `/wages/people/${jonas}/nights/2026-11-20`, 204)
    expect(await nights()).toEqual([])
    await admin.query('update people set joined_on = null where id = $1', [jonas])

    for (const [key, value] of [
      ['wage.night_from_minute', 300],
      ['wage.night_until_minute', 800],
      ['wage.night_basis_points', 60_000],
      ['wage.away_day_cents', 200_000],
      ['wage.only_highest', 2],
      ['wage.eves', 2],
    ] as const) {
      await call('post', '/settings/parameters', 400, { key, from: '2026-01-01', value })
    }
  })
})

describe('a holiday', () => {
  const at = async (postalCode: string) => {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation, postal_code)
         select tenant_id, id, 'Anlage', $2 from customers where tenant_id = $1 limit 1`,
      [north.id, postalCode],
    )

    return planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Anlage prüfen' from sites where id = $1`,
      [site],
    )
  }

  it('is one where the work is done, not where the business is', async () => {
    const holiday = async () =>
      (await month('2026-01')).person?.supplements.find((each) => each.kind === 'holiday')?.minutes

    await set('wage.holiday_basis_points', 12_500)
    // Epiphany is a holiday in Baden-Württemberg, where the business is, and none in Hesse.
    await recorded('jonas', '2026-01-06 08:00', '2026-01-06 12:00', { jobId: await at('60311') })
    expect(await holiday()).toBeUndefined()
    await recorded('jonas', '2026-01-06 13:00', '2026-01-06 14:00', { jobId: await at('70173') })
    await recorded('jonas', '2026-01-06 14:00', '2026-01-06 14:30', { jobId: null })
    expect(await holiday()).toBe(90)
  })

  it('is no ordinary Sunday in Hesse, neither at a site there nor for a business there', async () => {
    const sunday = async () =>
      (await month('2026-12')).person?.supplements
        .filter((each) => ['sunday', 'holiday'].includes(String(each.kind)))
        .map((each) => [each.kind, each.taxFreeBasisPoints, each.minutes])

    await set('wage.sunday_basis_points', 5_000)
    await set('wage.holiday_basis_points', 12_500)
    await recorded('jonas', '2026-12-06 08:00', '2026-12-06 12:00', { jobId: await at('60311') })
    expect(await sunday()).toEqual([['sunday', 5_000, 240]])
    await recorded('jonas', '2026-12-13 08:00', '2026-12-13 12:00', { jobId: null })
    await admin.query("update holiday_settings set state = 'DE-HE' where tenant_id = $1", [
      north.id,
    ])
    expect(await sunday()).toEqual([['sunday', 5_000, 480]])
    await admin.query("update holiday_settings set state = 'DE-BW' where tenant_id = $1", [
      north.id,
    ])
  })

  it('abroad names no allowance for meals, for its own is not the one of Germany', async () => {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation, country)
         select tenant_id, id, 'Werk Basel', 'CH' from customers where tenant_id = $1 limit 1`,
      [north.id],
    )
    const basel = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Anlage prüfen' from sites where id = $1`,
      [site],
    )

    await recorded('jonas', '2026-02-10 07:00', '2026-02-10 17:00', { jobId: basel })
    expect((await month('2026-02')).person?.daysAway).toMatchObject([
      { on: '2026-02-10', abroad: true, allowanceCents: 0 },
    ])

    // Back from Basel on the 26th, and at the site here until the evening: that is where the
    // days without an entry are, in the month after too.
    await recorded('jonas', '2026-02-26 06:00', '2026-02-26 09:00', { jobId: basel })
    await recorded('jonas', '2026-02-26 12:00', '2026-02-26 16:00')

    for (const night of ['2026-02-26', '2026-02-27', '2026-02-28']) {
      await call('put', `/wages/people/${jonas}/nights/${night}`, 204)
    }

    expect((await month('2026-03')).person?.daysAway).toContainEqual(
      expect.objectContaining({ on: '2026-03-01', stay: 'edge', abroad: false }),
    )

    // In Basel since the 2nd, without an entry after it: the days are there as long as nobody
    // was at home in between, also in the month after, as this one says of its own.
    const nights = Array.from({ length: 30 }, (_, n) => `2027-03-${String(n + 2).padStart(2, '0')}`)

    await recorded('jonas', '2027-03-02 08:00', '2027-03-02 16:00', { jobId: basel })

    for (const night of nights) {
      await call('put', `/wages/people/${jonas}/nights/${night}`, 204)
    }

    const first = async () =>
      (await month('2027-04')).person?.daysAway.find((each) => each.on === '2027-04-01')

    expect(await first()).toMatchObject({ stay: 'edge', abroad: true, allowanceCents: 0 })
    await call('delete', `/wages/people/${jonas}/nights/2027-03-03`, 204)
    expect((await month('2027-03')).person?.daysAway.at(-1)).toMatchObject({
      on: '2027-03-31',
      abroad: false,
    })
    expect(await first()).toMatchObject({ stay: 'edge', abroad: false, allowanceCents: 1_400 })

    // However long that is: still in Basel two months after the last entry.
    const april = Array.from({ length: 30 }, (_, n) => `2027-04-${String(n + 1).padStart(2, '0')}`)

    for (const night of ['2027-03-03', ...april]) {
      await call('put', `/wages/people/${jonas}/nights/${night}`, 204)
    }

    expect((await month('2027-05')).person?.daysAway).toMatchObject([
      { on: '2027-05-01', stay: 'edge', abroad: true, allowanceCents: 0 },
    ])

    for (const night of april) {
      await call('delete', `/wages/people/${jonas}/nights/${night}`, 204)
    }

    for (const night of nights) {
      await call('delete', `/wages/people/${jonas}/nights/${night}`, 204)
    }
  })

  it('are abroad where only a break names the site there, however long ago somebody was', async () => {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation, country)
         select tenant_id, id, 'Werk Linz', 'AT' from customers where tenant_id = $1 limit 1`,
      [north.id],
    )
    const linz = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Anlage prüfen' from sites where id = $1`,
      [site],
    )
    const journeyTo = async (on: string, jobId: string) => {
      await recorded('jonas', `${on} 06:00`, `${on} 11:00`, { jobId: null, kind: 'travel' })
      await recorded('jonas', `${on} 11:00`, `${on} 12:00`, { jobId, kind: 'break' })
      await recorded('jonas', `${on} 12:00`, `${on} 17:00`, { jobId: null, kind: 'travel' })
    }
    const away = async (of: string) =>
      (await month(of)).person?.daysAway.map((each) => [each.on, each.allowanceCents])

    // Never there before, and there once, with another place since.
    await journeyTo('2026-01-07', linz)
    await recorded('jonas', '2026-01-13 07:00', '2026-01-13 12:00', { jobId: linz })
    await recorded('jonas', '2026-02-10 07:00', '2026-02-10 12:00')
    await journeyTo('2026-05-06', linz)
    await journeyTo('2026-05-07', job)

    expect(await away('2026-01')).toEqual([['2026-01-07', 0]])
    expect(await away('2026-05')).toEqual([
      ['2026-05-06', 0],
      ['2026-05-07', 1_400],
    ])
  })

  it('count the time at the business as none away, where it is the first place of work of the person', async () => {
    await recorded('jonas', '2026-04-14 06:00', '2026-04-14 10:00', { jobId: null })
    await recorded('jonas', '2026-04-14 10:00', '2026-04-14 15:00')

    const april = async () =>
      ((await month('2026-04')).person?.daysAway ?? []).map((each) => each.on)

    // Not said yet, the business is: five hours at the site are not more than eight.
    expect(await april()).toEqual([])
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })
    expect(await april()).toEqual(['2026-04-14'])
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: true })
    expect(await april()).toEqual([])
  })

  it('begin no three months at the business with journeys, which are not there', async () => {
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })

    for (let week = 0; week < 15; week += 1) {
      for (const offset of [0, 1, 2]) {
        const on = new Date(Date.UTC(2026, 0, 5 + week * 7 + offset)).toISOString().slice(0, 10)

        await recorded('jonas', `${on} 07:00`, `${on} 09:00`, { jobId: null, kind: 'travel' })
      }
    }

    await recorded('jonas', '2026-04-15 09:00', '2026-04-15 18:00', { jobId: null })
    expect((await month('2026-04')).person?.daysAway).toMatchObject([
      { on: '2026-04-15', limited: false, allowanceCents: 1_400 },
    ])
  })

  it.each([
    // The job has all of the time that is written down for the business.
    { until: '18:00', limited: false },
    // An hour is left there, and the three months begin.
    { until: '16:00', limited: true },
  ])(
    'begin three months at the business only where time is left beside a job, until $until',
    async ({ until, limited }) => {
      await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })

      for (let week = 0; week < 14; week += 1) {
        for (const offset of [0, 1, 2]) {
          const on = new Date(Date.UTC(2026, 0, 5 + week * 7 + offset)).toISOString().slice(0, 10)

          await recorded('jonas', `${on} 07:00`, `${on} 17:00`, { jobId: null })
          await recorded('jonas', `${on} 07:00`, `${on} 12:00`)
          await recorded('jonas', `${on} 12:00`, `${on} ${until}`)
        }
      }

      // Nine hours at the business: away, unless its three months are over.
      await recorded('jonas', '2026-04-10 07:00', '2026-04-10 16:30', { jobId: null })

      const april = (await month('2026-04')).person?.daysAway ?? []

      expect(april.some((each) => each.on === '2026-04-10')).toBe(!limited)
    },
  )

  it.each([
    { what: 'withdrawn', change: { jobId: null, withdrawn: true } },
    // It was on a job, and later.
    { what: 'corrected', change: {} },
  ])('begin no three months at the business with time $what since', async ({ change }) => {
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })

    for (let week = 0; week < 14; week += 1) {
      for (const offset of [0, 1, 2]) {
        const on = new Date(Date.UTC(2026, 0, 5 + week * 7 + offset)).toISOString().slice(0, 10)
        const wrong = await recorded('jonas', `${on} 07:00`, `${on} 09:00`, { jobId: null })

        await recorded('jonas', `${on} 09:00`, `${on} 11:00`, { ...change, corrects: wrong })
      }
    }

    // Nine hours at the business: away, unless its three months are over.
    await recorded('jonas', '2026-04-10 07:00', '2026-04-10 16:30', { jobId: null })

    const april = (await month('2026-04')).person?.daysAway ?? []

    expect(april.some((each) => each.on === '2026-04-10')).toBe(true)
  })

  it('keep the three months at the business of a month that went out, with the place of work it had', async () => {
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })

    for (let week = 0; week < 14; week += 1) {
      for (const offset of [0, 1, 2]) {
        const on = new Date(Date.UTC(2026, 0, 5 + week * 7 + offset)).toISOString().slice(0, 10)

        await recorded('jonas', `${on} 07:00`, `${on} 17:00`, { jobId: null })
      }
    }

    await recorded('jonas', '2026-04-10 07:00', '2026-04-10 16:30', { jobId: null })
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: true })

    // April went out while it was not: its line says so, whatever holds now.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('set local session_replication_role = replica')
      await client.query(
        `insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, count, salaried, business_is_first_workplace)
         values ($1, $2, $3, '2026-04-01', 'person', 1, false, false)`,
        [north.id, newId(), jonas],
      )
      await client.query('commit')
    } finally {
      // Without effect once it is committed.
      await client.query('rollback')
      client.release()
    }

    const april = (await month('2026-04')).person

    expect(april).toMatchObject({ businessIsFirstWorkplace: false })
    expect((april?.daysAway ?? []).some((each) => each.on === '2026-04-10')).toBe(false)
  })

  // Nothing limits how many somebody records, and every later month reads them all. Asked by
  // what overlaps what, this many took the better part of a minute.
  it('are counted in time by the number of the entries, not by its square', async () => {
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })

    const client = await admin.connect()

    // Past the log, which takes entries one by one.
    try {
      await client.query('begin')
      await client.query('set local session_replication_role = replica')
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, chain_year, started_at, ended_at)
         select $1, 'jonas', k::time_entry_kind, 2026, '2026-01-05 07:00+01'::timestamptz + n * interval '1 second',
                '2026-01-05 17:00+01'::timestamptz
           from generate_series(1, 8000) n, unnest(array['work', 'travel']) k`,
        [north.id],
      )
      await client.query('commit')
    } finally {
      // Without effect once it is committed.
      await client.query('rollback')
      client.release()
    }

    // `Date` stands still in these tests.
    const began = performance.now()

    await month('2026-04')
    expect(performance.now() - began).toBeLessThan(10_000)
  }, 90_000)

  it('name the allowance for a day at the business alone, until its three months are over', async () => {
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })
    await set('wage.away_day_cents', 2_500)

    // Three days of each week in the workshop from the 5th of January on: over from the 5th of April.
    const dayOf = (days: number) => new Date(Date.UTC(2026, 0, 5 + days)).toISOString().slice(0, 10)

    for (let week = 0; week < 15; week += 1) {
      for (const offset of [0, 1, 2]) {
        const on = dayOf(week * 7 + offset)

        await recorded('jonas', `${on} 07:00`, `${on} 16:00`, { jobId: null })
      }
    }

    const daysOf = async (of: string) => (await month(of)).person?.daysAway ?? []

    expect((await daysOf('2026-03')).at(-1)).toMatchObject({
      on: '2026-03-31',
      allowanceCents: 1_400,
      withoutJob: true,
      paidCents: 0,
    })
    expect((await daysOf('2026-04')).map((each) => each.on)).toEqual(['2026-04-01'])
    // The first place of work, and nobody is away there.
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: true })
    expect(await daysOf('2026-03')).toEqual([])
  })

  it('keep the three months at a place running from a start long ago', async () => {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation)
         select tenant_id, id, 'Klinikum Süd' from customers where tenant_id = $1 limit 1`,
      [north.id],
    )
    const works = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Notstrom erweitern' from sites where id = $1`,
      [site],
    )
    const dayOf = (days: number) => new Date(Date.UTC(2023, 0, 2 + days)).toISOString().slice(0, 10)

    // Three days in the first week of 2023, then every Monday, never four weeks away.
    for (const on of [0, 1, 2]) {
      await recorded('jonas', `${dayOf(on)} 07:00`, `${dayOf(on)} 16:30`, { jobId: works })
    }

    for (let week = 1; dayOf(week * 7) < '2024-10-01'; week += 1) {
      await recorded('jonas', `${dayOf(week * 7)} 07:00`, `${dayOf(week * 7)} 16:30`, {
        jobId: works,
      })
    }

    const september = ((await month('2024-09')).person?.daysAway ?? []) as unknown as {
      on: string
      limited: boolean
    }[]

    expect(
      september.filter((each) => ['2024-09-16', '2024-09-23', '2024-09-30'].includes(each.on)),
    ).toEqual([
      expect.objectContaining({ on: '2024-09-16', limited: true }),
      expect.objectContaining({ on: '2024-09-23', limited: true }),
      expect.objectContaining({ on: '2024-09-30', limited: true }),
    ])
  })

  it('begin the three months anew after more than four weeks away, not after four weeks', async () => {
    const works = async (name: string) =>
      planted(
        `with site as (insert into sites (tenant_id, customer_id, designation)
             select tenant_id, id, $2 from customers where tenant_id = $1 limit 1
             returning tenant_id, customer_id, id)
           insert into jobs (tenant_id, customer_id, site_id, kind, designation)
             select tenant_id, customer_id, id, 'project', 'Zähler tauschen' from site`,
        [north.id, name],
      )
    const dayOf = (days: number) => new Date(Date.UTC(2023, 0, 2 + days)).toISOString().slice(0, 10)
    // Three days in the first week, a last day before the time away, and the day after it.
    const [exactly, longer] = [await works('Schule West'), await works('Schule Ost')]

    for (const [jobId, days] of [
      [exactly, [0, 1, 2, 30, 58, 86, 114]],
      [longer, [7, 8, 9, 37, 66, 94, 122]],
    ] as const) {
      for (const on of days) {
        await recorded('jonas', `${dayOf(on)} 07:00`, `${dayOf(on)} 16:30`, { jobId })
      }
    }

    const limited = async (on: string) =>
      (await month(on.slice(0, 7))).person?.daysAway.find((each) => each.on === on)

    // Never more than 28 days between two of them: the first week still counts.
    expect(await limited(dayOf(114))).toMatchObject({ limited: true })
    // 29 days once, and no week with three days since.
    expect(await limited(dayOf(122))).toMatchObject({ limited: false })

    // The 24 hours over the night the clocks go forward are on three days: with the Monday,
    // which has half an hour of them, there are three in its week.
    const spring = await works('Schule Süd')

    for (const [from, until] of [
      ['2025-03-29 23:30', '2025-03-31 00:30'],
      ...['2025-04-01', '2025-04-02', '2025-04-28', '2025-05-26', '2025-06-23', '2025-07-21'].map(
        (on) => [`${on} 07:00`, `${on} 16:30`] as const,
      ),
    ] as const) {
      await recorded('jonas', from, until, { jobId: spring })
    }

    expect(await limited('2025-07-21')).toMatchObject({ limited: true })
  })

  it('count a shift past midnight for both of its days at a place, for the three months there', async () => {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation)
         select tenant_id, id, 'Umspannwerk Nord' from customers where tenant_id = $1 limit 1`,
      [north.id],
    )
    const works = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Schaltanlage tauschen' from sites where id = $1`,
      [site],
    )
    const dayOf = (days: number) => new Date(Date.UTC(2026, 2, 2 + days)).toISOString().slice(0, 10)

    // Monday and Wednesday from eight in the evening to six: four days there each week.
    for (let week = 0; week < 18; week += 1) {
      for (const offset of [0, 2]) {
        const on = week * 7 + offset

        await recorded('jonas', `${dayOf(on)} 20:00`, `${dayOf(on + 1)} 06:00`, { jobId: works })
      }
    }

    const limited = async (of: string) =>
      (
        ((await month(of)).person?.daysAway ?? []) as unknown as {
          on: string
          limited: boolean
        }[]
      ).map((each) => [each.on, each.limited])

    // Each shift counts for the day with its greater part, the one after midnight.
    expect(await limited('2026-03')).toEqual(
      ['03', '05', '10', '12', '17', '19', '24', '26', '31'].map((day) => [
        `2026-03-${day}`,
        false,
      ]),
    )
    expect((await limited('2026-06')).filter(([on]) => String(on) > '2026-06-05')).toEqual([
      ['2026-06-09', true],
      ['2026-06-11', true],
      ['2026-06-16', true],
      ['2026-06-18', true],
      ['2026-06-23', true],
      ['2026-06-25', true],
      ['2026-06-30', true],
    ])
  })

  it('and a late night pay what a holiday and a night pay, where their own is emptied', async () => {
    await set('wage.night_basis_points', 2_500, '2027-01-01')
    await set('wage.holiday_basis_points', 10_000, '2027-01-01')

    for (const key of ['wage.night_late_basis_points', 'wage.high_holiday_basis_points']) {
      await set(key, 4_000, '2027-01-01')
      await set(key, 0, '2027-06-01')
    }

    await recorded('jonas', '2027-12-25 22:00', '2027-12-26 02:00')

    const rows = (await call('get', '/wages/2027-12', 200)) as unknown as {
      people: { name: string; supplements: { kind: string; basisPoints: number }[] }[]
    }

    expect(
      rows.people
        .find((each) => each.name === 'Jonas Monteur')
        ?.supplements.map((each) => [each.kind, each.basisPoints]),
    ).toEqual([
      ['night', 2_500],
      ['night_late', 2_500],
      ['high_holiday', 10_000],
    ])
  })

  it('and the afternoons of the eves are paid like that only from the day the business says so', async () => {
    const eves = async (of: string) =>
      (await month(of)).person?.supplements
        .filter((each) => ['holiday', 'high_holiday'].includes(String(each.kind)))
        .map((each) => [each.kind, each.minutes])

    await set('wage.holiday_basis_points', 12_500)
    // From noon to four, paid from two on.
    await set('wage.eves', 1, '2026-12-24')
    await recorded('jonas', '2026-12-24 12:00', '2026-12-24 16:00')
    expect(await eves('2026-12')).toEqual([['high_holiday', 120]])
    await set('wage.eves', 0, '2027-01-01')

    for (const on of ['2027-12-24', '2027-12-31']) {
      await recorded('jonas', `${on} 12:00`, `${on} 16:00`)
    }

    // Christmas itself is paid all the same.
    await recorded('jonas', '2027-12-25 22:00', '2027-12-26 02:00')
    expect(await eves('2027-12')).toEqual([['high_holiday', 240]])
    await set('wage.eves', 1, '2027-12-25')
    expect(await eves('2027-12')).toEqual([
      ['holiday', 120],
      ['high_holiday', 240],
    ])
  })
})

describe('the visits the months look at', () => {
  /** A site of its own with a job there, in Germany where nothing else is said. */
  async function placed(name: string, country = 'DE') {
    const site = await planted(
      `insert into sites (tenant_id, customer_id, designation, country)
         select tenant_id, id, $2, $3 from customers where tenant_id = $1 limit 1`,
      [north.id, name, country],
    )
    const jobId = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         select tenant_id, customer_id, id, 'project', 'Zähler tauschen' from sites where id = $1`,
      [site],
    )

    return { site, jobId }
  }

  /** What is read for March of 2026, by who was where: the day, whether abroad, and until when. */
  async function read() {
    const found = await database.forTenant(
      { tenantId: north.id as TenantId, userId: 'test' },
      (tx) => wageVisits(tx, '2026-03-01' as IsoDate, '2026-03-31' as IsoDate),
    )

    return (userId: string, site: string) =>
      (found.get(userId) ?? [])
        .filter((each) => each.siteId === site)
        .toSorted((left, right) => (left.on < right.on ? -1 : 1))
        .map((each) => [
          each.on,
          each.abroad,
          new Date((each.until ?? 0) * 1000).toISOString().slice(0, 16),
        ])
  }

  const daysAt = (visits: unknown[][]) => visits.map(([on]) => on)

  it('are the days of work and of journeys that count, by the clock of Germany', async () => {
    const [berg, wien] = [await placed('Haus Nord'), await placed('Haus Wien', 'AT')]
    const at = { jobId: berg.jobId }

    // Twice on a day, the later one first: it ends with the last of them.
    await recorded('jonas', '2026-03-02 13:00', '2026-03-02 17:00', at)
    await recorded('jonas', '2026-03-02 07:00', '2026-03-02 12:00', at)
    // A journey counts, a break does not.
    await recorded('jonas', '2026-03-03 07:00', '2026-03-03 08:00', { ...at, kind: 'travel' })
    await recorded('jonas', '2026-03-04 12:00', '2026-03-04 12:30', { ...at, kind: 'break' })
    // Put right to another day, taken out, and deleted.
    const wrong = await recorded('jonas', '2026-03-05 07:00', '2026-03-05 16:00', at)
    const never = await recorded('jonas', '2026-03-07 07:00', '2026-03-07 16:00', at)

    await recorded('jonas', '2026-03-08 07:00', '2026-03-08 16:00', { ...at, deleted: true })
    await recorded('jonas', '2026-03-06 07:00', '2026-03-06 16:00', { ...at, corrects: wrong })
    await recorded('jonas', '2026-03-07 07:00', '2026-03-07 16:00', {
      ...at,
      corrects: never,
      withdrawn: true,
    })
    // Past midnight on both days, up to midnight on the one, and from after it on the other.
    await recorded('jonas', '2026-03-10 22:00', '2026-03-11 02:00', at)
    await recorded('jonas', '2026-03-13 18:00', '2026-03-14 00:00', at)
    await recorded('jonas', '2026-03-17 00:15', '2026-03-17 00:45', at)
    // The week the month ends in is read to its end, and not the one after it.
    await recorded('jonas', '2026-04-05 07:00', '2026-04-05 16:00', at)
    await recorded('jonas', '2026-04-09 07:00', '2026-04-09 16:00', at)
    await recorded('jonas', '2026-03-20 07:00', '2026-03-20 16:00', { jobId: wien.jobId })

    const visits = await read()

    expect(visits('jonas', berg.site)).toEqual([
      ['2026-03-02', false, '2026-03-02T16:00'],
      ['2026-03-03', false, '2026-03-03T07:00'],
      ['2026-03-06', false, '2026-03-06T15:00'],
      ['2026-03-10', false, '2026-03-11T01:00'],
      ['2026-03-11', false, '2026-03-11T01:00'],
      ['2026-03-13', false, '2026-03-13T23:00'],
      ['2026-03-17', false, '2026-03-16T23:45'],
      ['2026-04-05', false, '2026-04-05T14:00'],
    ])
    expect(visits('jonas', wien.site)).toEqual([['2026-03-20', true, '2026-03-20T15:00']])
  })

  it('go back to the last longer time without the place, for each person and place', async () => {
    await planted(
      "insert into people (tenant_id, name, user_id) values ($1, 'Petra Prüfer', 'test')",
      [north.id],
    )

    const [school, hall, mill, tower] = [
      await placed('Schule'),
      await placed('Halle'),
      await placed('Mühle'),
      await placed('Turm'),
    ]
    const was = async (userId: string, { jobId }: { jobId: string }, days: readonly string[]) => {
      for (const on of days) {
        await recorded(userId, `${on} 07:00`, `${on} 16:00`, { jobId })
      }
    }

    // Read from the 20th of January on, 40 days before the month, and further back from there:
    // the 29 days in October end what was before, 28 days do not.
    const since = [
      '2025-10-31',
      '2025-11-28',
      '2025-12-26',
      '2026-01-18',
      '2026-01-28',
      '2026-03-02',
    ]

    await was('jonas', school, ['2025-10-01', '2025-10-02', ...since])
    // Away for long only since then: the month may still look at what was before.
    await was('jonas', hall, ['2026-01-10', '2026-02-15', '2026-03-05'])
    // Left on that very day, and between it and the month.
    await was('jonas', mill, ['2026-01-20'])
    await was('jonas', tower, ['2026-01-25'])

    // Nobody was there since, and it is not where they were last.
    const early = await placed('Garage')

    await was('jonas', early, ['2025-10-15', '2026-01-19'])
    // The other person was at the same places on other days, and somewhere last, long ago.
    await was('test', school, ['2025-10-15'])
    await was('test', mill, ['2025-11-02'])
    await was('test', early, ['2025-11-03'])
    await was('test', hall, ['2026-03-04'])

    const visits = await read()

    expect(daysAt(visits('jonas', school.site))).toEqual(since)
    expect(daysAt(visits('jonas', hall.site))).toEqual(['2026-01-10', '2026-02-15', '2026-03-05'])
    expect(daysAt(visits('jonas', mill.site))).toEqual(['2026-01-20'])
    expect(daysAt(visits('jonas', tower.site))).toEqual(['2026-01-25'])
    expect(visits('jonas', early.site)).toEqual([])
    expect(visits('test', school.site)).toEqual([])
    expect(visits('test', mill.site)).toEqual([])
    // Whoever stays there overnight is there still, however long ago they came.
    expect(daysAt(visits('test', early.site))).toEqual(['2025-11-03'])
    expect(daysAt(visits('test', hall.site))).toEqual(['2026-03-04'])
  })
})

describe('who may', () => {
  it('read the month: whoever reads the time of others; enter a night: whoever keeps absences', async () => {
    const reader = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: [],
      rights: ['time.read'],
    })

    await call('get', '/wages/2026-10', 403, {}, technician)
    await recorded('jonas', '2026-10-05 08:00', '2026-10-05 10:00')
    expect((await month('2026-10', reader)).person).toMatchObject({ workMinutes: 120 })
    await call('put', `/wages/people/${jonas}/nights/2026-11-20`, 403, {}, reader)
    await call('delete', `/wages/people/${jonas}/nights/2026-11-20`, 403, {}, technician)
    await call('delete', `/wages/people/${jonas}/nights/2026-11-20`, 403, {}, reader)
  })

  it('sees nobody of another business, and enters nothing there', async () => {
    const answer = (await call('get', '/wages/2026-10', 200, {}, elsewhere)) as unknown as {
      people: { name: string }[]
    }

    expect(answer.people.map((each) => each.name)).toEqual(['Frida Fremd'])
    await call('put', `/wages/people/${foreign}/nights/2026-11-10`, 422)
    // A file without an access has no time, and so no night away either.
    const unlinked = await planted(
      "insert into people (tenant_id, name) values ($1, 'Ohne Zugang')",
      [north.id],
    )

    expect(
      String((await call('put', `/wages/people/${unlinked}/nights/2026-11-10`, 422)).message),
    ).toContain('nur für eine Akte mit Zugang')
  })
})
