import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The payroll of a month (#348): that a month goes out once and complete, that
 * what changes afterwards is told with the next one, that overtime paid out
 * leaves the account of time, and who may do it. The tests go on from one
 * another, as the months do. What a line is and how the files look, the tests
 * in `domain` hold.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }
const owner = as(north.id, 'owner')
const office = as(north.id, 'office')
const technician = as(north.id, 'technician')
const elsewhere = as(south.id, 'owner')

let admin: Pool
let database: Database
let app: INestApplication
let jonas: string
let lena: string
let foreign: string

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put' | 'delete',
  path: string,
  status: number,
  /** Null sends nothing at all. */
  body: Body | null = {},
  who = office,
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : (body ?? undefined))

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

const sentence = (answer: Body) => String(answer['message'])

async function planted(statement: string, values: unknown[]): Promise<string> {
  return String(
    (await admin.query<{ id: string }>(`${statement} returning id`, values)).rows[0]?.id,
  )
}

async function worked(from: string, until: string): Promise<void> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query("select set_config('app.user_id', 'jonas', true)")
    await client.query(
      `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         values ($1, 'jonas', 'work', $2::timestamp at time zone 'Europe/Berlin', $3::timestamp at time zone 'Europe/Berlin')`,
      [north.id, from, until],
    )
    await client.query('commit')
  } finally {
    client.release()
  }
}

const absent = (kind: 'vacation' | 'sickness', on: string) =>
  admin.query(
    `insert into absences (tenant_id, person_id, kind, state, first_day, last_day)
       values ($1, $2, $3, 'approved', $4, $4)`,
    [north.id, jonas, kind, on],
  )

interface Line {
  kind: string
  on: string | null
  minutes: number
  halfDays: number
}

interface Month {
  version: string
  gaps: string[]
  blocked: string | null
  exported: { at: string; last: boolean; files: string[] } | null
  people: {
    name: string
    balanceMinutes: number | null
    payoutMinutes: number
    lines: Line[]
    corrections: { month: string; lines: Line[] }[]
  }[]
}

async function month(of: string) {
  const answer = (await call('get', `/payroll/months/${of}`, 200)) as unknown as Month

  return { ...answer, person: answer.people.find((each) => each.name === 'Jonas Monteur') }
}

const short = (lines: readonly Line[] | undefined) =>
  lines?.map((each) => [each.kind, each.on, each.minutes, each.halfDays])

const settings = {
  program: 'lodas',
  adviserNumber: 28_547,
  clientNumber: 17,
  wageTypes: { work: 440, overtime: 441, vacation: 450, sickness: 451 },
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') })
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('test', 'Petra Prüfer', 'petra@example.de'), ('jonas', 'Jonas Monteur', 'jonas@example.de')`,
  )
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'test', '{owner}'), ($1, 'jonas', '{technician}'), ($2, 'test', '{owner}')`,
    [north.id, south.id],
  )
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  jonas = await planted(
    "insert into people (tenant_id, name, user_id) values ($1, 'Jonas Monteur', 'jonas')",
    [north.id],
  )
  lena = await planted("insert into people (tenant_id, name) values ($1, 'Lena Planung')", [
    north.id,
  ])
  foreign = await planted("insert into people (tenant_id, name) values ($1, 'Frida Fremd')", [
    south.id,
  ])
  // Eight hours every Monday: four of them in September 2026 and in October.
  await admin.query(
    `insert into working_times (tenant_id, person_id, valid_from, monday_minutes)
       values ($1, $2, '2026-09-01', 480)`,
    [north.id, jonas],
  )

  for (const day of ['07', '14', '21', '28']) {
    await worked(`2026-09-${day} 08:00`, `2026-09-${day} 17:00`)
  }
})

afterAll(async () => {
  vi.useRealTimers()
  await app.close()
  await database.close()
  await admin.end()
})

