import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { IsoDate } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { educationLeaveRule } from '@opengewerk/domain/education-leave'

import { holidaysOf } from '../absences/absences.js'
import { grantDeemedEducationLeave } from '../absences/education-leave.js'
import { runDeadlineCycle } from '../deadlines/engine.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * Leave for further education as a kind of absence (#1294): asked for like
 * leave, counted against the law of the state the person works in and not
 * against the leave of the year, refused where the state has no such law,
 * and no longer turned down once the law counts it as granted, which the
 * pass over every business then writes down.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Kohm GmbH' }

let admin: Pool
let database: Database
let app: INestApplication

const owner = as(north.id, 'owner')
const office = as(north.id, 'office')
const technician = as(north.id, 'technician')
const anna = JSON.stringify({ userId: 'anna', tenantId: north.id, roles: ['technician'] })

let annasFile = ''

function http() {
  return request(app.getHttpServer())
}

async function send(
  method: 'post' | 'put' | 'patch' | 'delete',
  path: string,
  body: Record<string, unknown> = {},
  who = owner,
  status = method === 'post' ? 201 : method === 'delete' ? 204 : 200,
) {
  const answer = await http()[method](path).set('x-test-identity', who).send(body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Record<string, unknown> & { id: string; message?: string }
}

async function get(path: string, who = owner) {
  const answer = await http().get(path).set('x-test-identity', who).expect(200)

  return answer.body as Record<string, unknown>
}

const course = (firstDay: string, lastDay: string) => ({
  kind: 'education_leave',
  firstDay,
  lastDay,
  startsAtNoon: false,
  endsAtNoon: false,
})

/**
 * Moves the day a request was made, as if it had been asked for then, with
 * the last day for an answer it would have been given in Baden-Württemberg:
 * four weeks after.
 */
async function askedOn(id: string, day: string) {
  await admin.query(
    `update absences set created_at = ($2::date + time '09:00') at time zone 'Europe/Berlin',
                         answer_by = $2::date + 28
      where id = $1`,
    [id, day],
  )
}

/** Until a statement starting like that waits for a lock another connection holds. */
async function waitingForALock(statement: string) {
  for (let tries = 0; tries < 250; tries += 1) {
    const { rows } = await admin.query<{ waiting: string }>(
      `select count(*) as waiting from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database()
          and pid <> pg_backend_pid() and query like $1`,
      [`${statement}%`],
    )

    if (Number(rows[0]?.waiting) > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error(`Nothing came to wait: ${statement}`)
}

async function answerByOf(id: string) {
  const { rows } = await admin.query<{ day: string | null }>(
    'select answer_by::text as day from absences where id = $1',
    [id],
  )

  return rows[0]?.day ?? null
}

async function stateOf(id: string) {
  const { rows } = await admin.query<{ state: string; decided_by: string | null }>(
    'select state, decided_by from absences where id = $1',
    [id],
  )

  return rows[0]
}

async function takeOut(id: string) {
  await send('delete', `/absences/${id}`, {}, office)
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('test', 'Moritz Kohm', 'info@example.de'),
       ('anna', 'Anna Weber', 'a.weber@example.de')`,
  )
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values ($1, 'test', '{owner}'), ($1, 'anna', '{technician}')`,
    [north.id],
  )

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()

  annasFile = (
    await send('post', '/people', {
      name: 'Anna Weber',
      userId: 'anna',
      joinedOn: '2023-03-01',
      workingTime: {
        validFrom: '2023-03-01',
        mondayMinutes: 480,
        tuesdayMinutes: 480,
        wednesdayMinutes: 480,
        thursdayMinutes: 480,
        fridayMinutes: 480,
        saturdayMinutes: 0,
        sundayMinutes: 0,
      },
    })
  ).id
  await send('put', '/holidays', { state: 'DE-BW', local: [] })
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a request for leave for further education', () => {
  it('is asked for by the person and listed with its terms and what is left of the period', async () => {
    const asked = await send('post', '/absences/mine', course('2027-03-08', '2027-03-12'), anna)

    expect([asked['kind'], asked['state']]).toEqual(['education_leave', 'requested'])

    // Four weeks from today in Baden-Württemberg, counted here on its own, and
    // on to the next working day from a weekend or a holiday.
    const isHoliday = holidaysOf({ state: 'DE-BW', local: [] })
    const last = new Date(`${todayInGermany()}T12:00:00Z`)

    last.setUTCDate(last.getUTCDate() + 28)

    while (
      [0, 6].includes(last.getUTCDay()) ||
      isHoliday(last.toISOString().slice(0, 10) as IsoDate)
    ) {
      last.setUTCDate(last.getUTCDate() + 1)
    }

    expect(await answerByOf(asked.id)).toBe(last.toISOString().slice(0, 10))

    const listed = (
      (await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]
    ).find((one) => one['id'] === asked.id)
    const today = todayInGermany()

    expect(listed).toMatchObject({
      kind: 'education_leave',
      leaveHalfDays: 10,
      entitledHalfDays: 10,
      restAfterHalfDays: 0,
      terms: {
        announceBy: '2027-01-04',
        late: today > '2027-01-04',
        early: false,
        source: '§§ 3, 4 und 7 BzG BW',
      },
    })

    await send('delete', `/absences/mine/${asked.id}`, {}, anna)
  })

  it('keeps and shows as the last day for an answer none of the holidays of the business', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T09:00:00Z') })

    try {
      // Four weeks after the 1st of March 2027 is Easter Monday.
      const counted = await get(
        '/absences/mine/days?kind=education_leave&firstDay=2027-10-04&lastDay=2027-10-05',
        anna,
      )
      const asked = await send('post', '/absences/mine', course('2027-10-04', '2027-10-05'), anna)

      expect(counted).toMatchObject({ education: { terms: { answerBy: '2027-03-30' } } })
      expect(await answerByOf(asked.id)).toBe('2027-03-30')
      await send('delete', `/absences/mine/${asked.id}`, {}, anna)
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the holidays of the state whose law it is while the business has set none', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T09:00:00Z') })

    try {
      await admin.query('update holiday_settings set deleted_at = now()')
      await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BW' }, office)

      const counted = await get(
        '/absences/mine/days?kind=education_leave&firstDay=2027-10-04&lastDay=2027-10-05',
        anna,
      )
      const asked = await send('post', '/absences/mine', course('2027-10-04', '2027-10-05'), anna)

      // Four weeks after the 1st of March 2027 is Easter Monday.
      expect(counted).toMatchObject({ education: { terms: { answerBy: '2027-03-30' } } })
      expect(await answerByOf(asked.id)).toBe('2027-03-30')
      await send('delete', `/absences/mine/${asked.id}`, {}, anna)
    } finally {
      await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
      await admin.query('update holiday_settings set deleted_at = null')
      vi.useRealTimers()
    }
  })

  it('takes the law and its holidays from one reading of where the business is', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-04-29T09:00:00Z') })
    const holder = await admin.connect()

    try {
      // Holds the request between the two: after it read where the business
      // is, before it knows whether the person has a state of their own.
      await holder.query('begin')
      await holder.query('lock table person_work_states in access exclusive mode')

      const asking = send('post', '/absences/mine', course('2027-10-04', '2027-10-05'), anna)

      await waitingForALock('select "state" from "person_work_states"')
      await admin.query(`update holiday_settings set state = 'DE-HB'`)
      await holder.query('commit')

      const asked = await asking

      // Four weeks after the 29th of April 2027 is Corpus Christi, a holiday
      // in Baden-Württemberg and not in Bremen.
      expect(await answerByOf(asked.id)).toBe('2027-05-28')
      await send('delete', `/absences/mine/${asked.id}`, {}, anna)
    } finally {
      await holder.query('rollback')
      holder.release()
      await admin.query(`update holiday_settings set state = 'DE-BW'`)
      vi.useRealTimers()
    }
  })

  it('shows the person what begins after the year, until they take it back, and nothing of others', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-19T09:00:00Z') })

    // A colleague in the same business with days after the year as well.
    const colleague = await send('post', '/people', { name: 'Ben Krause', joinedOn: '2024-01-01' })
    const theirs = await send(
      'post',
      '/absences',
      { personId: colleague.id, ...course('2027-02-01', '2027-02-05'), kind: 'sickness' },
      office,
    )

    try {
      const asked = await send('post', '/absences/mine', course('2027-06-07', '2027-06-08'), anna)
      const leave = await send(
        'post',
        '/absences/mine',
        { ...course('2028-01-03', '2028-01-07'), kind: 'vacation' },
        anna,
      )
      const around = await send(
        'post',
        '/absences/mine',
        { ...course('2026-12-30', '2027-01-04'), kind: 'vacation' },
        anna,
      )
      // Over three years, whose middle one has holidays too.
      const long = await send(
        'post',
        '/absences/mine',
        { ...course('2028-12-01', '2030-01-31'), kind: 'vacation' },
        anna,
      )
      const idsIn = (year: Record<string, unknown>, list: string) =>
        (year[list] as { id: string }[]).map((one) => one.id)
      const own = await get('/absences/mine?year=2026', anna)

      expect(idsIn(own, 'later')).toEqual([asked.id, leave.id, long.id])
      // What reaches into the next year began in this one, and stands there.
      expect(idsIn(own, 'absences')).toContain(around.id)
      expect(own['later']).toMatchObject([
        // Four weeks after the 19th of December 2026 is a Saturday.
        { kind: 'education_leave', leaveHalfDays: 4, terms: { answerBy: '2027-01-18' } },
        // Epiphany 2028 is a Thursday.
        { kind: 'vacation', leaveHalfDays: 8, holidays: 1 },
        // Two of December 2028, twelve of 2029, two of January 2030.
        { kind: 'vacation', holidays: 16 },
      ])
      expect(idsIn(await get('/absences/mine?year=2027', anna), 'later')).toEqual([
        leave.id,
        long.id,
      ])

      for (const one of [asked, leave, around, long]) {
        await send('delete', `/absences/mine/${one.id}`, {}, anna)
      }

      expect(idsIn(await get('/absences/mine?year=2026', anna), 'later')).toEqual([])
    } finally {
      await takeOut(theirs.id)
      vi.useRealTimers()
    }
  })

  it('takes from its period only the days within it', async () => {
    // Thursday 30.12.2027 to Tuesday 04.01.2028: two working days in 2027, two in 2028.
    const asked = await send('post', '/absences/mine', course('2027-12-30', '2028-01-04'), anna)
    const listed = (
      (await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]
    ).find((one) => one['id'] === asked.id)

    expect(listed).toMatchObject({ leaveHalfDays: 8, entitledHalfDays: 10, restAfterHalfDays: 6 })
    await send('delete', `/absences/mine/${asked.id}`, {}, anna)
  })

  it('counts against its period and not against the leave of the year', async () => {
    const entered = await send(
      'post',
      '/absences',
      { ...course('2027-03-08', '2027-03-12'), personId: annasFile },
      office,
    )
    const year = await get(`/absences/people/${annasFile}?year=2027`, office)

    expect((year['leave'] as Record<string, number>)['approvedHalfDays']).toBe(0)
    expect(year['education']).toMatchObject({
      state: 'DE-BW',
      own: false,
      period: { from: '2027-01-01', to: '2027-12-31' },
      entitledHalfDays: 10,
      approvedHalfDays: 10,
      restHalfDays: 0,
      waitedOn: '2024-03-01',
    })
    // What the law says beyond its numbers, whole, as the package ships it: in
    // Baden-Württemberg the small employer as a reason to turn a course down,
    // and the exception of the arbitration board.
    const note = educationLeaveRule('DE-BW', '2027-03-08')?.note

    expect(note).toContain('weniger als zehn Personen')
    expect(note).toContain('Schiedsstelle')
    expect(
      ((year['education'] as Record<string, unknown>)['law'] as Record<string, unknown>)['note'],
    ).toBe(note)

    await takeOut(entered.id)
  })

  it('shares no day with leave', async () => {
    const leave = await send(
      'post',
      '/absences/mine',
      { ...course('2027-04-12', '2027-04-14'), kind: 'vacation' },
      anna,
    )
    const refused = await send(
      'post',
      '/absences/mine',
      course('2027-04-14', '2027-04-16'),
      anna,
      409,
    )

    expect(refused.message).toBe('An diesen Tagen ist schon Urlaub eingetragen oder beantragt.')
    await send('delete', `/absences/mine/${leave.id}`, {}, anna)
  })

  it('counts a course the office changes once, as its new days', async () => {
    const entered = await send(
      'post',
      '/absences',
      { ...course('2027-03-08', '2027-03-12'), personId: annasFile },
      office,
    )
    const span =
      'kind=education_leave&firstDay=2027-03-08&lastDay=2027-03-12&startsAtNoon=false&endsAtNoon=false'

    expect(
      await get(`/absences/people/${annasFile}/days?${span}&except=${entered.id}`, office),
    ).toMatchObject({ leaveHalfDays: 10, restAfterHalfDays: 0 })
    expect(await get(`/absences/people/${annasFile}/days?${span}`, office)).toMatchObject({
      restAfterHalfDays: -10,
    })
    await takeOut(entered.id)
  })

  it('counts the period of a course the office moves without the course itself', async () => {
    // Brandenburg counts two years from the year of the first leave.
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BB' }, office)

    const first = await send(
      'post',
      '/absences',
      { ...course('2027-03-08', '2027-03-09'), personId: annasFile },
      office,
    )
    const later = await send(
      'post',
      '/absences',
      { ...course('2029-03-05', '2029-03-06'), personId: annasFile },
      office,
    )

    try {
      const moved = await get(
        `/absences/people/${annasFile}/days?kind=education_leave&firstDay=2028-03-06&lastDay=2028-03-07&startsAtNoon=false&endsAtNoon=false&except=${first.id}`,
        office,
      )

      expect(moved).toMatchObject({
        education: { facts: { period: { from: '2028-01-01', to: '2029-12-31' } } },
      })
    } finally {
      await takeOut(first.id)
      await takeOut(later.id)
      await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
    }
  })

  it('counts leave the office changes once as well, as its new days', async () => {
    const entered = await send(
      'post',
      '/absences',
      { ...course('2027-04-05', '2027-04-09'), kind: 'vacation', personId: annasFile },
      office,
    )
    const span =
      'kind=vacation&firstDay=2027-04-05&lastDay=2027-04-09&startsAtNoon=false&endsAtNoon=false'
    // No entitlement for 2027: what is left is what goes below nothing.
    const once = await get(
      `/absences/people/${annasFile}/days?${span}&except=${entered.id}`,
      office,
    )
    const twice = await get(`/absences/people/${annasFile}/days?${span}`, office)

    expect(Number(twice['restAfterHalfDays']) - Number(once['restAfterHalfDays'])).toBe(
      -Number(once['leaveHalfDays']),
    )
    await takeOut(entered.id)
  })

  it('counts a span before it is asked for, with the terms and what is left after it', async () => {
    const counted = await get(
      '/absences/mine/days?kind=education_leave&firstDay=2027-03-08&lastDay=2027-03-09',
      anna,
    )

    expect(counted).toMatchObject({
      leaveHalfDays: 4,
      restAfterHalfDays: 6,
      education: { facts: { state: 'DE-BW' }, terms: { announceBy: '2027-01-04' } },
    })
  })
})

