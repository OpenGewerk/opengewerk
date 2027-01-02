import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, newId } from '@opengewerk/platform-server'
import type { Server } from 'node:http'
import type { Pool, PoolClient } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The chart of accounts and the own accounts of a business (#320), through
 * HTTP. Worth testing: who may choose and keep accounts, what is refused, that
 * the chart does not change under the own accounts, and that a business sees
 * nothing of the next.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication

const owner = as(north.id, 'owner')
const office = as(north.id, 'office')
const southOwner = as(south.id, 'owner')

function http() {
  return request(app.getHttpServer())
}

interface View {
  readonly chart: string | null
  readonly accounts: readonly {
    number: string
    name: string
    euer: string | null
    vat: string | null
  }[]
  readonly own: readonly {
    id: string
    number: string
    name: string
    euer: string | null
    bwa: string | null
  }[]
}

async function view(who = owner): Promise<View> {
  return (await http().get('/settings/chart').set('x-test-identity', who).expect(200)).body as View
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
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a business that has not started its books', () => {
  it('has no chart and no accounts, and the office may see that', async () => {
    expect(await view(office)).toEqual({ chart: null, accounts: [], own: [] })
  })

  it('keeps no own account before it has chosen a chart', async () => {
    const answer = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', southOwner)
      .send({ chart: 'skr04', number: '6846', name: 'Arbeitskleidung' })
      .expect(409)

    expect(answer.body.message).toMatch(/Zuerst wird der Kontenrahmen gewählt/)
  })
})

describe('choosing the chart', () => {
  it('belongs to whoever answers for the business, not to the office', async () => {
    await http()
      .put('/settings/chart')
      .set('x-test-identity', office)
      .send({ chart: 'skr03' })
      .expect(403)
  })

  it('takes SKR03 or SKR04 and nothing else', async () => {
    await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr05' })
      .expect(400)
  })

  it('shows the accounts OpenGewerk books today, with their place in the reports', async () => {
    const answer = await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03' })
      .expect(200)
    const body = answer.body as View

    expect(body.chart).toBe('skr03')
    expect(body.accounts.find((account) => account.number === '8400')).toMatchObject({
      name: 'Erlöse 19 % USt',
      euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
      vat: 'Umsätze zum allgemeinen Steuersatz',
    })
    // The small business revenue moved to 8192 in 2025; 8195 is reserved now.
    expect(body.accounts.map((account) => account.number)).toContain('8192')
    expect(body.accounts.map((account) => account.number)).not.toContain('8195')
  })
})