describe('the numbers of the payroll', () => {
  it('are set by the owner, within what the program takes, and nothing unknown', async () => {
    await call('put', '/payroll/settings', 403, settings, office)
    await call('put', '/payroll/settings', 422, { ...settings, program: 'sage' }, owner)
    await call('put', '/payroll/settings', 422, null, owner)
    await call('put', '/payroll/settings', 422, { ...settings, adviserNumber: 12 }, owner)
    await call('put', '/payroll/settings', 422, { ...settings, adviserNumber: 'abc' }, owner)
    await call('put', '/payroll/settings', 422, { ...settings, wageTypes: { lunch: 1 } }, owner)
    await call('put', '/payroll/settings', 422, { ...settings, wageTypes: { work: '440' } }, owner)
    await call('put', '/payroll/settings', 204, { ...settings, clientNumber: null }, owner)
    // Kept again, it is the same row.
    await call('put', '/payroll/settings', 204, { ...settings, clientNumber: null }, owner)
    expect(await call('get', '/payroll/settings', 200)).toEqual({
      settings: { ...settings, clientNumber: null },
      settingsVersion: 1,
      people: [
        {
          personId: jonas,
          name: 'Jonas Monteur',
          personnelNumber: null,
          salaried: false,
          businessIsFirstWorkplace: true,
          version: 0,
        },
        {
          personId: lena,
          name: 'Lena Planung',
          personnelNumber: null,
          salaried: false,
          businessIsFirstWorkplace: true,
          version: 0,
        },
      ],
    })
  })

  it('are not set back to what a page still shows, after somebody else changed them', async () => {
    const before = { ...settings, clientNumber: null }
    const theirs = { ...before, wageTypes: { ...before.wageTypes, work: 999 } }
    const mine = { ...before, adviserNumber: 28_999 }
    const seen = 1

    await call('put', '/payroll/settings', 422, { ...theirs, seen: null }, owner)
    await call('put', '/payroll/settings', 204, { ...theirs, seen }, owner)
    expect(await call('put', '/payroll/settings', 422, { ...mine, seen }, owner)).toMatchObject({
      message: expect.stringContaining('inzwischen geändert') as string,
    })
    await call('put', '/payroll/settings', 422, { ...mine, seen: 'x' }, owner)
    // An answer that got lost: the same again is kept already.
    await call('put', '/payroll/settings', 204, { ...theirs, seen }, owner)
    expect(await call('get', '/payroll/settings', 200)).toMatchObject({
      settings: theirs,
      settingsVersion: 2,
    })
    await call('put', '/payroll/settings', 204, { ...before, seen: 2 }, owner)
    // Put back to what it was, and only now the first one comes once more.
    await call('put', '/payroll/settings', 422, { ...theirs, seen }, owner)
    // Kept as it stands, one sent before that on the same counts for no more either.
    await call('put', '/payroll/settings', 204, { ...before, seen: 3 }, owner)
    await call('put', '/payroll/settings', 422, { ...theirs, seen: 3 }, owner)
    expect(await call('get', '/payroll/settings', 200)).toMatchObject({ settings: before })
  })

  it('of a person are not set back either, by an older page or a request that comes late', async () => {
    const path = `/payroll/people/${jonas}`
    const entered = async () =>
      ((await call('get', '/payroll/settings', 200)) as unknown as { people: object[] }).people[0]

    await call('put', path, 204, { salaried: true, seen: 0 })
    expect(await entered()).toMatchObject({ salaried: true, version: 1 })
    // An answer that got lost: the same again is kept already.
    await call('put', path, 204, { salaried: true, seen: 0 })
    await call('put', path, 204, { salaried: false, seen: 1 })
    // Put right, and only now the first one comes once more.
    expect(sentence(await call('put', path, 422, { salaried: true, seen: 0 }))).toContain(
      'inzwischen geändert',
    )
    await call('put', path, 422, { businessIsFirstWorkplace: false, seen: 1 })
    await call('put', path, 422, { personnelNumber: 7, seen: null })
    // Kept as it stands, one sent before that on the same counts for no more either.
    await call('put', path, 204, { salaried: false, seen: 2 })
    await call('put', path, 422, { salaried: true, seen: 2 })
    expect(await entered()).toMatchObject({
      personnelNumber: null,
      salaried: false,
      businessIsFirstWorkplace: true,
      version: 3,
    })
  })

  it('of a person are theirs alone', async () => {
    await call('put', `/payroll/people/${jonas}`, 422, { personnelNumber: 100_000 })
    await call('put', `/payroll/people/${jonas}`, 204, { personnelNumber: 1_001 })
    expect(
      sentence(await call('put', `/payroll/people/${lena}`, 422, { personnelNumber: 1_001 })),
    ).toBe('Die Personalnummer 1001 hat schon Jonas Monteur.')
    // Who left is not in the list for good, and still has the number.
    await admin.query("update people set left_on = '2025-03-31' where id = $1", [jonas])
    expect(
      sentence(await call('put', `/payroll/people/${lena}`, 422, { personnelNumber: 1_001 })),
    ).toBe('Die Personalnummer 1001 hat schon Jonas Monteur, ausgetreten am 31.03.2025.')
    await admin.query('update people set left_on = null where id = $1', [jonas])
    await call('put', `/payroll/people/${lena}`, 204, { salaried: true })
    // A yes or a no: a word that only looks like one is refused.
    await call('put', `/payroll/people/${lena}`, 422, { salaried: 'true' })
    // Nothing sent is no word on somebody, and what is not sent stays as it is.
    await call('put', `/payroll/people/${lena}`, 422, null)
    await call('put', `/payroll/people/${lena}`, 422, {})
    await call('put', `/payroll/people/${lena}`, 422, { businessIsFirstWorkplace: 'false' })
    await call('put', `/payroll/people/${jonas}`, 204, { salaried: true })
    await call('put', `/payroll/people/${jonas}`, 204, { businessIsFirstWorkplace: false })
    await call('put', `/payroll/people/${jonas}`, 204, { personnelNumber: 1_001 })
    expect(
      (
        await admin.query(
          `select personnel_number, salaried, business_is_first_workplace as here
             from payroll_people where person_id = $1`,
          [jonas],
        )
      ).rows,
    ).toEqual([{ personnel_number: 1_001, salaried: true, here: false }])
    await call('put', `/payroll/people/${jonas}`, 204, {
      salaried: false,
      businessIsFirstWorkplace: true,
    })
    await call('put', `/payroll/people/${foreign}`, 422, { personnelNumber: 7 })
  })
})