describe('the state a person works in', () => {
  // Back to the state of the business after each, also when an expectation failed.
  afterEach(async () => {
    await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
  })

  it('is set for the person by whoever keeps absences, and its law holds', async () => {
    await http()
      .put(`/absences/people/${annasFile}/state`)
      .set('x-test-identity', technician)
      .send({ state: 'DE-NW' })
      .expect(403)
    expect(
      (await get(`/absences/people/${annasFile}?year=2027`, office))['education'],
    ).toMatchObject({ state: 'DE-BW', own: false })
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-XX' }, office, 400)
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-NW' }, office)

    const year = await get(`/absences/people/${annasFile}?year=2027`, office)

    expect(year['education']).toMatchObject({ state: 'DE-NW', own: true })
    expect(
      ((year['education'] as Record<string, unknown>)['law'] as Record<string, unknown>)[
        'smallEmployer'
      ],
    ).toContain('§§ 3 bis 5 und 12a AWbG')

    await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
    // Baden-Württemberg names grounds to turn a request down, and no small employer (#1314).
    expect(
      (await get(`/absences/people/${annasFile}?year=2027`, office))['education'],
    ).toMatchObject({
      law: {
        smallEmployer: null,
        refusals: [
          expect.stringContaining('weniger als 10 Personen') as unknown,
          expect.stringContaining('10 % der Bildungszeit') as unknown,
        ],
      },
    })
    expect(
      (await get(`/absences/people/${annasFile}?year=2027`, office))['education'],
    ).toMatchObject({ state: 'DE-BW', own: false })
  })

  it('without a law gives no leave for further education, asked for or entered', async () => {
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BY' }, office)

    const asked = await send(
      'post',
      '/absences/mine',
      course('2027-05-03', '2027-05-04'),
      anna,
      400,
    )
    const entered = await send(
      'post',
      '/absences',
      { ...course('2027-05-03', '2027-05-04'), personId: annasFile },
      office,
      400,
    )

    expect([asked.message, entered.message]).toEqual([
      'In Bayern gibt es keinen Bildungsurlaub nach einem Gesetz, das OpenGewerk kennt.',
      'In Bayern gibt es keinen Bildungsurlaub nach einem Gesetz, das OpenGewerk kennt.',
    ])
    await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
  })

  it('with a law still to come says from when it gives leave, and names the law', async () => {
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-SN' }, office)

    expect((await get('/absences/mine?year=2026', anna))['education']).toMatchObject({
      state: 'DE-SN',
      law: null,
      ahead: { from: '2027-01-01', law: { days: 3, noticeWeeks: 12 } },
    })
    expect((await get('/absences/mine?year=2027', anna))['education']).toMatchObject({
      law: { days: 3 },
      ahead: null,
    })

    const refusedFor = async (state: string, firstDay: string, lastDay: string) => {
      await send('put', `/absences/people/${annasFile}/state`, { state }, office)

      return (
        await send(
          'post',
          '/absences',
          { ...course(firstDay, lastDay), personId: annasFile },
          office,
          400,
        )
      ).message
    }

    expect(await refusedFor('DE-SN', '2026-03-02', '2026-03-03')).toBe(
      'Für Sachsen kennt OpenGewerk ein Gesetz über Bildungsurlaub erst ab dem 01.01.2027.',
    )
    // Hessen had a law long before the version in the package, which is why
    // the sentence says what is known and not since when there is a claim.
    expect(await refusedFor('DE-HE', '2022-11-07', '2022-11-08')).toBe(
      'Für Hessen kennt OpenGewerk ein Gesetz über Bildungsurlaub erst ab dem 01.01.2023.',
    )
  })
})

