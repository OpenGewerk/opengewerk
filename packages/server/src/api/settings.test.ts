import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { type IsoDate, shippedRules, vatOn } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * What a business sets for itself, and the line between that and what the law
 * sets for everybody.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }

let admin: Pool
let database: Database
let app: INestApplication

const owner = () => as(north.id, 'owner')
const office = () => as(north.id, 'office')

function http() {
  return request(app.getHttpServer())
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
  await app.listen(0, '127.0.0.1')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a setting a business makes', () => {
  it('is superseded from a date, not overwritten', async () => {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({ key: 'small_business.claimed', from: '2024-01-01', value: 1 })
      .expect(201)

    await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({
        key: 'small_business.claimed',
        from: '2026-01-01',
        value: 0,
        note: 'Grenze gerissen',
      })
      .expect(201)

    // What applied in 2025 still applies to 2025. An invoice from then was
    // written by a business that claimed the rule, and no later decision
    // changes that.
    const then = await http()
      .get('/settings/parameters/on?key=small_business.claimed&date=2025-06-01')
      .set('x-test-identity', office())
      .expect(200)
    expect(then.body.parameter.value).toBe(1)

    const now = await http()
      .get('/settings/parameters/on?key=small_business.claimed&date=2026-06-01')
      .set('x-test-identity', office())
      .expect(200)
    expect(now.body.parameter.value).toBe(0)

    // And the old period is still there, closed rather than gone.
    const history = await http()
      .get('/settings/parameters')
      .set('x-test-identity', office())
      .expect(200)
    const periods = (
      history.body as { key: string; validFrom: string; validUntil: string }[]
    ).filter((entry) => entry.key === 'small_business.claimed')
    expect(periods).toHaveLength(2)
    expect(periods.some((entry) => entry.validUntil === '2025-12-31')).toBe(true)
  })

  it('only ever moves forward', async () => {
    // A period slipped in behind an existing one would leave two of them over
    // the same day, and the answer to "what applied then" would depend on
    // which row came back first.
    const refused = await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({ key: 'small_business.claimed', from: '2025-01-01', value: 1 })
      .expect(400)

    expect(refused.body.message).toMatch(/nur später/)
  })

  it('refuses the same day twice, with a sentence rather than a constraint', () => {
    // The boundary, and it matters more than it looks: the unique index would
    // catch it too, but as a database error nobody can act on. Two periods
    // starting on the same day is a question without an answer, and saying so
    // is part of the answer.
    return http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({ key: 'small_business.claimed', from: '2026-01-01', value: 1 })
      .expect(400)
      .expect((answer) => {
        // Named as the screen names it, with the day as it is written here,
        // and never by its key (#221).
        expect(answer.body.message).toContain(
          'Für die Kleinunternehmerregelung gilt bereits ein Wert ab 01.01.2026.',
        )
        expect(answer.body.message).not.toContain('small_business')
      })
  })

  it('cannot be a legal parameter, because the key will not take one', async () => {
    // The seam between the two. There is no row a business could write that
    // moves a threshold: the keys are an enum of settings, and no rule key is
    // among them.
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({ key: 'vat.standard', from: '2026-01-01', value: 500 })
      .expect(400)

    // And the rate is unchanged by the attempt.
    expect(
      vatOn(shippedRules, { netCents: 10_000, rate: 'standard' }, '2026-01-01' as IsoDate)
        .basisPoints,
    ).toBe(1900)
  })

  it('is read by the office and set by the owner', async () => {
    await http().get('/settings/parameters').set('x-test-identity', office()).expect(200)

    await http()
      .post('/settings/parameters')
      .set('x-test-identity', office())
      .send({ key: 'invoice.payment_term_days', from: '2026-01-01', value: 14 })
      .expect(403)
  })

  it('sets what is paid on top of the wage in one go, each from its day, all of it or nothing', async () => {
    const together = (settings: unknown) =>
      http()
        .post('/settings/parameters/together')
        .set('x-test-identity', owner())
        .send({ settings })
    const kept = async () => {
      const { body } = await http().get('/settings/parameters').set('x-test-identity', owner())

      return (body as { key: string; validFrom: string; validUntil: unknown; value: number }[])
        .filter(({ key }) => key.startsWith('wage.'))
        .map(({ key, validFrom, validUntil, value }) => ({ key, validFrom, validUntil, value }))
    }
    const night = { key: 'wage.night_basis_points', from: '2033-02-01', value: 2_500 }
    const sunday = { key: 'wage.sunday_basis_points', from: '2033-03-01', value: 5_000 }
    const both = [
      { key: night.key, validFrom: night.from, validUntil: null, value: 2_500 },
      { key: sunday.key, validFrom: sunday.from, validUntil: null, value: 5_000 },
    ]

    await together([night, sunday]).expect(201)
    expect(await kept()).toEqual(both)

    // The second is refused from the same day, and the first is not kept either.
    const refused = await together([{ ...night, from: '2033-04-01', value: 3_000 }, sunday])

    expect(refused.status).toBe(400)
    expect(refused.body.message).toContain(
      'Für den Sonntagszuschlag gilt bereits ein Wert ab 01.03.2033.',
    )
    expect(await kept()).toEqual(both)

    // Two at once on the same one, alone and together with another, begin only one after the
    // other: before either has written what the other would wait for.
    const from = '2034-01-01'
    const before = await admin.connect()

    try {
      await before.query('begin')
      await before.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `wage-settings:${north.id}`,
      ])

      const answers = Promise.all([
        together([
          { ...night, from },
          { ...sunday, from },
        ]),
        http()
          .post('/settings/parameters')
          .set('x-test-identity', owner())
          .send({ ...sunday, from }),
      ])

      await vi.waitFor(async () => {
        const { rows } = await admin.query<{ waiting: number }>(
          `select count(*)::int as waiting from pg_stat_activity
            where wait_event_type = 'Lock' and datname = current_database()
              and query like 'select pg_advisory_xact_lock(%'`,
        )

        expect(rows).toEqual([{ waiting: 2 }])
      }, 5_000)
      await before.query('commit')

      // One is kept, the other told so.
      expect((await answers).map(({ status }) => status).toSorted()).toEqual([201, 400])
    } finally {
      await before.query('rollback')
      before.release()
    }
  })

  it('sets a surcharge of an emergency call in one go, never the one way without the other gone (#1365)', async () => {
    const together = (settings: unknown) =>
      http()
        .post('/settings/parameters/together')
        .set('x-test-identity', owner())
        .send({ settings })
    const kept = async () => {
      const { body } = await http().get('/settings/parameters').set('x-test-identity', owner())

      return (
        body as { key: string; validFrom: string; validUntil: string | null; value: number }[]
      )
        .filter(({ key }) => key.startsWith('emergency.weekend_'))
        .map(({ key, validFrom, validUntil, value }) => [key, validFrom, validUntil, value])
        .toSorted()
    }
    const flat = { key: 'emergency.weekend_flat_cents', from: '2036-01-01', value: 4_500 }
    const percent = { key: 'emergency.weekend_basis_points', from: '2036-02-01', value: 0 }

    await together([flat, percent]).expect(201)

    const both = await kept()

    expect(both).toEqual([
      [percent.key, percent.from, null, 0],
      [flat.key, flat.from, null, 4_500],
    ])
    // The percentage would do, the flat amount is refused: neither is kept.
    await together([
      { ...percent, from: '2036-03-01', value: 5_000 },
      { ...flat, value: 0 },
    ]).expect(400)
    expect(await kept()).toEqual(both)
  })

  it('sets together only what belongs together, and by the owner alone', async () => {
    const extension = { key: 'vat_return.extension', from: '2031-01-01', value: 1 }
    const together = (who: string, settings: unknown) =>
      http().post('/settings/parameters/together').set('x-test-identity', who).send({ settings })

    await together(office(), [extension]).expect(403)

    for (const settings of [
      undefined,
      extension,
      [],
      [extension, { key: 'invoice.payment_term_days', from: '2031-01-01', value: 14 }],
      [extension, { ...extension, key: 'vat.standard' }],
      [{ key: 'invoice.payment_term_days', from: '2031-01-01', value: 14 }],
      [{ key: 'wage.eves', from: '2031-01-01', value: 1 }, extension],
      [{ key: 'emergency.night_flat_cents', from: '2031-01-01', value: 1 }, extension],
      [extension, { key: 'wage.eves', from: '2031-01-01', value: 1 }],
      [null],
    ]) {
      await together(owner(), settings).expect(400)
    }

    // Each of them would do by itself.
    const many = ['2031', '2032', '2033', '2034'].map((year) => ({
      ...extension,
      from: `${year}-01-01`,
    }))
    const refused = await together(owner(), many).expect(400)

    expect(refused.body).toMatchObject({
      message: 'Zusammen lassen sich höchstens 3 Einstellungen speichern.',
    })

    // No text at all, and none that could be written into a sentence.
    for (const key of [undefined, 7, { toString: 1 }]) {
      const unnamed = await together(owner(), [{ ...extension, key }]).expect(400)

      expect(unnamed.body.message).toBe('Es fehlt, welche Einstellung gemeint ist.')
    }

    const kept = await http()
      .get('/settings/parameters')
      .set('x-test-identity', owner())
      .expect(200)

    expect(JSON.stringify(kept.body)).not.toContain('2031-01-01')
  })

  it('refuses a day the calendar does not have, alone and together', async () => {
    for (const from of ['2032-02-30', '2032-13-01']) {
      const setting = { key: 'vat_return.extension', from, value: 1 }

      for (const [path, body] of [
        ['/settings/parameters', setting],
        ['/settings/parameters/together', { settings: [setting] }],
      ] as const) {
        const refused = await http()
          .post(path)
          .set('x-test-identity', owner())
          .send(body)
          .expect(400)

        expect(refused.body.message).toBe('Der Beginn muss ein Datum der Form 2026-01-01 sein.')
      }
    }
  })

  /**
   * With what the page has shown (#1370): once somebody else has set it, the
   * change is not a wrong one but a late one, and the page has to tell the two
   * apart to read the settings anew.
   */
  it('is not set over a period the page has not shown, alone and together', async () => {
    const set = (body: object, path = '/settings/parameters') =>
      http().post(path).set('x-test-identity', owner()).send(body)
    const history = async (key: string) =>
      (
        await http().get('/settings/parameters').set('x-test-identity', owner()).expect(200)
      ).body.filter((each: { key: string }) => each.key === key)
    const term = { key: 'invoice.payment_term_days', value: 14 }
    const first = await set({ ...term, from: '2033-01-01', over: null }).expect(201)
    const refused = await set({ ...term, from: '2034-01-01', over: null }).expect(409)

    expect(refused.body.message).toBe(
      'Für das Zahlungsziel ist inzwischen ein Wert ab 01.01.2033 gespeichert. ' +
        'Bitte ansehen, was jetzt gilt, und dann noch einmal speichern.',
    )
    // Neither an id nor none is none that was shown.
    for (const over of [7, true, {}, [first.body.id]]) {
      await set({ ...term, from: '2034-01-01', over }).expect(400)
    }
    expect(await history(term.key)).toHaveLength(1)
    // As it was seen, and from a page that says nothing about it.
    await set({ ...term, from: '2034-01-01', over: first.body.id }).expect(201)

    const kept = await history(term.key)

    // Shown once, and no longer the newest, though its value is the same.
    await set({ ...term, from: '2035-01-01', over: first.body.id }).expect(409)
    expect(await history(term.key)).toEqual(kept)
    await set({ ...term, from: '2035-01-01' }).expect(201)

    const [extension, prepayment] = [
      { key: 'vat_return.extension', from: '2033-01-01', value: 1 },
      { key: 'vat_return.special_prepayment_cents', from: '2033-01-01', value: 90_000 },
    ]
    const together = '/settings/parameters/together'

    // The first of them would do, and does not stay without the second.
    await set(
      {
        settings: [
          { ...extension, over: null },
          { ...prepayment, over: first.body.id },
        ],
      },
      together,
    ).expect(409)
    expect([await history(extension.key), await history(prepayment.key)]).toEqual([[], []])
    await set(
      {
        settings: [
          { ...extension, over: null },
          { ...prepayment, over: null },
        ],
      },
      together,
    ).expect(201)
  })

  /**
   * The markup asks for the selling prices first, which is logged: with the log
   * in hand and the settings still to wait for, it would meet any other setting
   * that has them and waits for the log.
   */
  it('is set next to the markup on material at the same moment', async () => {
    const set = (key: string, value: number) =>
      http()
        .post('/settings/parameters')
        .set('x-test-identity', owner())
        .send({ key, from: '2041-01-01', value })
        .then(({ status }) => status)
    const settings = await admin.connect()
    const waiting = (count: number) =>
      vi.waitFor(async () => {
        const { rowCount } = await admin.query(
          `select 1 from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database where datname = current_database())`,
        )

        expect(rowCount).toBe(count)
      })
    const answers: Promise<number>[] = []

    // Held until both have come as far as they get, the other setting first in
    // line for the settings.
    try {
      await settings.query('begin')
      await settings.query(
        "select pg_advisory_xact_lock(hashtextextended('tenant-parameters:' || $1, 0))",
        [north.id],
      )
      answers.push(set('invoice.payment_term_days', 14))
      await waiting(1)
      answers.push(set('material.markup_basis_points', 2_500))
      await waiting(2)
    } finally {
      await settings.query('rollback')
      settings.release()
      await Promise.allSettled(answers)
    }

    expect(await Promise.all(answers)).toEqual([201, 201])
  })

  it('refuses a value that is not a whole number', async () => {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', owner())
      .send({ key: 'invoice.payment_term_days', from: '2027-01-01', value: 14.5 })
      .expect(400)
  })

  /**
   * A yes or no is a 1 or a 0. The screens send nothing else, and the code
   * that reads a setting asks whether it is 1: any other number would stand
   * in the history as a yes that never applied. Asked where the setting is
   * stored, so the route needs no rule of its own for it.
   */
  it('refuses a yes or no that is neither, and writes nothing', async () => {
    const before = await http().get('/settings/parameters').set('x-test-identity', owner())

    for (const value of [2, -1]) {
      const refused = await http()
        .post('/settings/parameters')
        .set('x-test-identity', owner())
        .send({ key: 'cash_accounting.permitted', from: '2031-01-01', value })
        .expect(400)

      expect(refused.body.message).toBe('Diese Einstellung ist an oder aus: der Wert ist 1 oder 0.')
    }

    const after = await http().get('/settings/parameters').set('x-test-identity', owner())

    expect(after.body).toEqual(before.body)
  })
})
