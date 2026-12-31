import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { heldOpen, untilWaiting } from '../database/test-locks.js'
import { holdExports, setPayout } from '../payroll/payroll.js'
import { ApiModule } from './api.module.js'
import { binary } from './test-binary.js'
import { waitingFor } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * What changes around a payroll that went out already (#348), each case in a
 * business of its own: how somebody is paid, when they left, a sickness
 * entered late or deleted, a month left out. In every one of them an hour
 * could be paid twice or never.
 */

let admin: Pool
let database: Database
let app: INestApplication

type Body = Record<string, unknown>

interface Line {
  kind: string
  on: string | null
  basisPoints?: number | null
  taxFreeBasisPoints?: number | null
  minutes: number
  halfDays: number
  count: number
  cents: number
}

interface Person {
  name: string
  balanceMinutes: number | null
  balanceNowMinutes: number | null
  payoutMinutes: number
  payoutVersion: number
  businessIsFirstWorkplace: boolean
  lines: Line[]
  corrections: { month: string; lines: Line[] }[]
}

interface Month {
  gaps: string[]
  notes: string[]
  blocked: string | null
  version: string
  unfiled: { name: string; minutes: number }[]
  changesTold: boolean
  exported: {
    at: string
    payable: boolean
    files: string[]
    completeUntil: string
  } | null
  people: Person[]
}

const everyDay = `monday_minutes, tuesday_minutes, wednesday_minutes, thursday_minutes, friday_minutes`

const numbers = {
  program: 'lodas',
  adviserNumber: 28_547,
  clientNumber: 17,
  wageTypes: { work: 440, overtime: 441, vacation: 450, sickness: 451, public_holiday: 452 },
}

/** A business with one person, eight hours on every weekday from a day on. */
async function business(
  change: {
    readonly program?: 'lodas' | 'lohn_und_gehalt'
    readonly from?: string
    readonly access?: boolean
  } = {},
) {
  const id = newId<'tenant'>() as TenantId
  const user = `jonas-${id.slice(-12)}`
  const owner = as(id, 'owner')

  async function call(
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    status: number,
    body: Body = {},
  ): Promise<Body> {
    const answer = await request(app.getHttpServer())
      [method](path)
      .set('x-test-identity', owner)
      .send(method === 'get' ? undefined : body)

    expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

    return { ...(answer.body as Body), text: answer.text }
  }

  /** When the handover of a month was, as the page shows it and its links name it. */
  const shownAt = async (of: string): Promise<string> =>
    encodeURIComponent(
      String(
        ((await call('get', `/payroll/months/${of}`, 200)) as { exported?: { at?: string } })
          .exported?.at,
      ),
    )

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, 'Elektro Nord GmbH'])
  await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
    user,
    'Jonas Monteur',
    `${user}@example.de`,
  ])
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values ($1, 'test', '{owner}'), ($1, $2, '{technician}')`,
    [id, user],
  )

  const { rows } = await admin.query<{ id: string }>(
    "insert into people (tenant_id, name, user_id) values ($1, 'Jonas Monteur', $2) returning id",
    [id, change.access === false ? null : user],
  )
  const person = String(rows[0]?.id)

  await admin.query(
    `insert into working_times (tenant_id, person_id, valid_from, ${everyDay})
       values ($1, $2, $3, 480, 480, 480, 480, 480)`,
    [id, person, change.from ?? '2025-01-01'],
  )
  await call('put', '/payroll/settings', 204, { ...numbers, program: change.program ?? 'lodas' })
  await call('put', `/payroll/people/${person}`, 204, { personnelNumber: 1_001 })

  return {
    id,
    person,
    call,
    /** Records a span of time, in the clock of Germany, or puts another right with it. */
    async worked(
      from: string,
      until: string,
      jobId: string | null = null,
      corrects: string | null = null,
    ): Promise<string> {
      const client = await admin.connect()

      try {
        await client.query('begin')
        await client.query("select set_config('app.user_id', $1, true)", [user])

        const { rows } = await client.query<{ id: string }>(
          `insert into time_entries (tenant_id, user_id, kind, job_id, started_at, ended_at, corrects_entry_id)
             values ($1, $2, 'work', $5, $3::timestamp at time zone 'Europe/Berlin', $4::timestamp at time zone 'Europe/Berlin', $6)
           returning id`,
          [id, user, from, until, jobId, corrects],
        )

        await client.query('commit')

        return String(rows[0]?.id)
      } finally {
        client.release()
      }
    },
    absent: (
      kind: 'vacation' | 'sickness',
      first: string,
      last = first,
      half: 'starts_at_noon' | 'ends_at_noon' | null = null,
    ) =>
      admin.query(
        `insert into absences (tenant_id, person_id, kind, state, first_day, last_day${half === null ? '' : `, ${half}`})
           values ($1, $2, $3, 'approved', $4, $5${half === null ? '' : ', true'})`,
        [id, person, kind, first, last],
      ),
    /** Deletes the absences as the run of the deletion concept does, past what keeps them. */
    async erased() {
      const client = await admin.connect()

      try {
        await client.query('begin')
        await client.query('set local session_replication_role = replica')
        await client.query('delete from absences where person_id = $1', [person])
        await client.query('commit')
      } finally {
        client.release()
      }
    },
    /** Leaves the file as the run of the deletion concept does: empty, and still of its account. */
    async fileGone() {
      const client = await admin.connect()

      try {
        await client.query('begin')
        await client.query('set local session_replication_role = replica')

        for (const table of ['working_times', 'payroll_people']) {
          await client.query(`delete from ${table} where person_id = $1`, [person])
        }

        await client.query(
          'update people set joined_on = null, left_on = null, deleted_at = $2 where id = $1',
          [person, new Date()],
        )
        await client.query('commit')
      } finally {
        client.release()
      }
    },
    async month(of: string) {
      const answer = (await call('get', `/payroll/months/${of}`, 200)) as unknown as Month

      return { ...answer, person: answer.people.find((each) => each.name === 'Jonas Monteur') }
    },
    /** Handed over as the page shows it. */
    out: async (of: string, status = 204) => {
      // The clock of the test stands still, and no two handovers are of one moment.
      vi.setSystemTime(Date.now() + 1_000)

      return call('post', `/payroll/months/${of}/export`, status, {
        version: (await call('get', `/payroll/months/${of}`, 200)).version,
      })
    },
    /** Taken back as the page shows it. */
    back: async (of: string, status = 204) =>
      call('delete', `/payroll/months/${of}/export`, status, {
        at: ((await call('get', `/payroll/months/${of}`, 200)) as { exported?: { at?: string } })
          .exported?.at,
      }),
    file: async (of: string, name: string) =>
      String(
        (await call('get', `/payroll/months/${of}/files/${name}?at=${await shownAt(of)}`, 200))
          .text,
      ).split('\r\n'),
    /** A file as its bytes, for the code page it goes out in. */
    bytes: async (of: string, name: string): Promise<Buffer> => {
      const answer = await request(app.getHttpServer())
        .get(`/payroll/months/${of}/files/${name}?at=${await shownAt(of)}`)
        .set('x-test-identity', owner)
        .buffer(true)
        .parse(binary)
        .expect(200)

      return answer.body as Buffer
    },
  }
}

const short = (lines: readonly Line[] | undefined) =>
  lines?.map((each) => [each.kind, each.on, each.minutes, each.halfDays])

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query(
    "insert into auth_users (id, name, email) values ('test', 'Petra Prüfer', 'petra@example.de')",
  )
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') })
})

afterEach(() => {
  vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
})

afterAll(async () => {
  vi.useRealTimers()
  await app.close()
  await database.close()
  await admin.end()
})

describe('a change to how somebody is paid', () => {
  it('tells no month before anew, also one the salary had nothing to tell in', async () => {
    const of = await business()

    await of.call('put', `/payroll/people/${of.person}`, 204, {
      personnelNumber: 1_001,
      salaried: true,
    })
    await of.out('2026-10')
    expect((await of.month('2026-10')).person?.lines).toEqual([])
    await of.call('put', `/payroll/people/${of.person}`, 204, { salaried: false })

    const { person } = await of.month('2026-11')

    expect(person?.corrections).toEqual([])
    expect(short(person?.lines)).toEqual([['work', null, 21 * 480, 0]])
  })

  it('tells no month before anew of somebody who is in it only since it went out', async () => {
    // Somebody else is paid by the hour all along, so that the months go out. Without
    // an access there is no account of time either, whose balance the page would show.
    const withAnother = async () => {
      const made = await business({ access: false })
      const { rows } = await admin.query<{ id: string }>(
        "insert into people (tenant_id, name) values ($1, 'Anna Weber') returning id",
        [made.id],
      )

      await admin.query(
        `insert into working_times (tenant_id, person_id, valid_from, ${everyDay})
           values ($1, $2, '2025-01-01', 480, 480, 480, 480, 480)`,
        [made.id, rows[0]?.id],
      )
      await made.call('put', `/payroll/people/${String(rows[0]?.id)}`, 204, {
        personnelNumber: 1_002,
      })

      return made
    }
    const of = await withAnother()
    const joined = (on: string) =>
      admin.query('update people set joined_on = $2 where id = $1', [of.person, on])
    const kept = async () =>
      (
        await admin.query<{ of: string; kind: string; salaried: boolean; business: boolean }>(
          `select for_month::text as of, kind, salaried, business_is_first_workplace as business
             from payroll_lines where person_id = $1 order by for_month, kind`,
          [of.person],
        )
      ).rows

    await joined('2026-11-01')
    await of.out('2026-09')
    await of.out('2026-10')
    expect(await kept()).toEqual([])
    await of.call('put', `/payroll/people/${of.person}`, 204, {
      salaried: true,
      businessIsFirstWorkplace: false,
    })

    const seen = await of.month('2026-11')

    // Here since October after all, with a salary: nothing to tell of it, and that is kept.
    await joined('2026-10-01')
    // Not with what was looked at before, though the page shows the same.
    expect((await of.month('2026-11')).people).toEqual(seen.people)
    await of.call('post', '/payroll/months/2026-11/export', 422, { version: seen.version })
    await of.out('2026-11')
    expect(await kept()).toEqual([
      { of: '2026-10-01', kind: 'person', salaried: true, business: false },
      { of: '2026-11-01', kind: 'person', salaried: true, business: false },
    ])

    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    await of.call('put', `/payroll/people/${of.person}`, 204, { salaried: false })
    expect((await of.month('2026-12')).person?.corrections).toEqual([])

    // Nothing was told of October yet, so nothing went out under another number.
    await of.call('put', '/payroll/settings', 204, { ...numbers, adviserNumber: 28_548 })
    await of.absent('vacation', '2026-10-06')

    const next = await of.month('2026-12')

    expect(next.person?.corrections.map((each) => each.month)).toEqual(['2026-10'])
    expect(next.notes).toEqual([])
    // Known by no handover before, October goes out with the next only once.
    await of.out('2026-12')
    expect((await kept()).filter((each) => each.kind === 'person')).toHaveLength(3)

    // That somebody was here is no change that would be lost with its month.
    const other = await withAnother()

    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
    await admin.query("update people set joined_on = '2026-11-01' where id = $1", [other.person])
    await other.out('2026-10')
    await other.call('put', `/payroll/people/${other.person}`, 204, { salaried: true })
    await admin.query("update people set joined_on = '2026-10-01' where id = $1", [other.person])
    await other.out('2026-11')
    vi.setSystemTime(new Date('2027-10-05T10:00:00Z'))
    await other.back('2026-11')
  })

  it('that went out keeps whether the business was the first place of work, as it keeps the salary', async () => {
    const of = await business()
    const planted = async (statement: string, values: unknown[]) =>
      String((await admin.query<{ id: string }>(`${statement} returning id`, values)).rows[0]?.id)
    const customer = await planted(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg')",
      [of.id],
    )
    const site = await planted(
      "insert into sites (tenant_id, customer_id, designation) values ($1, $2, 'Haus Berg')",
      [of.id, customer],
    )
    const job = await planted(
      `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
         values ($1, $2, $3, 'project', 'Zählerschrank erneuern')`,
      [of.id, customer, site],
    )

    await of.call('post', '/settings/parameters', 201, {
      key: 'wage.away_day_cents',
      from: '2025-01-01',
      value: 1_400,
    })
    // Four hours at the business and five at the site: away only without it.
    await of.worked('2026-10-06 06:00', '2026-10-06 10:00')
    await of.worked('2026-10-06 10:00', '2026-10-06 15:00', job)
    // The same in November, which goes by what holds when it goes out.
    await of.worked('2026-11-03 06:00', '2026-11-03 10:00')
    await of.worked('2026-11-03 10:00', '2026-11-03 15:00', job)
    await of.out('2026-10')

    const away = async () => {
      const { person } = await of.month('2026-11')

      return person?.lines.flatMap(({ kind, cents }) =>
        kind.startsWith('allowance') ? [[kind, cents]] : [],
      )
    }

    expect(await away()).toEqual([])
    await of.call('put', `/payroll/people/${of.person}`, 204, {
      personnelNumber: 1_001,
      businessIsFirstWorkplace: false,
    })
    expect(await away()).toEqual([['allowance_free', 1_400]])
    expect((await of.month('2026-11')).person?.corrections).toEqual([])
    // Each month names the answer it was worked out with.
    expect((await of.month('2026-11')).person?.businessIsFirstWorkplace).toBe(false)
    expect((await of.month('2026-10')).person?.businessIsFirstWorkplace).toBe(true)
  })

  it('that went out keeps the three months at a place nobody has been at since', async () => {
    const of = await business()
    const planted = async (statement: string, values: unknown[]) =>
      String((await admin.query<{ id: string }>(`${statement} returning id`, values)).rows[0]?.id)
    const customer = await planted(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg')",
      [of.id],
    )
    // Ten hours on every weekday between two days, at a site of their own.
    const at = async (name: string, first: string, last: string) => {
      const site = await planted(
        'insert into sites (tenant_id, customer_id, designation) values ($1, $2, $3)',
        [of.id, customer, name],
      )
      const job = await planted(
        `insert into jobs (tenant_id, customer_id, site_id, kind, designation)
           values ($1, $2, $3, 'project', 'Zählerschrank erneuern')`,
        [of.id, customer, site],
      )

      for (
        let on = new Date(first);
        on <= new Date(last);
        on = new Date(on.getTime() + 86_400_000)
      ) {
        if (on.getUTCDay() % 6 !== 0) {
          const day = on.toISOString().slice(0, 10)

          await of.worked(`${day} 07:00`, `${day} 17:00`, job)
        }
      }
    }

    await of.call('post', '/settings/parameters', 201, {
      key: 'wage.away_day_cents',
      from: '2025-01-01',
      value: 1_400,
    })
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      wageTypes: { ...numbers.wageTypes, allowance_free: 460, allowance_taxed: 461 },
    })
    // Over since the 4th of August, and since the 10th of November.
    await at('Haus Berg', '2026-05-04', '2026-08-07')
    await at('Haus Tal', '2026-08-10', '2026-11-30')

    const allowances = async (month: string) =>
      (await of.month(month)).person?.lines.flatMap(({ kind, cents }) =>
        kind.startsWith('allowance') ? [[kind, cents]] : [],
      )

    // Free of tax are the 3rd and the sixteen days from the 10th on, and not the four between.
    expect(await allowances('2026-08')).toEqual([
      ['allowance_free', 17 * 1_400],
      ['allowance_taxed', 4 * 1_400],
    ])

    // No month tells one before it anew, whether or not somebody was at its place since.
    for (const month of ['2026-08', '2026-09', '2026-10']) {
      expect([month, (await of.month(month)).person?.corrections]).toEqual([month, []])
      await of.out(month)
    }

    // The six days up to the 9th.
    expect(await allowances('2026-11')).toEqual([
      ['allowance_free', 6 * 1_400],
      ['allowance_taxed', 15 * 1_400],
    ])
    expect((await of.month('2026-11')).person?.corrections).toEqual([])
  })

  it('that went out stays in the database too: no line and no month goes but with the last', async () => {
    const of = await business()

    // Handed over only as the page showed it: changed meanwhile, it is looked at again.
    await of.call('post', '/payroll/months/2026-09/export', 422, { version: 'earlier' })
    // Without what the page showed, nothing goes out either.
    await of.call('post', '/payroll/months/2026-09/export', 422)
    const looked = String((await of.call('get', '/payroll/months/2026-09', 200)).version)
    // Time without a file comes in meanwhile: the page says so, and it is looked at again.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query("select set_config('app.user_id', 'test', true)")
      await client.query(
        `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
           values ($1, 'test', 'work', '2026-09-08 08:00+02', '2026-09-08 12:00+02')`,
        [of.id],
      )
      await client.query('commit')
    } finally {
      client.release()
    }

    await of.call('post', '/payroll/months/2026-09/export', 422, { version: looked })
    await of.call('post', '/payroll/months/2026-09/export', 204, {
      version: (await of.call('get', '/payroll/months/2026-09', 200)).version,
    })
    await of.out('2026-10')

    const september = `select id from payroll_exports where tenant_id = $1 and month = '2026-09-01'`

    await expect(
      admin.query(`delete from payroll_lines where export_id = (${september})`, [of.id]),
    ).rejects.toThrow(/geht nur mit ihrem Monat/)
    // A line of the last month alone does not go either.
    await expect(
      admin.query(
        `delete from payroll_lines where id = (select id from payroll_lines where tenant_id = $1
           and for_month = '2026-10-01' order by id limit 1)`,
        [of.id],
      ),
    ).rejects.toThrow(/geht nur mit ihrem Monat/)
    await expect(
      admin.query(`delete from payroll_exports where id = (${september})`, [of.id]),
    ).rejects.toThrow(/nur der zuletzt übergebene Monat/)
    // Taken back as the page showed it: one handed over anew meanwhile stays.
    await of.call('delete', '/payroll/months/2026-10/export', 422, {
      at: '2026-11-01T00:00:00.000Z',
    })
    // The last one is taken back, lines and all, and then the one before.
    // Without the handover the page showed, nothing is taken back.
    await of.call('delete', '/payroll/months/2026-10/export', 422)
    await of.back('2026-10')
    await of.back('2026-09')
  })

  it('keeps the share of a supplement free of tax with it, so that the month after tells nothing anew', async () => {
    const of = await business()

    await of.call('post', '/settings/parameters', 201, {
      key: 'wage.night_basis_points',
      from: '2025-01-01',
      value: 3_000,
    })
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      wageTypes: { ...numbers.wageTypes, night: 442 },
    })
    await of.worked('2026-10-06 20:00', '2026-10-06 22:00')
    await of.out('2026-10')

    expect(
      (await of.month('2026-10')).person?.lines.find((each) => each.kind === 'night'),
    ).toMatchObject({ basisPoints: 3_000, taxFreeBasisPoints: 2_500, minutes: 120 })
    expect((await of.month('2026-11')).person?.corrections).toEqual([])
  })

  it('keeps the hours of a leave entered late for a month paid by the hour', async () => {
    const of = await business()

    await of.out('2026-10')
    await of.call('put', `/payroll/people/${of.person}`, 204, {
      personnelNumber: 1_001,
      salaried: true,
    })
    await of.absent('vacation', '2026-10-06')
    // Now a salary needs no kind of pay for a leave, and that month went out with one:
    // its change is told under the kinds of pay of then.
    await of.call('put', '/payroll/settings', 204, { ...numbers, wageTypes: { work: 440 } })
    expect((await of.month('2026-11')).gaps).toEqual([])
    await of.out('2026-11')
    await of.call('put', '/payroll/settings', 204, { ...numbers })

    expect(
      (await of.file('2026-11', 'LODAS_17_2026-11.txt')).filter((row) => row.startsWith('2;01.')),
    ).toEqual([
      '2;01.11.2026;01.10.2026;1001;440;1;-8,00;',
      '2;01.11.2026;01.10.2026;1001;450;1;8,00;',
      '2;01.11.2026;01.10.2026;1001;;71;1,0;',
    ])
  })
})

describe('somebody who left', () => {
  const left = (of: { person: string }, on: string) =>
    admin.query('update people set left_on = $2 where id = $1', [of.person, on])

  it('is in the settings as long as a month that names them can go out', async () => {
    const of = await business()
    const listed = async () =>
      (
        (await of.call('get', '/payroll/settings', 200)) as { people?: { personId: string }[] }
      ).people?.map((each) => each.personId)

    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: null })
    // The first month that still goes out is January of the last year.
    await left(of, '2025-01-01')
    expect((await of.month('2025-01')).gaps).toContain('Ohne Personalnummer: Jonas Monteur.')
    expect(await listed()).toEqual([of.person])
    // The last shift may go past midnight into it.
    await left(of, '2024-12-31')
    expect(await listed()).toEqual([of.person])
    await left(of, '2024-12-30')
    expect(await listed()).toEqual([])

    // Overtime of before, paid out in a month that still goes out, and what went out.
    await admin.query(
      `insert into overtime_payouts (tenant_id, person_id, month, minutes) values ($1, $2, '2025-02-01', 60)`,
      [of.id, of.person],
    )
    expect(await listed()).toEqual([of.person])

    // Taken back, or of a month that goes out no more.
    for (const change of ['minutes = 0', "minutes = 60, month = '2024-12-01'"]) {
      await admin.query(`update overtime_payouts set ${change} where person_id = $1`, [of.person])
      expect(await listed()).toEqual([])
    }
  })

  it('is in the month after with what the last shift left to it, and only with that', async () => {
    const of = await business()

    await of.call('post', '/settings/parameters', 201, {
      key: 'wage.sunday_basis_points',
      from: '2025-01-01',
      value: 5_000,
    })
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      wageTypes: { ...numbers.wageTypes, sunday: 462 },
    })
    // The 31st of October is a Saturday.
    await left(of, '2026-10-31')
    expect((await of.month('2026-11')).person).toBeUndefined()
    await of.worked('2026-10-31 22:00', '2026-11-01 02:00')
    expect((await of.month('2026-10')).person?.lines.map((each) => each.kind)).not.toContain(
      'sunday',
    )
    // November is the first month to go out, so that nothing went out for the person before.
    expect(short((await of.month('2026-11')).person?.lines)).toEqual([['sunday', null, 120, 0]])
    // Named in the file, so the number is needed, and the settings still offer it.
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: null })
    expect((await of.month('2026-11')).gaps).toEqual(['Ohne Personalnummer: Jonas Monteur.'])
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: 1_001 })
    await of.out('2026-11')
    expect(
      (await of.file('2026-11', 'LODAS_17_2026-11.txt')).filter((each) => /^[12];01/.test(each)),
    ).toEqual(['1;01.11.2026;1001;462;1;2,00;'])
    // It stands as it went out, and December has nothing of the person.
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    expect((await of.month('2026-12')).person?.lines ?? []).toEqual([])
    expect((await of.month('2026-12')).person?.corrections ?? []).toEqual([])
  })

  it('is still paid overtime in a month after, and the payroll hears of it', async () => {
    const of = await business({ from: '2026-09-28' })

    for (const day of ['28', '29', '30']) {
      await of.worked(`2026-09-${day} 07:00`, `2026-09-${day} 17:00`)
    }

    await left(of, '2026-09-30')
    await of.out('2026-09')
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
      minutes: 360,
      seen: 0,
      exportedAt: null,
    })

    const { person } = await of.month('2026-10')

    expect(short(person?.lines)).toEqual([['overtime', null, 360, 0]])
    expect(person?.balanceMinutes).toBe(0)
  })

  it('of somebody who left keep a month that went out with only their change, without their number of today', async () => {
    const of = await business({ from: '2026-09-28' })

    await of.worked('2026-09-28 08:00', '2026-09-28 16:00')
    await left(of, '2026-09-30')
    await of.out('2026-09')
    // A sickness entered late: October tells it, and nothing else of the person.
    await of.absent('sickness', '2026-09-29')
    await of.out('2026-10')

    const name = 'LODAS_17_2026-10.txt'
    const before = await of.file('2026-10', name)

    // Its change to September, under the number it went out with, and no line of October.
    expect(before.filter((line) => line.includes(';01.09.2026;1001;'))).not.toEqual([])
    expect(before.filter((line) => line.includes(';01.10.2026;1001;'))).toEqual([])
    expect((await of.month('2026-10')).person?.lines).toEqual([])

    // The number goes from the file of today; the handover keeps the one it went out with.
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: null })
    expect((await of.month('2026-10')).gaps).toEqual([])
    expect(await of.file('2026-10', name)).toEqual(before)
  })

  it('that went out long ago shows what went out with it, also before the newest 120', async () => {
    const of = await business({ from: '2020-01-01' })

    vi.setSystemTime(new Date('2020-02-09T10:00:00Z'))
    await of.worked('2020-01-07 08:00', '2020-01-07 16:00')
    await of.out('2020-01')
    // A sickness entered late goes out with February.
    await of.absent('sickness', '2020-01-08')
    vi.setSystemTime(new Date('2020-03-09T10:00:00Z'))
    await of.out('2020-02')

    const name = 'LODAS_17_2020-02.txt'
    const before = await of.file('2020-02', name)

    // Handovers after it, as a year kept for an audit may see: 119, with
    // February the last of the newest 120 and January before them, then 126.
    const after = (from: number, to: number) =>
      admin.query(
        `insert into payroll_exports (tenant_id, month, settings)
           select $1, (date '2020-03-01' + make_interval(months => n))::date,
                  (select settings from payroll_exports where tenant_id = $1 and month = '2020-02-01')
             from generate_series($2::int, $3::int) n`,
        [of.id, from, to],
      )

    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))

    for (const [from, to] of [
      [0, 118],
      [119, 125],
    ] as const) {
      await after(from, to)
      expect((await of.month('2020-02')).person?.corrections.map((each) => each.month)).toEqual([
        '2020-01',
      ])
      expect(await of.file('2020-02', name)).toEqual(before)
    }
  })

  it('before the first month that went out takes all of it back, and the month stays', async () => {
    const of = await business()

    await of.out('2026-10')
    await left(of, '2026-09-30')
    expect(short((await of.month('2026-10')).person?.lines)).toEqual([['work', null, 22 * 480, 0]])
    expect((await of.month('2026-11')).person?.corrections).toMatchObject([
      { month: '2026-10', lines: [{ kind: 'work', minutes: -22 * 480, count: -1 }] },
    ])
  })
})

describe('a sickness', () => {
  it('deleted under the deletion concept is no change to its month', async () => {
    const of = await business()

    vi.setSystemTime(new Date('2026-01-10T10:00:00Z'))
    await of.absent('sickness', '2025-12-03')
    await of.out('2025-12')
    await of.erased()
    // As long as it could not be due yet, its going is a change.
    vi.setSystemTime(new Date('2026-11-30T10:00:00Z'))
    expect((await of.month('2026-01')).person?.corrections).toHaveLength(1)
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
    expect((await of.month('2026-01')).person?.corrections).toEqual([])
  })

  it('entered late has no gap at the weekend, and one taken out is gone', async () => {
    const of = await business({ program: 'lohn_und_gehalt' })

    await of.absent('vacation', '2026-10-06')
    await of.out('2026-10')
    await admin.query('update absences set deleted_at = now() where person_id = $1', [of.person])
    await of.absent('sickness', '2026-10-09', '2026-10-12')
    await of.out('2026-11')

    const file = await of.file('2026-11', 'LohnUndGehalt_17_2026-10_Nachtrag.txt')

    expect(file.slice(0, 5)).toEqual([
      '28547;17;10/2026',
      '1001;9;K;451;8,00;1,00;;;;;;',
      '1001;10;K;;;;;;;;;',
      '1001;11;K;;;;;;;;;',
      '1001;12;K;451;8,00;1,00;;;;;;',
    ])
    expect(file.join('\n')).not.toContain(';U;')
    // DATEV reads the code page of Windows: an umlaut is one byte there, not two.
    const ini = await of.bytes('2026-11', 'OpenGewerk.ini')

    expect(ini.includes(Buffer.from('Ausfallschl\xfcssel', 'latin1'))).toBe(true)
    expect(ini.includes(Buffer.from('Ausfallschlüssel', 'utf8'))).toBe(false)
    // Told once, it is not told again.
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    expect((await of.month('2026-12')).person?.corrections).toEqual([])
  })

  it('told anew under a personnel number changed since says so', async () => {
    const of = await business()

    await of.out('2026-10')
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: 1_002 })
    await of.absent('vacation', '2026-10-06')

    expect((await of.month('2026-11')).notes).toContain(
      'Für 10/2026 ging Jonas Monteur schon unter der Personalnummer 1001 hinaus, heute gilt 1002. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.',
    )
    // Told under 1002 with November, and then back to the number of October.
    await of.out('2026-11')
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: 1_001 })
    await of.absent('vacation', '2026-10-07')
    expect((await of.month('2026-12')).notes).toEqual([
      'Für 10/2026 ging Jonas Monteur schon unter der Personalnummer 1002 hinaus, heute gilt 1001. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.',
    ])
  })

  it('told under two offices before names both, and no pair of one and the other', async () => {
    const of = await business()
    const office = (adviserNumber: number, clientNumber: number) =>
      of.call('put', '/payroll/settings', 204, { ...numbers, adviserNumber, clientNumber })

    await of.out('2026-10')
    await office(30_000, 18)
    await of.absent('vacation', '2026-10-06')
    await of.out('2026-11')
    // The adviser of the first and the client of the second.
    await office(28_547, 18)
    await of.absent('vacation', '2026-10-07')
    expect((await of.month('2026-12')).notes).toEqual([
      '10/2026 ging an Beraternummer 28547 und Mandantennummer 17 sowie an Beraternummer 30000 und Mandantennummer 18. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
    // Back at the first, it is the second that is another.
    await office(28_547, 17)
    expect((await of.month('2026-12')).notes).toEqual([
      '10/2026 ging an Beraternummer 30000 und Mandantennummer 18. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
    // The month before stands as it went out, and says nothing of what went out after it.
    await office(40_000, 19)
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    await of.out('2026-12')
    expect((await of.month('2026-11')).notes).toEqual([
      '10/2026 ging an Beraternummer 28547 und Mandantennummer 17. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
  })

  it('told of a month that went out as a table names no number it did not have', async () => {
    const of = await business()
    const numbered = (adviserNumber: number, personnelNumber: number | null) =>
      of
        .call('put', '/payroll/settings', 204, { ...numbers, adviserNumber })
        .then(() => of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber }))

    await of.call('put', '/payroll/settings', 204, { program: 'csv', wageTypes: {} })
    await of.call('put', `/payroll/people/${of.person}`, 204, { personnelNumber: null })
    await of.out('2026-09')
    await numbered(28_547, 1_001)
    await of.absent('vacation', '2026-09-08')
    expect((await of.month('2026-10')).notes).toEqual([])
    // And what it was told under later is not hidden by that.
    await of.out('2026-10')
    await numbered(99_999, 1_002)
    await of.absent('vacation', '2026-09-09')
    expect((await of.month('2026-11')).notes).toEqual([
      'Für 09/2026 ging Jonas Monteur schon unter der Personalnummer 1001 hinaus, heute gilt 1002. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.',
      '09/2026 ging an Beraternummer 28547 und Mandantennummer 17. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
  })

  it('told of a month that went out as a table names no office, whose numbers the settings kept', async () => {
    const of = await business()
    const office = (adviserNumber: number, clientNumber: number, program = 'lodas') =>
      of.call('put', '/payroll/settings', 204, {
        ...numbers,
        program,
        adviserNumber,
        clientNumber,
      })

    await office(28_547, 17, 'csv')
    await of.out('2026-09')
    await office(30_000, 18)
    await of.absent('vacation', '2026-09-08')
    expect((await of.month('2026-10')).notes).toEqual([])
    await of.out('2026-10')
    await office(40_000, 19)
    await of.absent('vacation', '2026-09-09')
    expect((await of.month('2026-11')).notes).toEqual([
      '09/2026 ging an Beraternummer 30000 und Mandantennummer 18. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
  })

  it('of a file that is deleted there are none, nor a line that keeps its name', async () => {
    const of = await business()

    await of.out('2026-10')
    await of.fileGone()
    expect(await of.month('2026-11')).toMatchObject({ people: [], gaps: [] })
    await of.out('2026-11')
    expect(
      (
        await admin.query<{ on: string }>(
          'select distinct for_month::text as on from payroll_lines where person_id = $1',
          [of.person],
        )
      ).rows,
    ).toEqual([{ on: '2026-10-01' }])
  })

  it('taken back is taken back under the number a later change was told under', async () => {
    const of = await business()
    const withVacation = (vacation?: number) =>
      of.call('put', '/payroll/settings', 204, {
        ...numbers,
        wageTypes: { ...numbers.wageTypes, vacation },
      })

    // September goes out with no number for a vacation, as there was none.
    await withVacation()
    await of.out('2026-09')
    await of.absent('vacation', '2026-09-08')
    await withVacation(450)
    await of.out('2026-10')
    expect(await of.file('2026-10', 'LODAS_17_2026-10.txt')).toContain(
      '2;01.10.2026;01.09.2026;1001;450;1;8,00;',
    )
    await withVacation(555)
    await of.erased()
    await of.out('2026-11')

    const later = await of.file('2026-11', 'LODAS_17_2026-11.txt')

    expect(later).toContain('2;01.11.2026;01.09.2026;1001;450;1;-8,00;')
    expect(later.filter((line) => line.includes(';555;'))).toEqual([])
  })

  it('told under the number of its month, for want of one, is taken back there as well', async () => {
    const of = await business({ from: '2026-10-26' })
    const { overtime, ...others } = numbers.wageTypes
    const payout = async (minutes: number, seen: number) =>
      of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
        minutes,
        seen,
        exportedAt: (await of.month('2026-10')).exported?.at ?? null,
      })
    const later = async (month: string) =>
      (await of.file(month, `LODAS_17_${month}.txt`)).filter((line) => line.startsWith('2;01.'))

    for (const on of ['26', '27', '28', '29', '30']) {
      await of.worked(`2026-10-${on} 07:00`, `2026-10-${on} 17:00`)
    }

    await of.out('2026-10')
    // No number for overtime any more: the hours paid out later take the one of October.
    await of.call('put', '/payroll/settings', 204, { ...numbers, wageTypes: others })
    await payout(120, 0)
    await of.out('2026-11')
    expect(await later('2026-11')).toEqual([
      `2;01.11.2026;01.10.2026;1001;${String(overtime)};1;2,00;`,
    ])
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      wageTypes: { ...others, overtime: 600 },
    })
    await payout(0, 1)
    vi.setSystemTime(new Date('2027-01-09T10:00:00Z'))
    await of.out('2026-12')
    expect(await later('2026-12')).toEqual([
      `2;01.12.2026;01.10.2026;1001;${String(overtime)};1;-2,00;`,
    ])
  })

  it('told first after its month has the number of today, not one put right since', async () => {
    const of = await business()

    await of.out('2026-10')
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      wageTypes: { ...numbers.wageTypes, work: 441, overtime: 442, vacation: 555 },
    })
    await of.absent('vacation', '2026-10-06')
    await of.out('2026-11')

    const later = (await of.file('2026-11', 'LODAS_17_2026-11.txt')).filter((line) =>
      line.startsWith('2;01.'),
    )

    // The work went out under 440 and is taken back there; nobody had been on leave.
    expect(later).toEqual([
      '2;01.11.2026;01.10.2026;1001;440;1;-8,00;',
      '2;01.11.2026;01.10.2026;1001;555;1;8,00;',
      '2;01.11.2026;01.10.2026;1001;;71;1,0;',
    ])
  })

  it.each([
    ['net pay, which takes no hours', 9_100],
    ['a slip, which no file named', 45],
  ])('told without hours under %s takes the number put right since', async (_, wrong) => {
    const of = await business()
    const withSickness = (sickness: number) =>
      of.call('put', '/payroll/settings', 204, {
        ...numbers,
        wageTypes: { ...numbers.wageTypes, sickness },
      })
    const later = async (month: string) =>
      (await of.file(month, `LODAS_17_${month}.txt`)).filter((line) => /^2;01\..*;1;/.test(line))

    // Sick on a Sunday: no hours, and so nothing that number stops.
    await withSickness(wrong)
    await of.absent('sickness', '2026-10-25')
    await of.out('2026-10')
    expect((await of.file('2026-10', 'LODAS_17_2026-10.txt')).join('\n')).not.toContain(
      `;${String(wrong)};`,
    )
    await of.absent('sickness', '2026-10-26')

    if (wrong === 9_100) {
      await of.out('2026-11', 422)
    }

    await withSickness(451)
    await of.out('2026-11')
    expect(await later('2026-11')).toContain('2;01.11.2026;01.10.2026;1001;451;1;8,00;')

    // Told there, and taken back there, not under the number of today.
    await withSickness(600)
    await of.erased()
    vi.setSystemTime(new Date('2027-01-09T10:00:00Z'))
    await of.out('2026-12')
    expect(await later('2026-12')).toContain('2;01.12.2026;01.10.2026;1001;451;1;-8,00;')
    expect((await later('2026-12')).join('\n')).not.toMatch(/;(600|9100|45);/)
  })

  it('told in a table without hours keeps its number, which a table names', async () => {
    const of = await business()
    const table = (sickness: number) =>
      of.call('put', '/payroll/settings', 204, {
        ...numbers,
        program: 'csv',
        wageTypes: { ...numbers.wageTypes, sickness },
      })

    await table(45)
    await of.absent('sickness', '2026-10-25')
    await of.out('2026-10')
    await of.absent('sickness', '2026-10-26')
    await table(451)
    await of.out('2026-11')

    const files = (await of.month('2026-11')).exported?.files ?? []
    const rows = (await of.file('2026-11', String(files[0]))).filter((row) => /Krank/.test(row))

    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((row) => !row.includes(';45;'))).toEqual([])
  })

  it('told anew after a change of program takes the numbers of the program it goes to', async () => {
    const of = await business()

    await of.out('2026-10')
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      program: 'lohn_und_gehalt',
      wageTypes: { work: 1_440, vacation: 1_450, sickness: 1_451, public_holiday: 1_452 },
    })
    await of.absent('vacation', '2026-10-06')
    await of.out('2026-11')

    const later = (await of.file('2026-11', 'LohnUndGehalt_17_2026-10_Nachtrag.txt')).join('\n')

    expect(later).toContain(';1450;')
    expect(later).not.toMatch(/;4[45]\d;/)
    // Numbered anew in the new program, it is taken back where that one had it.
    await of.call('put', '/payroll/settings', 204, {
      ...numbers,
      program: 'lohn_und_gehalt',
      wageTypes: { work: 2_440, vacation: 2_450, sickness: 2_451, public_holiday: 2_452 },
    })
    await of.erased()
    vi.setSystemTime(new Date('2027-01-09T10:00:00Z'))
    await of.out('2026-12')

    // The leave is gone without a line of its own: the days off of the month are sent anew, and none is left.
    expect(
      (await of.file('2026-12', 'LohnUndGehalt_17_2026-10_Nachtrag.txt')).filter(
        (line) => line !== '',
      ),
    ).toEqual(['28547;17;10/2026', '1001;;;1440;;;8,00;;;;;'])
  })

  it('on the one half of a day and leave on the other make one day', async () => {
    const of = await business()

    await of.absent('vacation', '2026-10-06', '2026-10-06', 'ends_at_noon')
    await of.absent('sickness', '2026-10-06', '2026-10-06', 'starts_at_noon')
    // Both on the same half are that half, and it is the sickness.
    await of.absent('vacation', '2026-10-07', '2026-10-07', 'ends_at_noon')
    await of.absent('sickness', '2026-10-07', '2026-10-07', 'ends_at_noon')

    expect(short((await of.month('2026-10')).person?.lines)).toEqual([
      ['work', null, 22 * 480 - 480 - 240, 0],
      ['sickness', '2026-10-06', 240, 1],
      ['vacation', '2026-10-06', 240, 1],
      ['sickness', '2026-10-07', 240, 1],
    ])
  })
})

describe('the months', () => {
  it('taken back are not handed over anew by the request of before, asked again late', async () => {
    const of = await business()

    await of.absent('sickness', '2026-10-09')

    const asked = { version: (await of.month('2026-09')).version }

    await of.call('post', '/payroll/months/2026-09/export', 204, asked)
    // Nothing in it runs out; of October the sickness does.
    expect((await of.month('2026-09')).exported?.completeUntil).toBe('2027-12-31')
    await of.back('2026-09')
    // The month is as it was before, and the request is not the one of now.
    await of.call('post', '/payroll/months/2026-09/export', 422, asked)
    expect((await of.month('2026-09')).exported).toBeNull()
    await of.out('2026-09')
    await of.out('2026-10')
    expect((await of.month('2026-10')).exported?.completeUntil).toBe('2027-09-30')
  })

  it('stay handed over, where a change to an old one went out with them that no other would tell', async () => {
    const of = await business({ from: '2026-01-01' })
    const last = async (month: string) =>
      ((await of.month(month)) as { exported?: { last?: boolean } }).exported?.last

    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
    // Off all year, but for a Saturday: two hours to pay out.
    await of.absent('vacation', '2026-01-01', '2026-12-31')
    await of.worked('2026-01-10 08:00', '2026-01-10 10:00')
    // The rest of the months are no matter here, and the page has each for itself.
    await admin.query(
      `insert into payroll_exports (tenant_id, month, settings)
         select $1, month::date, $2 from generate_series('2026-01-01'::date, '2026-10-01', '1 month') month`,
      [of.id, JSON.stringify(numbers)],
    )
    await of.call('put', `/payroll/months/2026-01/people/${of.person}/payout`, 204, {
      minutes: 60,
      seen: 0,
      exportedAt: (await of.month('2026-01')).exported?.at,
    })
    await of.out('2026-11')
    // In the year of January it is told again, and may be taken back.
    expect(await last('2026-11')).toBe(true)
    expect((await of.month('2026-11')).exported?.completeUntil).toBe('2026-12-31')
    await of.back('2026-11')
    await of.out('2026-11')

    // A year after January began, no month tells of it any more.
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
    expect(await last('2026-11')).toBe(false)
    expect(String((await of.back('2026-11', 422)).message)).toMatch(
      /^Mit diesem Monat ging ein Nachtrag für Januar 2026 hinaus, und der ist zu lange her/,
    )
    expect((await of.month('2026-11')).person?.corrections.map((each) => each.month)).toContain(
      '2026-01',
    )
    expect(
      String(
        (
          await of.call('put', `/payroll/months/2026-01/people/${of.person}/payout`, 422, {
            minutes: 0,
            seen: 1,
            exportedAt: (await of.month('2026-01')).exported?.at,
          })
        ).message,
      ),
    ).toMatch(/^Januar 2026 begann vor mehr als einem Jahr\./)
  })

  it('go out one after the other, so that none is forgotten', async () => {
    const of = await business()

    await of.out('2026-09')
    expect((await of.out('2026-11', 422)).message).toBe('Zuerst ist Oktober 2026 an der Reihe.')
    expect((await of.month('2026-11')).blocked).toContain('Oktober 2026')
    await of.out('2026-10')
    await of.out('2026-11')
  })

  it('stay handed over with a sickness in them, once it may be deleted', async () => {
    const of = await business({ from: '2026-01-01' })
    const last = async () =>
      ((await of.month('2026-01')) as { exported?: { last?: boolean } }).exported?.last

    await of.absent('sickness', '2026-01-14')
    await of.out('2026-01')
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    expect(await last()).toBe(true)
    await of.back('2026-01')
    await of.out('2026-01')

    // A year after the month began, its sickness is not sure to be there any more.
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
    expect(await last()).toBe(false)
    expect(String((await of.back('2026-01', 422)).message)).toMatch(
      /^Dieser Monat begann vor mehr als einem Jahr, und mit ihm gingen Krankheitstage hinaus\..*nicht mehr\.$/,
    )
    expect(short((await of.month('2026-01')).person?.lines)).toContainEqual([
      'sickness',
      '2026-01-14',
      480,
      2,
    ])
  })

  it('stay handed over with the pay of somebody whose file is deleted since', async () => {
    const of = await business({ from: '2026-10-01' })
    const last = async () =>
      ((await of.month('2026-10')) as { exported?: { last?: boolean } }).exported?.last

    // Nothing but that somebody was here is told of a salary, and nothing is lost with it.
    await of.call('put', `/payroll/people/${of.person}`, 204, { salaried: true })
    await of.out('2026-10')
    await of.fileGone()
    expect(await last()).toBe(true)
    await of.back('2026-10')

    const other = await business({ from: '2026-10-01' })

    await other.out('2026-10')
    await other.fileGone()
    expect(
      ((await other.month('2026-10')) as { exported?: { last?: boolean } }).exported?.last,
    ).toBe(false)
    expect(String((await other.back('2026-10', 422)).message)).toMatch(
      /^Mit diesem Monat gingen Angaben zu einer Person hinaus, deren Akte inzwischen gelöscht ist\..*Nachtrag mit dem nächsten\.$/,
    )
  })

  it('after a long time begin with January of last year, and nothing stands in the way', async () => {
    const of = await business()

    vi.setSystemTime(new Date('2024-06-10T10:00:00Z'))
    await admin.query('update working_times set valid_from = $2 where person_id = $1', [
      of.person,
      '2024-01-01',
    ])
    await of.out('2024-05')
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
    expect((await of.out('2025-02', 422)).message).toBe('Zuerst ist Januar 2025 an der Reihe.')
    // Its sicknesses may be deleted by now, and the page says so as long as it can go out.
    expect((await of.month('2025-01')).notes).toEqual([expect.stringContaining('Krankheiten')])
    await of.out('2025-01')
    expect((await of.month('2025-01')).notes).toEqual([])
    expect((await of.month('2025-12')).notes).toEqual([expect.stringContaining('Krankheiten')])
    expect((await of.month('2026-01')).notes).toEqual([])
  })
})

describe('a payout of all there is, out of a month that went out', () => {
  it('stays on the page of its month, where nothing else tells of the person', async () => {
    const of = await business({ from: '2026-09-30' })

    await of.call('put', `/payroll/people/${of.person}`, 204, { salaried: true })
    // With a salary no line for the work: six hours more than agreed are all there is.
    await of.worked('2026-09-30 06:00', '2026-09-30 20:00')
    await of.out('2026-09')
    expect((await of.month('2026-09')).person?.balanceMinutes).toBe(360)

    const payout = async (exportedAt: unknown) =>
      String(
        (
          await of.call('put', `/payroll/months/2026-09/people/${of.person}/payout`, 422, {
            minutes: 360,
            seen: 0,
            exportedAt,
          })
        ).message,
      )

    // Typed into a month that had not gone out, it would go out with the next one unseen.
    for (const exportedAt of [null, undefined, true]) {
      expect(await payout(exportedAt)).toBe(
        'September 2026 ist inzwischen übergeben. Die Auszahlung geht jetzt als Nachtrag mit dem nächsten Monat hinaus. Bitte prüfen und noch einmal eintragen.',
      )
    }

    // And the other way round, where it was taken back since.
    const shown = (await of.month('2026-09')).exported?.at

    await of.back('2026-09')
    expect(await payout(shown)).toBe(
      'September 2026 ist nicht mehr übergeben. Die Auszahlung geht jetzt mit dem Monat selbst hinaus. Bitte prüfen und noch einmal eintragen.',
    )
    await of.out('2026-09')
    // Handed over anew it is another one, which nobody has looked at for this.
    expect(await payout(shown)).toBe(
      'September 2026 wurde inzwischen zurückgenommen und neu übergeben. Bitte prüfen und die Auszahlung noch einmal eintragen.',
    )
    expect((await of.month('2026-09')).person?.payoutMinutes).toBe(0)
    await of.call('put', `/payroll/months/2026-09/people/${of.person}/payout`, 204, {
      minutes: 360,
      seen: 0,
      exportedAt: (await of.month('2026-09')).exported?.at,
    })
    expect((await of.month('2026-09')).person).toMatchObject({
      balanceMinutes: 0,
      payoutMinutes: 360,
      lines: [],
      corrections: [],
    })
    // Set right there, and gone again with nothing left to tell.
    await of.call('put', `/payroll/months/2026-09/people/${of.person}/payout`, 204, {
      minutes: 60,
      seen: 1,
      exportedAt: (await of.month('2026-09')).exported?.at,
    })
    expect((await of.month('2026-09')).person?.balanceMinutes).toBe(300)
  })
})

describe('the account by now', () => {
  it('stands beside that of the month, and is no part of what goes out', async () => {
    const of = await business({ from: '2026-10-26' })

    for (const on of ['26', '27', '28', '29', '30']) {
      await of.worked(`2026-10-${on} 07:00`, `2026-10-${on} 17:00`)
    }

    const before = await of.month('2026-10')
    const now = async () =>
      (
        await of.call(
          'get',
          `/time-account?userId=jonas-${of.id.slice(-12)}&from=2026-12-01&to=2026-12-08`,
          200,
        )
      )['balanceMinutes']

    // Every day since was to be worked, and none is recorded.
    expect(before.person?.balanceMinutes).toBe(600)
    expect(before.person?.balanceNowMinutes).toBe(await now())
    expect(before.person?.balanceNowMinutes).toBeLessThan(0)

    await of.worked('2026-12-08 07:00', '2026-12-08 15:00')

    const after = await of.month('2026-10')

    expect(after.person?.balanceNowMinutes).toBe((before.person?.balanceNowMinutes ?? 0) + 480)
    expect(after.person?.balanceMinutes).toBe(600)
    // Somebody records time all day: that holds up no handover of October.
    expect(after.version).toBe(before.version)
  })
})

describe('a payout taken back', () => {
  it('is not entered again by a request that comes late, and holds nothing up', async () => {
    const of = await business({ from: '2026-09-28' })
    const payout = async (month: string, minutes: number, seen: number, status = 204) =>
      of.call('put', `/payroll/months/${month}/people/${of.person}/payout`, status, {
        minutes,
        seen,
        exportedAt: null,
      })

    for (const day of ['28', '29', '30']) {
      await of.worked(`2026-09-${day} 07:00`, `2026-09-${day} 17:00`)
    }

    await payout('2026-09', 60, 0)
    await payout('2026-09', 0, 1)
    await payout('2026-09', 60, 0, 422)
    // Kept as it stands, one sent before that on the same counts for no more either.
    await payout('2026-09', 0, 2)
    await payout('2026-09', 60, 2, 422)
    // Nothing in October, whose account is far below: no bound for the month before.
    await payout('2026-10', 0, 0)
    await payout('2026-09', 360, 3)
    await payout('2026-09', 0, 4)
    expect((await of.month('2026-09')).person).toMatchObject({
      balanceMinutes: 360,
      payoutMinutes: 0,
      payoutVersion: 5,
    })
    // Nothing paid out before it any more, October may be the first to go out.
    expect((await of.month('2026-10')).blocked).toBeNull()

    const { rows } = await admin.query<{ id: string }>(
      'select user_id as id from people where id = $1',
      [of.person],
    )

    expect(
      (
        await of.call(
          'get',
          `/time-account?userId=${String(rows[0]?.id)}&from=2026-09-01&to=2026-10-31`,
          200,
        )
      )['paidOut'],
    ).toEqual([])
  })
})

describe('a payout of somebody without an access any more', () => {
  it('is only taken back', async () => {
    const of = await business({ from: '2026-10-26' })
    const payout = async (minutes: number, seen: number, status: number) =>
      of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, status, {
        minutes,
        seen,
        exportedAt: (await of.month('2026-10')).exported?.at ?? null,
      })

    for (const on of ['26', '27', '28', '29', '30']) {
      await of.worked(`2026-10-${on} 07:00`, `2026-10-${on} 17:00`)
    }

    await payout(120, 0, 204)
    await admin.query('update people set user_id = null where id = $1', [of.person])
    expect((await of.month('2026-10')).person).toMatchObject({
      balanceMinutes: null,
      balanceNowMinutes: null,
      payoutMinutes: 120,
    })
    await payout(60, 1, 422)
    await payout(0, 1, 204)
    expect((await of.month('2026-10')).person?.payoutMinutes).toBe(0)
  })
})

describe('what the page says beside the month', () => {
  it('has to be seen before it goes out, also where it came up since', async () => {
    const of = await business()

    vi.setSystemTime(new Date('2026-11-30T10:00:00Z'))

    const seen = await of.month('2025-12')

    expect(seen.notes).toEqual([])
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'))
    await of.call('post', '/payroll/months/2025-12/export', 422, { version: seen.version })
    expect((await of.month('2025-12')).notes).toHaveLength(1)
    await of.out('2025-12')
    // Itself it may still be taken back, as long as it can go out again.
    await of.back('2025-12')
  })
})

describe('days off without agreed hours', () => {
  it('are named before the month goes out, and told with their hours once those are agreed', async () => {
    const of = await business({ from: '2026-10-19' })

    await of.worked('2026-10-05 08:00', '2026-10-05 16:00')
    await of.absent('vacation', '2026-10-06', '2026-10-09')
    await of.absent('sickness', '2026-10-12', '2026-10-13')

    const october = await of.month('2026-10')

    expect(october.notes).toEqual([
      expect.stringMatching(
        /^Für Jonas Monteur ist an diesen Tagen keine Arbeitszeit vereinbart: 06\.10\.2026 bis 09\.10\.2026, 12\.10\.2026 bis 13\.10\.2026\./,
      ),
    ])
    expect(october.person).not.toHaveProperty('withoutAgreedHours')
    await of.out('2026-10')
    await admin.query(`update working_times set valid_from = '2026-10-01' where person_id = $1`, [
      of.person,
    ])

    const november = await of.month('2026-11')
    const later = november.person?.corrections.flatMap((each) => short(each.lines) ?? []) ?? []

    expect(november.notes).toEqual([])
    expect(later.filter(([kind]) => kind === 'vacation' || kind === 'sickness')).toEqual([
      // The days themselves were told, only their hours are new.
      ['vacation', '2026-10-06', 480, 0],
      ['vacation', '2026-10-07', 480, 0],
      ['vacation', '2026-10-08', 480, 0],
      ['vacation', '2026-10-09', 480, 0],
      ['sickness', '2026-10-12', 480, 0],
      ['sickness', '2026-10-13', 480, 0],
    ])
  })

  it('are named with the next month, where the agreed hours are gone since', async () => {
    const of = await business({ from: '2026-10-01' })

    await of.absent('vacation', '2026-10-06')
    await of.absent('vacation', '2026-10-20')
    await of.out('2026-10')
    await admin.query(`update working_times set valid_from = '2026-10-19' where person_id = $1`, [
      of.person,
    ])
    expect((await of.month('2026-11')).notes).toEqual([
      expect.stringContaining('keine Arbeitszeit vereinbart: 06.10.2026. Urlaub'),
    ])
  })
})

describe('the hours', () => {
  it('recorded before the first agreed ones are paid as recorded', async () => {
    const of = await business({ from: '2026-10-15' })

    await of.worked('2026-10-05 08:00', '2026-10-05 16:00')
    await of.worked('2026-10-06 08:00', '2026-10-06 14:00')
    // Within the account it is the agreed ones again, whatever was recorded.
    await of.worked('2026-10-15 08:00', '2026-10-15 20:00')

    expect(short((await of.month('2026-10')).person?.lines)).toEqual([
      ['work', null, 480 + 360 + 12 * 480, 0],
    ])
  })

  it('that belong to no file are named before the month goes out', async () => {
    const of = await business({ from: '2026-12-01' })

    await of.worked('2026-11-10 08:00', '2026-11-10 16:00')
    // Recorded twice, it is there once.
    await of.worked('2026-11-10 10:00', '2026-11-10 12:00')
    expect(await of.month('2026-11')).toMatchObject({ unfiled: [], person: {} })
    await admin.query('update people set user_id = null where id = $1', [of.person])
    expect((await of.month('2026-11')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 480 }])
    expect((await of.month('2026-10')).unfiled).toEqual([])
  })

  it('from outside the time of a file are named too, and never paid with it', async () => {
    const of = await business({ from: '2026-12-01' })

    await of.worked('2026-10-20 08:00', '2026-10-20 16:00')
    await of.worked('2026-11-10 08:00', '2026-11-10 16:00')
    await admin.query("update people set left_on = '2026-10-15' where id = $1", [of.person])
    expect((await of.month('2026-11')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 480 }])
    // In the month somebody leaves, up to that day and no longer.
    await of.worked('2026-10-15 22:00', '2026-10-16 06:00')

    const october = await of.month('2026-10')

    expect(october.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 480 }])
    expect(short(october.person?.lines)).toEqual([['work', null, 480, 0]])
    // Nor before the first day.
    await admin.query("update people set left_on = null, joined_on = '2026-10-16' where id = $1", [
      of.person,
    ])

    const joined = await of.month('2026-10')

    expect(joined.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 480 }])
    expect(short(joined.person?.lines)).toEqual([['work', null, 480, 0]])
    // Also once the month went out: only what is of a deleted file is out with it.
    await of.out('2026-10')
    expect((await of.month('2026-10')).unfiled).toEqual(joined.unfiled)
  })

  it('of a file deleted since are named only where the month went out without it', async () => {
    const of = await business()

    await of.worked('2026-10-06 08:00', '2026-10-06 16:00')
    await of.worked('2026-11-10 08:00', '2026-11-10 16:00')
    await of.out('2026-10')

    const sent = (await of.month('2026-10')).person?.lines

    // The hours agreed for the month.
    expect(short(sent)).toEqual([['work', null, 10_560, 0]])
    await of.fileGone()

    expect(await of.month('2026-10')).toMatchObject({ unfiled: [], people: [{ lines: sent }] })
    expect((await of.month('2026-11')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 480 }])
  })

  it('of a file deleted since are named where they came after the last handover with it', async () => {
    const of = await business()
    const first = await of.worked('2026-10-06 08:00', '2026-10-06 16:00')

    await of.out('2026-10')
    // Told with the next month, which goes out with the file.
    await of.worked('2026-10-20 08:00', '2026-10-20 11:00')
    await of.out('2026-11')

    const late = await of.worked('2026-10-21 08:00', '2026-10-21 10:00')

    expect((await of.month('2026-10')).unfiled).toEqual([])
    await of.fileGone()

    const sent = await of.month('2026-10')

    expect(sent.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 120 }])
    // Put right since: what went out stays so, and what came late does, too.
    const again = await of.worked('2026-10-06 09:00', '2026-10-06 17:00', null, first)

    await of.worked('2026-10-06 07:00', '2026-10-06 15:00', null, again)
    await of.worked('2026-10-21 08:00', '2026-10-21 11:00', null, late)

    const now = await of.month('2026-10')

    expect(now.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 180 }])
    // What went out stands as it was.
    expect(now.people).toEqual(sent.people)
  })

  it.each([
    ['2027-09-30', []],
    // From then on a change in October is told no more, and November went out without it.
    ['2027-10-01', [{ name: 'Jonas Monteur', minutes: 120 }]],
  ])(
    'of a file deleted since are named where a handover on %s told them or not',
    async (day, unfiled) => {
      const of = await business()

      await of.worked('2026-10-06 08:00', '2026-10-06 16:00')
      await of.out('2026-10')
      await of.worked('2026-10-20 08:00', '2026-10-20 10:00')
      vi.setSystemTime(new Date(`${day}T10:00:00Z`))
      await of.out('2026-11')
      // The day of the handover counts, and not the one the file goes.
      vi.setSystemTime(new Date('2027-10-05T10:00:00Z'))
      await of.fileGone()
      expect((await of.month('2026-10')).unfiled).toEqual(unfiled)
    },
  )

  it('of a file deleted since are named where the handover had to wait past midnight', async () => {
    const of = await business()
    // Somebody else, who stays: the months go out for them.
    const { rows } = await admin.query<{ id: string }>(
      "insert into people (tenant_id, name) values ($1, 'Petra Prüfer') returning id",
      [of.id],
    )

    await of.call('put', `/payroll/people/${rows[0]?.id ?? ''}`, 204, { personnelNumber: 1_002 })
    await of.call('put', `/payroll/people/${of.person}`, 204, {
      personnelNumber: 1_001,
      salaried: true,
    })
    await of.worked('2026-10-06 08:00', '2026-10-06 16:00')
    await admin.query("update people set left_on = '2026-10-31' where id = $1", [of.person])
    await of.out('2026-10')
    // Paid by the month: it changes no line, neither before midnight nor after.
    await of.worked('2026-10-20 08:00', '2026-10-20 10:00')
    // The last minute a change in October is told, and then the first one it is not.
    vi.setSystemTime(new Date('2027-09-30T21:59:00Z'))

    const { version } = await of.month('2026-11')
    const first = heldOpen(database, of.id, (tx) => holdExports(tx))

    await first.open

    const answer = of.call('post', '/payroll/months/2026-11/export', 422, { version })

    try {
      await untilWaiting(admin, answer)
      vi.setSystemTime(new Date('2027-09-30T22:01:00Z'))
    } finally {
      first.release()
    }

    await first.done
    // October is none of its months any more, and somebody looks at it again without it.
    expect(String((await answer).message)).toContain('hat sich geändert, seit er geladen wurde')
    await of.out('2026-11')
    await of.fileGone()
    expect((await of.month('2026-10')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 120 }])
  })

  it('of a file deleted since went out with a handover that had nothing to tell of them', async () => {
    const of = await business()
    // Somebody else, who stays: the months go out for them.
    const { rows } = await admin.query<{ id: string }>(
      "insert into people (tenant_id, name) values ($1, 'Petra Prüfer') returning id",
      [of.id],
    )

    await of.call('put', `/payroll/people/${rows[0]?.id ?? ''}`, 204, { personnelNumber: 1_002 })
    await of.call('put', `/payroll/people/${of.person}`, 204, {
      personnelNumber: 1_001,
      salaried: true,
    })
    await of.worked('2026-09-08 08:00', '2026-09-08 16:00')
    await admin.query("update people set left_on = '2026-09-30' where id = $1", [of.person])
    await of.out('2026-09')
    // Of somebody paid by the month a late hour changes nothing, and October says nothing of them.
    await of.worked('2026-09-21 08:00', '2026-09-21 10:00')
    await of.out('2026-10')
    expect(
      (
        await admin.query(
          "select 1 from payroll_lines l join payroll_exports e on e.id = l.export_id where l.person_id = $1 and e.month = '2026-10-01'",
          [of.person],
        )
      ).rows,
    ).toEqual([])
    await of.fileGone()
    expect((await of.month('2026-09')).unfiled).toEqual([])
    // And without the file no handover looks for what comes then.
    await of.worked('2026-09-22 08:00', '2026-09-22 11:00')
    await of.out('2026-11')
    expect((await of.month('2026-09')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 180 }])
  })

  it('of a file deleted since went out with their own month, however late that was', async () => {
    const of = await business()

    await of.worked('2025-06-03 08:00', '2025-06-03 16:00')
    await of.out('2025-06')
    await of.fileGone()
    expect((await of.month('2025-06')).unfiled).toEqual([])
  })

  it('of a file deleted since are named without those that lie in what went out', async () => {
    const of = await business()

    await of.worked('2026-10-06 08:00', '2026-10-06 16:00')
    await of.out('2026-10')
    await of.fileGone()
    await of.worked('2026-10-06 10:00', '2026-10-06 12:00')
    expect((await of.month('2026-10')).unfiled).toEqual([])
    // Of one that goes on after it, what goes on.
    await of.worked('2026-10-06 15:00', '2026-10-06 18:00')
    expect((await of.month('2026-10')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 120 }])
  })

  it('of a file deleted since lie in a night that went out with the month it began in', async () => {
    const [before, after] = [await business(), await business()]

    // October went out, and with it the night into November, which did not.
    await before.worked('2026-10-31 20:00', '2026-11-01 04:00')
    await before.out('2026-10')
    await before.fileGone()
    await before.worked('2026-11-01 01:00', '2026-11-01 03:00')
    expect((await before.month('2026-11')).unfiled).toEqual([])

    // The night into October is of September, which never did.
    await after.worked('2026-09-30 20:00', '2026-10-01 04:00')
    await after.out('2026-10')
    await after.fileGone()
    await after.worked('2026-10-01 01:00', '2026-10-01 03:00')
    expect((await after.month('2026-10')).unfiled).toEqual([
      { name: 'Jonas Monteur', minutes: 120 },
    ])

    // Begun half an hour after midnight here, when it is still October in UTC.
    const early = await business()

    await early.worked('2026-11-01 00:30', '2026-11-01 04:30')
    await early.out('2026-11')
    await early.fileGone()
    expect((await early.month('2026-11')).unfiled).toEqual([])
  })

  it('that come while a month goes out are read, or named once the file is deleted', async () => {
    const of = await business()
    const client = await admin.connect()
    /** Begins to record 60 minutes, as slowly as it wants: they are there once `then` is through. */
    const slowly = async (day: string, first: 'read' | 'write', then: () => Promise<void>) => {
      const write = () =>
        client.query(
          `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
             select tenant_id, user_id, 'work', $2::timestamptz, $2::timestamptz + interval '1 hour'
               from people where id = $1`,
          [of.person, `${day} 08:00+01`],
        )

      await client.query('begin')
      await client.query(
        "select set_config('app.user_id', (select user_id from people where id = $1), true)",
        [of.person],
      )

      if (first === 'write') {
        await write()
      }

      await then()

      if (first === 'read') {
        await write()
      }

      await client.query('commit')
    }

    try {
      let handover: Promise<unknown> = Promise.resolve()

      // Written already: the handover waits for it, and what the page showed is not all any more.
      await slowly('2026-11-03', 'write', async () => {
        const { version } = await of.call('get', '/payroll/months/2026-11', 200)

        handover = of.call('post', '/payroll/months/2026-11/export', 422, { version })
        await waitingFor(admin, client, handover)
      })
      await handover

      // Begun only, and written once the month is out: of the clock it is the earlier one.
      await slowly('2026-11-04', 'read', async () => {
        await of.out('2026-11')
      })
    } finally {
      await client.query('rollback')
      client.release()
    }

    expect((await of.month('2026-11')).unfiled).toEqual([])
    await of.fileGone()
    expect((await of.month('2026-11')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 60 }])
  })

  it('from after the last day take none from the shift that ran into it', async () => {
    const of = await business()

    await admin.query("update people set left_on = '2026-10-30' where id = $1", [of.person])
    await of.worked('2026-10-30 14:00', '2026-10-31 02:00')

    const { person: before } = await of.month('2026-10')

    // The agreed ones of 22 days, however long the last one was.
    expect(short(before?.lines)).toEqual([['work', null, 22 * 480, 0]])
    await of.worked('2026-10-31 00:30', '2026-10-31 02:30')

    const after = await of.month('2026-10')

    expect(short(after.person?.lines)).toEqual(short(before?.lines))
    expect(after.person?.balanceMinutes).toBe(before?.balanceMinutes)
    expect(after.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 120 }])
  })

  it('put right to after the last day count neither there nor where they were', async () => {
    const of = await business()

    await admin.query("update people set left_on = '2026-10-30' where id = $1", [of.person])

    const before = (await of.month('2026-10')).person?.balanceMinutes

    const wrong = await of.worked('2026-10-30 08:00', '2026-10-30 12:00')

    expect((await of.month('2026-10')).person?.balanceMinutes).toBe(Number(before) + 240)
    await of.worked('2026-10-31 08:00', '2026-10-31 12:00', null, wrong)

    const after = await of.month('2026-10')

    expect(after.person?.balanceMinutes).toBe(before)
    expect(after.unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 240 }])
  })

  it('without a file are there once over the turn of a month, too', async () => {
    const of = await business({ from: '2026-12-01' })

    await admin.query('update people set user_id = null where id = $1', [of.person])
    await of.worked('2026-10-31 20:00', '2026-11-01 08:00')
    await of.worked('2026-11-01 06:00', '2026-11-01 10:00')
    expect((await of.month('2026-10')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 600 }])
    expect((await of.month('2026-11')).unfiled).toEqual([{ name: 'Jonas Monteur', minutes: 240 }])
  })

  it('agreed with somebody without an access go out as well, and they have no account', async () => {
    const of = await business({ access: false })
    const { person } = await of.month('2026-10')

    expect(short(person?.lines)).toEqual([['work', null, 22 * 480, 0]])
    expect(person?.balanceMinutes).toBeNull()
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 422, {
      minutes: 60,
      seen: 0,
      exportedAt: null,
    })
  })

  it('of the account are paid out once, also in an earlier month after a later one', async () => {
    const of = await business({ from: '2026-09-28' })

    for (const day of ['28', '29', '30']) {
      await of.worked(`2026-09-${day} 07:00`, `2026-09-${day} 17:00`)
    }

    // October is worked as agreed: the six hours of September are still there at its end.
    for (let day = 1; day <= 30; day += 1) {
      const on = `2026-10-${String(day).padStart(2, '0')}`

      if (![0, 6].includes(new Date(`${on}T00:00:00Z`).getUTCDay())) {
        await of.worked(`${on} 08:00`, `${on} 16:00`)
      }
    }

    const payout = async (month: string, minutes: number, status = 204, seen = 0) =>
      of.call('put', `/payroll/months/${month}/people/${of.person}/payout`, status, {
        minutes,
        seen,
        exportedAt: (await of.month(month)).exported?.at ?? null,
      })

    await payout('2026-10', 300)
    await payout('2026-09', 61, 422)
    await payout('2026-09', 60)
    expect((await of.month('2026-10')).person?.balanceMinutes).toBe(0)
    // At the same time only one of two gets the same hours, also where no
    // settings are there that would hold them apart.
    await admin.query('delete from payroll_settings where tenant_id = $1', [of.id])
    await payout('2026-09', 0, 204, 1)
    await payout('2026-10', 0, 204, 1)

    const first = heldOpen(database, of.id, (tx) =>
      setPayout(tx, of.id, '2026-09', of.person, 360, 2, null),
    )

    await first.open

    const second = payout('2026-10', 360, 422, 2)

    // Let go also where the wait fails, so that no transaction stays open.
    try {
      await untilWaiting(admin, second)
    } finally {
      first.release()
    }

    await first.done
    await second
  })

  it('of a person wait while a month goes out, which reads them twice', async () => {
    const of = await business({ from: '2026-09-01' })
    // What a handover holds before it reads anything; nothing else is locked or written.
    let holder = 0
    const first = heldOpen(database, of.id, async (tx) => {
      holder = Number((await tx.execute(sql`select pg_backend_pid() as pid`)).rows[0]?.['pid'])
      await holdExports(tx)
    })

    await first.open

    let answered = false
    const second = of
      .call('put', `/payroll/people/${of.person}`, 204, {
        personnelNumber: 1_002,
        businessIsFirstWorkplace: false,
      })
      .finally(() => {
        answered = true
      })

    // Let go also where the wait fails, so that no transaction stays open.
    try {
      // The change waits for the handover's lock, and is not answered before it lets go.
      await expect
        .poll(
          async () =>
            (
              await admin.query<{ n: number }>(
                'select count(*)::int as n from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))',
                [holder],
              )
            ).rows[0]?.n,
          { timeout: 2000 },
        )
        .toBe(1)
      expect(answered).toBe(false)
    } finally {
      first.release()
    }

    await first.done
    await second
  })

  it('wait for one another, with the settings, a month that goes out and one taken back', async () => {
    const of = await business()

    for (const send of [
      () => of.call('put', '/payroll/settings', 204, { ...numbers, clientNumber: 18 }),
      () =>
        of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
          minutes: 0,
          seen: 0,
          exportedAt: null,
        }),
      () => of.out('2026-10'),
      () => of.back('2026-10'),
    ]) {
      const first = heldOpen(database, of.id, (tx) => holdExports(tx))

      await first.open

      let answered = false
      const second = send().finally(() => {
        answered = true
      })

      // Let go also where the wait fails, so that no transaction stays open.
      try {
        await untilWaiting(admin, second)
        // Without a lock nobody waits, and the answer is there.
        expect(answered).toBe(false)
      } finally {
        first.release()
      }

      await first.done
      await second
    }
  })

  it('is not taken back once its month is too long ago to go out again', async () => {
    const of = await business({ from: '2025-11-01' })

    vi.setSystemTime(new Date('2025-12-09T10:00:00Z'))
    await of.worked('2025-11-06 08:00', '2025-11-06 16:00')
    await of.out('2025-11')
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    // The page offers it no more, and a request is refused.
    expect(
      ((await of.call('get', '/payroll/months/2025-11', 200)) as { exported?: { last?: boolean } })
        .exported?.last,
    ).toBe(false)
    expect(String((await of.back('2025-11', 422)).message)).toBe(
      'Dieser Monat ist zu lange her, um ihn zurückzunehmen: Übergeben ließe er sich danach nicht mehr.',
    )
    expect(
      (
        await admin.query<{ n: number }>(
          'select count(*)::int as n from payroll_lines where tenant_id = $1',
          [of.id],
        )
      ).rows[0]?.n,
    ).toBeGreaterThan(0)
  })

  it('paid out of a month go out with it, before any later month, and put right with the next', async () => {
    const of = await business({ from: '2026-09-28' })
    const payout = async (month: string, minutes: number, status = 204, seen = 0) =>
      of.call('put', `/payroll/months/${month}/people/${of.person}/payout`, status, {
        minutes,
        seen,
        exportedAt: (await of.month(month)).exported?.at ?? null,
      })

    for (const day of ['28', '29', '30']) {
      await of.worked(`2026-09-${day} 07:00`, `2026-09-${day} 17:00`)
    }

    await payout('2026-09', 240)
    expect((await of.month('2026-10')).blocked).toBe('Zuerst ist September 2026 an der Reihe.')
    await of.out('2026-10', 422)
    await of.out('2026-09')
    expect(short((await of.month('2026-09')).person?.lines)).toContainEqual([
      'overtime',
      null,
      240,
      0,
    ])
    // Put right after it went out: the next month takes the difference back, the
    // month itself stays as it went out, and the hours are on the account again.
    await payout('2026-09', 180, 204, 1)

    const [september, october] = [await of.month('2026-09'), await of.month('2026-10')]

    expect(short(september.person?.lines)).toContainEqual(['overtime', null, 240, 0])
    expect(september.person?.payoutMinutes).toBe(180)
    expect(october.person?.corrections.map((each) => [each.month, short(each.lines)])).toEqual([
      ['2026-09', [['overtime', null, -60, 0]]],
    ])
    expect(september.person?.balanceMinutes).toBe(180)
  })

  it('paid out long after somebody left go out as well', async () => {
    const of = await business({ from: '2026-06-01' })

    await of.worked('2026-06-06 08:00', '2026-06-06 18:00')
    await of.absent('vacation', '2026-06-01', '2026-06-30')
    await admin.query("update people set left_on = '2026-06-30' where id = $1", [of.person])
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
      minutes: 60,
      seen: 0,
      exportedAt: null,
    })
    expect(short((await of.month('2026-10')).person?.lines)).toEqual([['overtime', null, 60, 0]])
    // Taken back it leaves nothing in the month, whatever still stands on the account.
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
      minutes: 0,
      seen: 1,
      exportedAt: null,
    })
    expect((await of.month('2026-10')).person).toBeUndefined()
  })

  it('are not paid out of a month that went out, where its change would only go out too late', async () => {
    const of = await business()

    await admin.query(
      `insert into payroll_exports (tenant_id, month, settings)
         values ($1, '2026-01-01', $2), ($1, '2026-11-01', $2)`,
      [of.id, JSON.stringify(numbers)],
    )
    // On New Year's Eve December has not gone out, and January is a year ago then.
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    expect(
      String(
        (
          await of.call('put', `/payroll/months/2026-01/people/${of.person}/payout`, 422, {
            minutes: 60,
            seen: 0,
            exportedAt: (await of.month('2026-01')).exported?.at,
          })
        ).message,
      ),
    ).toContain('für einen Nachtrag zu lange her')
    // The page promises no change either, though the year is not over yet.
    expect((await of.month('2026-01')).changesTold).toBe(false)
    expect((await of.month('2026-11')).changesTold).toBe(true)
  })

  it('are not paid out of a month the account is summed up past (#1329)', async () => {
    const of = await business({ from: '2026-09-01' })

    await of.absent('vacation', '2026-09-01', '2026-11-30')
    await of.worked('2026-10-10 08:00', '2026-10-10 18:00')
    await admin.query(
      `insert into time_account_carries
           (tenant_id, person_id, through_day, balance_minutes, worked_minutes, user_id, entries_until)
         select $1, id, '2026-10-31', 600, 600, user_id, 9007199254740991 from people where id = $2`,
      [of.id, of.person],
    )
    expect((await of.month('2026-10')).person).toMatchObject({ balanceMinutes: null })

    const answer = await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 422, {
      minutes: 60,
      seen: 0,
      exportedAt: null,
    })

    expect(answer['message']).toContain('bis zum 31.10.2026 zusammengefasst')
    await of.call('put', `/payroll/months/2026-11/people/${of.person}/payout`, 204, {
      minutes: 60,
      seen: 0,
      exportedAt: null,
    })
    expect((await of.month('2026-11')).person?.balanceMinutes).toBe(540)

    // What was paid out of it before is in the sum, and only taken back: the hours return.
    await admin.query(
      `insert into overtime_payouts (tenant_id, person_id, month, minutes) values ($1, $2, '2026-10-01', 30)`,
      [of.id, of.person],
    )
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 422, {
      minutes: 20,
      seen: 1,
      exportedAt: null,
    })
    await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 204, {
      minutes: 0,
      seen: 1,
      exportedAt: null,
    })
    expect((await of.month('2026-11')).person?.balanceMinutes).toBe(570)

    // Taken back it stands with nothing, as everywhere else, and the hours return only once:
    // not for the same page again, and not for one that shows it taken back.
    for (const seen of [1, 2]) {
      await of.call('put', `/payroll/months/2026-10/people/${of.person}/payout`, 422, {
        minutes: 0,
        seen,
        exportedAt: null,
      })
    }

    const { rows } = await admin.query<{ minutes: number; version: number }>(
      `select minutes, version from overtime_payouts where person_id = $1 and month = '2026-10-01'`,
      [of.person],
    )

    expect(rows).toEqual([{ minutes: 0, version: 2 }])
    expect((await of.month('2026-11')).person?.balanceMinutes).toBe(570)

    // Taken back while the file has no access, the hours are there once it has it again.
    await admin.query(
      `insert into overtime_payouts (tenant_id, person_id, month, minutes) values ($1, $2, '2026-09-01', 45)`,
      [of.id, of.person],
    )

    const { rows: files } = await admin.query<{ user_id: string }>(
      'select user_id from people where id = $1',
      [of.person],
    )

    await admin.query('update people set user_id = null where id = $1', [of.person])
    // Nothing is paid out without one, whatever month it is.
    for (const month of ['2026-10', '2026-11']) {
      await of.call('put', `/payroll/months/${month}/people/${of.person}/payout`, 422, {
        minutes: month === '2026-11' ? 90 : 10,
        seen: month === '2026-11' ? 1 : 2,
        exportedAt: null,
      })
    }
    await of.call('put', `/payroll/months/2026-09/people/${of.person}/payout`, 204, {
      minutes: 0,
      seen: 1,
      exportedAt: null,
    })
    await admin.query('update people set user_id = $2 where id = $1', [
      of.person,
      files[0]?.user_id,
    ])
    expect((await of.month('2026-11')).person?.balanceMinutes).toBe(615)

    // And while the account begins only after the sum, once the day of joining is put right.
    await admin.query(
      `update overtime_payouts set minutes = 15 where person_id = $1 and month = '2026-09-01'`,
      [of.person],
    )

    const joined = (on: string | null) =>
      admin.query('update people set joined_on = $2 where id = $1', [of.person, on])

    await joined('2026-11-05')
    await of.call('put', `/payroll/months/2026-09/people/${of.person}/payout`, 204, {
      minutes: 0,
      seen: 3,
      exportedAt: null,
    })
    await joined(null)
    expect((await of.month('2026-11')).person?.balanceMinutes).toBe(630)
  })

  it('are not paid out of a month the payroll hears nothing of any more', async () => {
    const of = await business({ from: '2025-09-01' })
    const payout = async (month: string, status: number, seen = 0) =>
      of.call('put', `/payroll/months/${month}/people/${of.person}/payout`, status, {
        minutes: 60,
        seen,
        exportedAt: (await of.month(month)).exported?.at ?? null,
      })

    await of.worked('2025-09-06 08:00', '2025-09-06 18:00')
    await admin.query(
      `insert into absences (tenant_id, person_id, kind, state, first_day, last_day)
         values ($1, $2, 'vacation', 'approved', '2025-09-01', '2026-12-31')`,
      [of.id, of.person],
    )

    // Before the first month that went out.
    vi.setSystemTime(new Date('2025-12-09T10:00:00Z'))
    await of.out('2025-11')
    await payout('2025-10', 422)
    // The month that went out says that it may still be, and is.
    expect(await of.month('2025-11')).toMatchObject({
      exported: { payable: true },
      changesTold: true,
    })
    await payout('2025-11', 204)
    // And a year after its month went out.
    vi.setSystemTime(new Date('2026-11-01T10:00:00Z'))
    expect(await of.month('2025-11')).toMatchObject({
      exported: { payable: false },
      changesTold: false,
    })
    await payout('2025-11', 422, 1)
  })
})