describe('a request the office did not answer in time', () => {
  it('can no longer be turned down, but still be approved', async () => {
    const asked = await send('post', '/absences/mine', course('2027-06-07', '2027-06-08'), anna)

    // Four weeks for an answer in Baden-Württemberg: asked on 01.10.2026, the last day was 29.10.2026.
    await askedOn(asked.id, '2026-10-01')

    const refused = await send(
      'post',
      `/absences/${asked.id}/reject`,
      { answer: 'Zu viel los.' },
      office,
      400,
    )

    expect(refused.message).toBe(
      'Dieser Bildungsurlaub gilt seit 30.10.2026 als bewilligt, weil bis dahin keine Ablehnung kam. Ablehnen lässt er sich nicht mehr.',
    )
    expect((await stateOf(asked.id))?.state).toBe('requested')

    await send('post', `/absences/${asked.id}/approve`, {}, office)
    await takeOut(asked.id)
  })

  it('can be turned down on the last day for an answer', async () => {
    const asked = await send('post', '/absences/mine', course('2027-06-21', '2027-06-22'), anna)
    const fourWeeksAgo = new Date(`${todayInGermany()}T12:00:00Z`)

    fourWeeksAgo.setUTCDate(fourWeeksAgo.getUTCDate() - 28)
    await askedOn(asked.id, fourWeeksAgo.toISOString().slice(0, 10))
    expect(
      (
        await admin.query<{ day: string }>(
          'select answer_by::text as day from absences where id = $1',
          [asked.id],
        )
      ).rows[0]?.day,
    ).toBe(todayInGermany())

    await send('post', `/absences/${asked.id}/reject`, { answer: 'Zu viel los.' }, office)
    expect((await stateOf(asked.id))?.state).toBe('rejected')
  })

  it('cannot be taken back by the person once it counts as granted', async () => {
    const asked = await send('post', '/absences/mine', course('2027-06-07', '2027-06-08'), anna)

    await askedOn(asked.id, '2026-10-01')
    await send('delete', `/absences/mine/${asked.id}`, {}, anna, 400)
    expect((await stateOf(asked.id))?.state).toBe('requested')
    await takeOut(asked.id)
  })

  it('can be turned down while the last day for an answer is still to come', async () => {
    const asked = await send('post', '/absences/mine', course('2027-06-14', '2027-06-15'), anna)

    await send('post', `/absences/${asked.id}/reject`, { answer: 'Zu viel los.' }, office)
    expect((await stateOf(asked.id))?.state).toBe('rejected')
  })

  it('is approved by the pass over the business once that day is over, and only then', async () => {
    const late = await send('post', '/absences/mine', course('2027-07-05', '2027-07-06'), anna)
    const inTime = await send('post', '/absences/mine', course('2027-07-12', '2027-07-13'), anna)

    await askedOn(late.id, '2026-10-01')

    expect(await grantDeemedEducationLeave(database, north.id, new Date())).toEqual([late.id])
    expect(await stateOf(late.id)).toEqual({ state: 'approved', decided_by: null })
    expect((await stateOf(inTime.id))?.state).toBe('requested')

    await takeOut(late.id)
    await send('delete', `/absences/mine/${inTime.id}`, {}, anna)
  })

  it('keeps its last day for an answer when the state of the person changes afterwards', async () => {
    const asked = await send('post', '/absences/mine', course('2027-06-28', '2027-06-29'), anna)

    expect(await answerByOf(asked.id)).not.toBeNull()
    await askedOn(asked.id, '2026-10-01')
    // Bayern knows no such leave; the fiction begun under the law of Baden-Württemberg stays.
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BY' }, office)

    try {
      expect(await answerByOf(asked.id)).toBe('2026-10-29')

      const listed = (
        (await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]
      ).find((one) => one['id'] === asked.id)

      // The terms follow the law the request was asked for under.
      expect(listed).toMatchObject({
        terms: { answerBy: '2026-10-29', source: '§§ 3, 4 und 7 BzG BW' },
      })

      // A request without that state, from before it was kept, still shows its day.
      await admin.query('update absences set law_state = null where id = $1', [asked.id])

      const withoutState = (
        (await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]
      ).find((one) => one['id'] === asked.id)

      expect(withoutState).toMatchObject({ terms: { answerBy: '2026-10-29', announceBy: null } })
      await send('post', `/absences/${asked.id}/reject`, { answer: 'Zu viel los.' }, office, 400)
    } finally {
      // Back to the state of the business, also when an expectation failed, for the tests after it.
      await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
    }
    await takeOut(asked.id)
  })

  it('stays requested through its last day for an answer and is approved on the day after', async () => {
    const asked = await send('post', '/absences/mine', course('2027-07-26', '2027-07-27'), anna)

    // Asked on 16.12.2026: the last day for an answer is 13.01.2027.
    await askedOn(asked.id, '2026-12-16')

    expect(
      await grantDeemedEducationLeave(database, north.id, new Date('2027-01-13T22:30:00Z')),
    ).not.toContain(asked.id)
    expect((await stateOf(asked.id))?.state).toBe('requested')
    expect(
      await grantDeemedEducationLeave(database, north.id, new Date('2027-01-13T23:30:00Z')),
    ).toContain(asked.id)
    expect((await stateOf(asked.id))?.state).toBe('approved')
    await takeOut(asked.id)
  })

  it('does not approve a request taken back while the pass writes it', async () => {
    const asked = await send('post', '/absences/mine', course('2027-09-06', '2027-09-07'), anna)

    await askedOn(asked.id, '2026-10-01')

    const withdrawal = await admin.connect()
    let committed = false

    try {
      await withdrawal.query('begin')
      await withdrawal.query('update absences set deleted_at = now() where id = $1', [asked.id])

      const pass = grantDeemedEducationLeave(database, north.id, new Date())

      await waitingForALock('update "absences"')
      await withdrawal.query('commit')
      committed = true

      expect(await pass).not.toContain(asked.id)
    } finally {
      // A test that failed before the commit leaves no lock behind on the pool.
      if (!committed) {
        await withdrawal.query('rollback').catch(() => undefined)
      }

      withdrawal.release()
    }

    expect((await stateOf(asked.id))?.state).toBe('requested')
  })

  it('can have the arbitration board recorded in Baden-Württemberg, and then counts as granted by nothing', async () => {
    const asked = await send('post', '/absences/mine', course('2027-10-04', '2027-10-05'), anna)

    await http()
      .post(`/absences/${asked.id}/arbitration`)
      .set('x-test-identity', technician)
      .expect(403)
    const offered = async () =>
      (
        ((await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]).find(
          (one) => one['id'] === asked.id,
        )?.['terms'] as Record<string, unknown>
      )['arbitration']

    expect(await offered()).toBe(true)
    await send('post', `/absences/${asked.id}/arbitration`, {}, office)
    expect(await offered()).toBe(false)

    const again = await send('post', `/absences/${asked.id}/arbitration`, {}, office, 400)

    expect(again.message).toBe('Die Schiedsstelle ist für diesen Antrag schon eingetragen.')

    const { rows } = await admin.query<{ answer: string | null; called: Date | null }>(
      'select answer_by::text as answer, arbitration_at as called from absences where id = $1',
      [asked.id],
    )

    expect(rows[0]?.answer).toBeNull()
    expect(rows[0]?.called).not.toBeNull()

    // Weeks later, past what was the last day for an answer: nothing counts as granted.
    await admin.query(
      `update absences set created_at = timestamptz '2026-10-01 09:00+02' where id = $1`,
      [asked.id],
    )
    expect(await grantDeemedEducationLeave(database, north.id, new Date())).not.toContain(asked.id)
    await send(
      'post',
      `/absences/${asked.id}/reject`,
      { answer: 'Schiedsstelle sagt nein.' },
      office,
    )
    expect((await stateOf(asked.id))?.state).toBe('rejected')
  })

  it('records no arbitration board once the last day for an answer is over', async () => {
    const over = await send('post', '/absences/mine', course('2027-10-18', '2027-10-19'), anna)

    await askedOn(over.id, '2026-10-01')

    const late = await send('post', `/absences/${over.id}/arbitration`, {}, office, 400)

    expect(late.message).toContain('Frist für eine Antwort ist schon vorbei')
    expect(await answerByOf(over.id)).toBe('2026-10-29')
    await takeOut(over.id)
  })

  it('follows the law the request was asked for under, not the state set for the person since', async () => {
    // Asked for in Baden-Württemberg: the board stays open after the state changed to Nordrhein-Westfalen.
    const fromBadenWuerttemberg = await send(
      'post',
      '/absences/mine',
      course('2027-10-11', '2027-10-12'),
      anna,
    )

    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BY' }, office)

    // Bayern knows no such leave by now; the board is still offered for the request from Baden-Württemberg.
    expect(
      (
        ((await get('/absences?year=2027', office))['requests'] as Record<string, unknown>[]).find(
          (one) => one['id'] === fromBadenWuerttemberg.id,
        )?.['terms'] as Record<string, unknown>
      )['arbitration'],
    ).toBe(true)
    await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-NW' }, office)

    // Asked for in Nordrhein-Westfalen: no board, also after the state changed to Baden-Württemberg.
    const fromNordrheinWestfalen = await send(
      'post',
      '/absences/mine',
      course('2027-11-08', '2027-11-09'),
      anna,
    )

    try {
      await send('post', `/absences/${fromBadenWuerttemberg.id}/arbitration`, {}, office)
      expect(await answerByOf(fromBadenWuerttemberg.id)).toBeNull()

      await send('put', `/absences/people/${annasFile}/state`, { state: 'DE-BW' }, office)

      const elsewhere = await send(
        'post',
        `/absences/${fromNordrheinWestfalen.id}/arbitration`,
        {},
        office,
        400,
      )

      expect(elsewhere.message).toContain('dessen Gesetz sie kennt')
      expect(await answerByOf(fromNordrheinWestfalen.id)).not.toBeNull()
    } finally {
      await send('put', `/absences/people/${annasFile}/state`, { state: null }, office)
    }

    await send('delete', `/absences/mine/${fromBadenWuerttemberg.id}`, {}, anna)
    await send('delete', `/absences/mine/${fromNordrheinWestfalen.id}`, {}, anna)
  })

  it('is approved by the cycle over every business, as the server runs it', async () => {
    const late = await send('post', '/absences/mine', course('2027-07-19', '2027-07-20'), anna)

    await askedOn(late.id, '2026-10-01')
    await runDeadlineCycle({ database })

    expect((await stateOf(late.id))?.state).toBe('approved')
    await takeOut(late.id)
  })

  it('is left to the office where its days meet leave approved meanwhile', async () => {
    const asked = await send('post', '/absences/mine', course('2027-08-02', '2027-08-03'), anna)

    await askedOn(asked.id, '2026-10-01')
    // Leave entered on the same days, as an import or an older version could have left it.
    await admin.query(
      `insert into absences (tenant_id, person_id, kind, state, first_day, last_day)
       values ($1, $2, 'vacation', 'approved', '2027-08-03', '2027-08-03')`,
      [north.id, annasFile],
    )

    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      expect(await grantDeemedEducationLeave(database, north.id, new Date())).toEqual([])
      // Nothing in the log: the pass would say it again each minute.
      expect(logged).not.toHaveBeenCalled()
    } finally {
      logged.mockRestore()
    }

    expect((await stateOf(asked.id))?.state).toBe('requested')
  })

  it('cannot be changed while it is open, so that its last day for an answer stays', async () => {
    const asked = await send('post', '/absences/mine', course('2027-03-08', '2027-03-09'), anna)
    const before = await answerByOf(asked.id)
    const refused = await send(
      'patch',
      `/absences/${asked.id}`,
      { firstDay: '2027-05-03', lastDay: '2027-05-04' },
      office,
      400,
    )

    expect(refused.message).toContain(
      'Ein offener Antrag auf Bildungsurlaub lässt sich nicht ändern.',
    )
    expect(await answerByOf(asked.id)).toBe(before)
    expect(
      (
        await admin.query<{ first: string; last: string }>(
          'select first_day::text as first, last_day::text as last from absences where id = $1',
          [asked.id],
        )
      ).rows[0],
    ).toEqual({ first: '2027-03-08', last: '2027-03-09' })
    await send('delete', `/absences/mine/${asked.id}`, {}, anna)
  })
})