describe('a month', () => {
  it('has the agreed hours, and the rest stays on the account until it is paid out', async () => {
    const september = await month('2026-09')

    expect(short(september.person?.lines)).toEqual([['work', null, 1_920, 0]])
    expect(september.person?.balanceMinutes).toBe(240)
    expect(september.gaps).toEqual(['Es fehlt die Mandantennummer.'])

    const payout = `/payroll/months/2026-09/people/${jonas}/payout`

    await call('put', payout, 422, { minutes: 241, seen: 0, exportedAt: null })
    await call('put', payout, 204, { minutes: 240, seen: 0, exportedAt: null })
    // Set again it replaces the first, and does not add to it.
    await call('put', payout, 204, { minutes: 180, seen: 1, exportedAt: null })
    // A page that showed what was before is not set over what was set meanwhile, nor one that says nothing.
    for (const seen of [1, undefined]) {
      expect(
        sentence(await call('put', payout, 422, { minutes: 120, seen, exportedAt: null })),
      ).toBe('Die Auszahlung wurde inzwischen geändert. Bitte prüfen und noch einmal eintragen.')
    }

    await call('put', payout, 422, null)

    const { person } = await month('2026-09')

    expect([person?.payoutMinutes, person?.balanceMinutes]).toEqual([180, 60])
    expect(short(person?.lines)).toEqual([
      ['work', null, 1_920, 0],
      ['overtime', null, 180, 0],
    ])
    // The account of time has it, in the month and in every later one.
    for (const [from, to, before, paidOut] of [
      ['2026-09-01', '2026-09-30', 0, [{ month: '2026-09', minutes: 180 }]],
      ['2026-10-01', '2026-10-31', 60, []],
    ] as const) {
      const account = await call('get', `/time-account?userId=jonas&from=${from}&to=${to}`, 200)

      expect([account['balanceBeforeMinutes'], account['paidOut']]).toEqual([before, paidOut])
    }
  })

  it('goes out once, complete, and only when it is over', async () => {
    expect(sentence(await call('post', '/payroll/months/2026-09/export', 422))).toContain(
      'Es fehlt die Mandantennummer.',
    )
    await call('put', '/payroll/settings', 204, settings, owner)

    expect(sentence(await call('post', '/payroll/months/2026-12/export', 422))).toContain(
      'läuft noch',
    )
    // Not begun yet, nothing is worked out for it; the one that runs is shown.
    expect(sentence(await call('get', '/payroll/months/2027-01', 422))).toContain(
      'noch nicht begonnen',
    )
    expect((await month('2026-12')).blocked).toContain('läuft noch')
    // Long over, and perhaps deleted already.
    expect(sentence(await call('post', '/payroll/months/2024-12/export', 422))).toContain(
      'zu lange her',
    )
    await call('put', `/payroll/months/2024-12/people/${jonas}/payout`, 422, {
      minutes: 0,
      seen: 0,
      exportedAt: null,
    })
    await call('post', '/payroll/months/2026-13/export', 422)
    await call('post', '/payroll/months/2026-09/export', 204, {
      version: (await month('2026-09')).version,
    })
    expect(sentence(await call('post', '/payroll/months/2026-09/export', 422))).toBe(
      'Dieser Monat ist schon übergeben.',
    )
    expect(sentence(await call('post', '/payroll/months/2026-08/export', 422))).toContain(
      'späterer Monat',
    )
    expect((await month('2026-09')).exported).toMatchObject({
      last: true,
      files: ['LODAS_17_2026-09.txt'],
    })
  })

  it('is read as a file, in the code page DATEV reads', async () => {
    const shown = encodeURIComponent(String((await month('2026-09')).exported?.at))
    const answer = await request(app.getHttpServer())
      .get(`/payroll/months/2026-09/files/LODAS_17_2026-09.txt?at=${shown}`)
      .set('x-test-identity', office)

    expect(answer.status).toBe(200)
    expect(answer.headers['content-type']).toContain('windows-1252')
    expect(answer.headers['content-disposition']).toContain('LODAS_17_2026-09.txt')
    expect(answer.text).toContain('1;01.09.2026;1001;440;1;32,00;\r\n')
    expect(answer.text).toContain('1;01.09.2026;1001;441;1;3,00;\r\n')
    await call('get', `/payroll/months/2026-09/files/other.txt?at=${shown}`, 404)
    // A link of a handover that is gone finds no file, also where the name is the same.
    await call(
      'get',
      '/payroll/months/2026-09/files/LODAS_17_2026-09.txt?at=2026-01-01T00%3A00%3A00.000Z',
      404,
    )
    // Nor does one that names no handover.
    await call('get', '/payroll/months/2026-09/files/LODAS_17_2026-09.txt', 404)
    await call('get', '/payroll/months/2026-10/files/LODAS_17_2026-10.txt', 404)
  })

  it('that went out is the same file once the program and the numbers are others', async () => {
    const shown = encodeURIComponent(String((await month('2026-09')).exported?.at))
    const file = () =>
      request(app.getHttpServer())
        .get(`/payroll/months/2026-09/files/LODAS_17_2026-09.txt?at=${shown}`)
        .set('x-test-identity', office)
        .expect(200)
    const { text } = await file()

    await call(
      'put',
      '/payroll/settings',
      204,
      { program: 'csv', adviserNumber: null, clientNumber: null, wageTypes: {} },
      owner,
    )
    await call('put', `/payroll/people/${jonas}`, 204, { personnelNumber: 2_002 })
    expect(await month('2026-09')).toMatchObject({
      program: 'lodas',
      gaps: [],
      exported: { files: ['LODAS_17_2026-09.txt'] },
      person: { personnelNumber: 1_001 },
    })
    expect((await file()).text).toBe(text)
    // What goes out next goes by what holds now.
    expect((await month('2026-10')).person).toMatchObject({ personnelNumber: 2_002 })

    await call('put', '/payroll/settings', 204, settings, owner)
    await call('put', `/payroll/people/${jonas}`, 204, { personnelNumber: 1_001 })
  })

  it('that went out stays as it was, and what changes is told with the next one', async () => {
    await absent('sickness', '2026-09-14')
    expect(short((await month('2026-09')).person?.lines)).toEqual([
      ['work', null, 1_920, 0],
      ['overtime', null, 180, 0],
    ])

    const corrected = [
      {
        month: '2026-09',
        lines: [
          ['work', null, -480, 0],
          ['sickness', '2026-09-14', 480, 2],
        ],
      },
    ]
    const told = async (of: string) =>
      (await month(of)).person?.corrections.map((each) => ({
        month: each.month,
        lines: short(each.lines),
      }))

    expect(await told('2026-10')).toEqual(corrected)
    await call('post', '/payroll/months/2026-10/export', 204, {
      version: (await month('2026-10')).version,
    })
    expect(await told('2026-10')).toEqual(corrected)
    // Told once, it is not told again.
    expect(await told('2026-11')).toEqual([])

    const file = await request(app.getHttpServer())
      .get(
        `/payroll/months/2026-10/files/LODAS_17_2026-10.txt?at=${encodeURIComponent(String((await month('2026-10')).exported?.at))}`,
      )
      .set('x-test-identity', office)

    expect(file.text).toContain('2;01.10.2026;01.09.2026;1001;440;1;-8,00;\r\n')
    expect(file.text).toContain('2;01.10.2026;01.09.2026;1001;;72;1,0;\r\n')
  })

  it('that went out is not told anew when somebody gets a salary from now on', async () => {
    await call('put', `/payroll/people/${jonas}`, 204, { salaried: true })

    const november = await month('2026-11')

    expect(november.person?.corrections).toEqual([])
    expect(november.person?.lines.map((each) => each.kind)).not.toContain('work')
    await call('put', `/payroll/people/${jonas}`, 204, { salaried: false })
  })

  it('is taken back only as the last one, and its changes are open again', async () => {
    expect(
      sentence(
        await call('delete', '/payroll/months/2026-09/export', 422, {
          at: (await month('2026-09')).exported?.at,
        }),
      ),
    ).toBe('Zurücknehmen lässt sich nur der zuletzt übergebene Monat.')
    await call('delete', '/payroll/months/2026-10/export', 204, {
      at: (await month('2026-10')).exported?.at,
    })

    const october = await month('2026-10')

    expect(october.exported).toBeNull()
    expect(october.person?.corrections).toHaveLength(1)
    expect(
      (await admin.query<{ n: string }>('select count(*) as n from payroll_lines')).rows[0]?.n,
    ).toBe('4')
  })
})