describe('an own account', () => {
  it('is kept under a free number and placed by its range', async () => {
    const answer = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03', number: '4986', name: '  Arbeitskleidung ' })
      .expect(201)

    expect((answer.body as View).own).toEqual([
      expect.objectContaining({
        number: '4986',
        name: 'Arbeitskleidung',
        euer: 'Übrige Betriebsausgaben',
        bwa: 'Sonstige Kosten',
      }),
    ])
  })

  it('is refused when it was made for another chart than the one chosen now', async () => {
    // A tab that still shows SKR04 while the business books in SKR03.
    const answer = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr04', number: '4988', name: 'Werkzeug' })
      .expect(409)

    expect(answer.body.message).toMatch(/Gewählt ist inzwischen der SKR03/)
    expect((await view()).own.map((own) => own.number)).toEqual(['4986'])
  })

  it('is refused under a number OpenGewerk books, a number it has already, or no number at all', async () => {
    const booked = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03', number: '8400', name: 'Erlöse' })
      .expect(400)

    expect(booked.body.message).toMatch(/schon ein Konto/)

    const twice = await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03', number: '4986', name: 'Schutzkleidung' })
      .expect(409)

    expect(twice.body.message).toBe('Das Konto 4986 gibt es schon.')

    await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', owner)
      .send({ chart: 'skr03', number: '49860', name: 'Schutzkleidung' })
      .expect(400)
  })

  it('belongs to whoever answers for the business, not to the office', async () => {
    const [own] = (await view()).own

    await http()
      .post('/settings/chart/accounts')
      .set('x-test-identity', office)
      .send({ chart: 'skr03', number: '4987', name: 'Schutzkleidung' })
      .expect(403)
    await http()
      .patch(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', office)
      .send({ name: 'Schutzkleidung' })
      .expect(403)
    await http()
      .delete(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', office)
      .expect(403)

    expect((await view()).own).toEqual([
      expect.objectContaining({ number: '4986', name: 'Arbeitskleidung' }),
    ])
  })

  it('keeps the chart from changing as long as it is there', async () => {
    const answer = await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr04' })
      .expect(409)

    expect(answer.body.message).toMatch(/eigene Konten im SKR03/)
    expect((await view()).chart).toBe('skr03')
  })

  it('keeps the chart from changing in the database as well, past the route', async () => {
    await expect(
      admin.query(`update chart_choices set chart = 'skr04' where tenant_id = $1`, [north.id]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'own_accounts_in_chart_of_tenant' })
  })

  it('is not seen, renamed or removed by the business next door', async () => {
    const [own] = (await view()).own

    await http()
      .put('/settings/chart')
      .set('x-test-identity', southOwner)
      .send({ chart: 'skr03' })
      .expect(200)

    expect((await view(southOwner)).own).toEqual([])

    const renamed = await http()
      .patch(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', southOwner)
      .send({ name: 'Fremd' })
      .expect(404)

    expect(renamed.body.message).toBe('Dieses eigene Konto gibt es nicht mehr.')
    await http()
      .delete(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', southOwner)
      .expect(404)

    expect((await view()).own).toEqual([expect.objectContaining({ name: 'Arbeitskleidung' })])
  })

  it('takes a new name, and once it is removed the chart may change', async () => {
    const [own] = (await view()).own

    const renamed = await http()
      .patch(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', owner)
      .send({ name: 'Arbeitskleidung und Schutzausrüstung' })
      .expect(200)

    expect((renamed.body as View).own[0]?.name).toBe('Arbeitskleidung und Schutzausrüstung')

    await http()
      .delete(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', owner)
      .expect(200)

    // Removed once, it is gone, in words for the screen rather than those of the framework.
    const again = await http()
      .delete(`/settings/chart/accounts/${own!.id}`)
      .set('x-test-identity', owner)
      .expect(404)

    expect(again.body.message).toBe('Dieses eigene Konto gibt es nicht mehr.')

    await http()
      .put('/settings/chart')
      .set('x-test-identity', owner)
      .send({ chart: 'skr04' })
      .expect(200)

    expect((await view()).chart).toBe('skr04')
  })
})

/** Until another connection waits for a lock the connection of this test holds. */
async function untilWaiting(holder: PoolClient): Promise<void> {
  const { rows: held } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid')

  for (let attempt = 0; attempt < 250; attempt += 1) {
    const { rows } = await admin.query<{ waiting: string }>(
      'select count(*) as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
      [held[0]?.pid],
    )

    if (Number(rows[0]?.waiting) > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error('The route never waited for the lock this test holds.')
}

describe('a change of the chart and a new own account at the same time', () => {
  // Each reads the state before the other is written; the key between the two
  // tables refuses the later one, and the route says why instead of a 400.
  it('answers the new own account with a conflict when the chart changes under it', async () => {
    // North books in SKR04 without own accounts, whatever the tests before left.
    await admin.query(`delete from own_accounts where tenant_id = $1`, [north.id])
    await admin.query(
      `insert into chart_choices (tenant_id, chart) values ($1, 'skr04')
         on conflict (tenant_id) do update set chart = excluded.chart`,
      [north.id],
    )

    const holder = await admin.connect()
    let started: Promise<unknown> = Promise.resolve()

    try {
      await holder.query('begin')
      await holder.query(`update chart_choices set chart = 'skr03' where tenant_id = $1`, [
        north.id,
      ])

      const answered = http()
        .post('/settings/chart/accounts')
        .set('x-test-identity', owner)
        .send({ chart: 'skr04', number: '4986', name: 'Arbeitskleidung' })
        .then((answer) => answer)
      started = answered

      await untilWaiting(holder)
      await holder.query('commit')

      const answer = await answered

      expect(answer.status).toBe(409)
      expect(answer.body.message).toMatch(/Kontenrahmen hat sich gerade geändert/)
    } finally {
      // A test that broke off before its commit takes back what it holds, so
      // no lock outlives it, and waits for the request it started, so none of
      // its writes lands in the next test.
      try {
        await holder.query('rollback')
      } finally {
        holder.release()
        await started.catch(() => undefined)
      }
    }

    expect(await view()).toMatchObject({ chart: 'skr03', own: [] })
  })

  it('answers the change of the chart with a conflict when an own account comes at the same time', async () => {
    // North books in SKR03 without own accounts, whatever the tests before left.
    await admin.query(`delete from own_accounts where tenant_id = $1`, [north.id])
    await admin.query(
      `insert into chart_choices (tenant_id, chart) values ($1, 'skr03')
         on conflict (tenant_id) do update set chart = excluded.chart`,
      [north.id],
    )

    const holder = await admin.connect()
    let started: Promise<unknown> = Promise.resolve()

    try {
      await holder.query('begin')
      await holder.query(
        `insert into own_accounts (id, tenant_id, chart, number, name) values ($1, $2, 'skr03', '4987', 'Werkzeug')`,
        [newId<'own-account'>(), north.id],
      )

      const answered = http()
        .put('/settings/chart')
        .set('x-test-identity', owner)
        .send({ chart: 'skr04' })
        .then((answer) => answer)
      started = answered

      await untilWaiting(holder)
      await holder.query('commit')

      const answer = await answered

      expect(answer.status).toBe(409)
      expect(answer.body.message).toMatch(/Gerade ist ein eigenes Konto entstanden/)
    } finally {
      // A test that broke off before its commit takes back what it holds, so
      // no lock outlives it, and waits for the request it started, so none of
      // its writes lands in the next test.
      try {
        await holder.query('rollback')
      } finally {
        holder.release()
        await started.catch(() => undefined)
      }
    }

    expect(await view()).toMatchObject({ chart: 'skr03', own: [{ number: '4987' }] })
    await admin.query(`delete from own_accounts where tenant_id = $1`, [north.id])
  })

  it('answers a new name for an account another tab removes at the same time as gone', async () => {
    const id = newId<'own-account'>()

    // North books in SKR03, whatever the tests before left.
    await admin.query(
      `insert into chart_choices (tenant_id, chart) values ($1, 'skr03')
         on conflict (tenant_id) do update set chart = excluded.chart`,
      [north.id],
    )
    await admin.query(
      `insert into own_accounts (id, tenant_id, chart, number, name) values ($1, $2, 'skr03', '4988', 'Werkzeug')`,
      [id, north.id],
    )

    const holder = await admin.connect()
    let started: Promise<unknown> = Promise.resolve()

    try {
      await holder.query('begin')
      await holder.query(`delete from own_accounts where id = $1`, [id])

      const answered = http()
        .patch(`/settings/chart/accounts/${id}`)
        .set('x-test-identity', owner)
        .send({ name: 'Werkzeuge' })
        .then((answer) => answer)
      started = answered

      await untilWaiting(holder)
      await holder.query('commit')

      const answer = await answered

      expect(answer.status).toBe(404)
      expect(answer.body.message).toBe('Dieses eigene Konto gibt es nicht mehr.')
    } finally {
      try {
        await holder.query('rollback')
      } finally {
        holder.release()
        await started.catch(() => undefined)
      }
    }
  })
})

describe('two first choices of the same chart at the same time', () => {
  it('are both taken, whichever key of the table the later one meets', async () => {
    // Neither sees a chart, and the later one meets the first at one of the
    // two keys of the table, at random; a hundred and more businesses with six
    // choices each meet at both often enough. In rounds, so that the requests
    // of one round still find a connection, and on one server that listens
    // for all of them instead of one each.
    const server = app.getHttpServer() as Server

    if (!server.listening) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    }

    const refused: unknown[] = []

    for (let round = 0; round < 5; round += 1) {
      const businesses = Array.from({ length: 30 }, () => newId<'tenant'>())

      await admin.query(
        `insert into tenants (id, name) select id, 'Gleichzeitig' from unnest($1::uuid[]) as id`,
        [businesses],
      )

      const answers = await Promise.all(
        businesses.flatMap((business) =>
          [1, 2, 3, 4, 5, 6].map(() =>
            http()
              .put('/settings/chart')
              .set('x-test-identity', as(business, 'owner'))
              .send({ chart: 'skr03' }),
          ),
        ),
      )

      refused.push(
        ...answers.filter((answer) => answer.status !== 200).map((answer) => answer.body),
      )
    }

    expect(refused).toEqual([])
  })
})