describe('who may', () => {
  it('read and send the payroll: whoever keeps absences, not whoever only reads time', async () => {
    const reader = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: [],
      rights: ['time.read', 'settings.read'],
    })

    // Keeping absences alone does not read the hours of others.
    const keeper = JSON.stringify({
      userId: 'test',
      tenantId: north.id,
      roles: [],
      rights: ['absence.write'],
    })

    await call('get', '/payroll/months/2026-09', 403, {}, keeper)
    await call('get', '/payroll/months/2026-09/files/LODAS_17_2026-09.txt', 403, {}, keeper)
    // Nor does it pay out, send or take back what comes of them.
    await call(
      'put',
      `/payroll/months/2026-09/people/${jonas}/payout`,
      403,
      { minutes: 0, seen: 0 },
      keeper,
    )
    await call('post', '/payroll/months/2026-10/export', 403, {}, keeper)
    await call('delete', '/payroll/months/2026-09/export', 403, {}, keeper)

    for (const who of [technician, reader]) {
      await call('get', '/payroll/settings', 403, {}, who)
      await call('get', '/payroll/months/2026-09', 403, {}, who)
      await call('get', '/payroll/months/2026-09/files/LODAS_17_2026-09.txt', 403, {}, who)
      await call('put', `/payroll/people/${jonas}`, 403, {}, who)
      await call('put', `/payroll/months/2026-09/people/${jonas}/payout`, 403, { minutes: 0 }, who)
      await call('post', '/payroll/months/2026-10/export', 403, {}, who)
      await call('delete', '/payroll/months/2026-09/export', 403, {}, who)
    }
  })

  it('sees nothing of another business, and changes nothing there', async () => {
    expect(await call('get', '/payroll/settings', 200, {}, elsewhere)).toMatchObject({
      settings: null,
      people: [{ name: 'Frida Fremd' }],
    })
    expect(await call('get', '/payroll/months/2026-09', 200, {}, elsewhere)).toMatchObject({
      exported: null,
      people: [],
    })

    // With what its page shows, which is refused only because it is not theirs.
    const own = (await month('2026-09')).exported

    expect(own).toMatchObject({ last: true })
    await call('delete', '/payroll/months/2026-09/export', 422, { at: own?.at }, elsewhere)
    expect((await month('2026-09')).exported?.at).toBe(own?.at)
    await call('put', `/payroll/people/${jonas}`, 422, { personnelNumber: 5 }, elsewhere)
  })
})
