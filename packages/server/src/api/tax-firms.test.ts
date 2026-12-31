import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { type AddressInfo, connect as dial } from 'node:net'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { renewalDays, roleKeys, type TenantId } from '@opengewerk/domain'
import { Database, hashToken, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { migrationsFolder } from '../database/migrations.js'
import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { staleTokensLogged } from '../tax-firm/connections.js'
import { ApiModule } from './api.module.js'
import type { RequestIdentity } from './identity.js'
import { TaxFirmApiController } from './tax-firm-api.controller.js'
import { TaxFirmsController } from './tax-firms.controller.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The connection of a tax firm (#351), through HTTP: an invitation, the
 * tokens a hub trades it for, what they open, and the end.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const owner = as(north, 'owner')
const origin = 'https://nord.example.de'

interface Pair {
  readonly access_token: string
  readonly refresh_token: string
  readonly scope: string
}

interface Firm {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly scopes: readonly string[]
  readonly endedBecause: string | null
  readonly lastAccessAt: string | null
}

let admin: Pool
let database: Database
let app: INestApplication

const http = () => request(app.getHttpServer())
const invite = (body: object = {}, who = owner) =>
  http()
    .post('/tax-firms')
    .set('x-test-identity', who)
    .send({ name: 'Kanzlei Sommer', scopes: ['read:ledger', 'read:periods'], ...body })
const invited = async (body: object = {}, who = owner) =>
  (await invite(body, who).expect(201)).body as {
    id: string
    code: string
    address: string
    until: string
  }
const firms = async (who = owner) =>
  (await http().get('/tax-firms').set('x-test-identity', who).expect(200)).body as Firm[]
const ask = (form: Record<string, string>) =>
  http().post('/api/kanzlei/v1/token').type('form').send(form)
const redeem = (code: string) => ask({ grant_type: 'authorization_code', code })
const renew = (pair: Pair) =>
  ask({ grant_type: 'refresh_token', refresh_token: pair.refresh_token })
const refusedGrant = { error: 'invalid_grant', error_description: expect.any(String) }
const log = (token: string, headers: Record<string, string> = {}, query = '') =>
  http()
    .get(`/api/kanzlei/v1/access-log${query}`)
    .set({ authorization: `Bearer ${token}`, ...headers })
const works = async (pair: Pair) => (await log(pair.access_token)).status

/** A firm that is connected, with its first pair. */
async function connected(body: object = {}, who = owner): Promise<{ id: string; pair: Pair }> {
  const { id, code } = await invited(body, who)

  return { id, pair: (await redeem(code).expect(200)).body as Pair }
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
  ])

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities, { trustedOrigins: [origin] })],
  }).compile()

  app = built.createNestApplication({ bodyParser: false })
  app.use('/tax-firms', (await import('express')).default.json())
  await app.init()
})

beforeEach(async () => {
  await admin.query('truncate access_log, tax_firm_tokens, tax_firms')
  ;(app.get(TaxFirmApiController) as unknown as { tries: Map<string, number[]> }).tries.clear()
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('an invitation', () => {
  it('shows its code once, and is good once and for a day', async () => {
    const { code, address, until } = await invited()

    expect(code).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/)
    expect(address).toBe(origin)
    expect((new Date(until).getTime() - Date.now()) / 3_600_000).toBeCloseTo(24, 1)
    expect(JSON.stringify(await firms())).not.toContain(code)
    expect(await firms()).toMatchObject([{ name: 'Kanzlei Sommer', state: 'invited' }])

    // Typed by hand, with small letters and spaces.
    const first = await redeem(` ${code.toLowerCase().replaceAll('-', ' ')} `).expect(200)

    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.body).toEqual({
      access_token: expect.stringMatching(/^[\w-]{43}$/),
      refresh_token: expect.stringMatching(/^[\w-]{43}$/),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'read:ledger read:periods',
    })
    expect(await firms()).toMatchObject([{ state: 'connected' }])
    // A second time within its day, two know it: what came of it is locked.
    expect((await redeem(code).expect(400)).body).toEqual(refusedGrant)
    expect(await works(first.body as Pair)).toBe(401)
    expect(await firms()).toMatchObject([{ state: 'ended', endedBecause: 'copied' }])

    // Found later, a used code does nothing to anybody.
    const old = await invited()
    const pair = (await redeem(old.code).expect(200)).body as Pair

    await admin.query('update tax_firms set invited_until = now() where id = $1', [old.id])
    await redeem(old.code).expect(400)
    expect(await works(pair)).toBe(200)

    const late = await invited()

    await admin.query('update tax_firms set invited_until = now() where id = $1', [late.id])
    await redeem(late.code).expect(400)
    expect((await firms()).find((firm) => firm.id === late.id)?.state).toBe('lapsed')
  })

  it('is read as somebody reads it out, with the letters that look like a digit', async () => {
    const { id, code } = await invited()

    // Every one of them stands in it at least once.
    await admin.query('update tax_firms set invitation_hash = $2 where id = $1', [
      id,
      hashToken('0011ABCDEFGHJKMNPQRSTVWXYZ23'),
    ])
    await redeem(code).expect(400)
    await redeem('Ooil-ABCD-EFGH-JKMN-PQRS-TVWX-YZ23').expect(200)
  })

  it('is not given out where the instance does not know its address', async () => {
    const nowhere = new TaxFirmsController(database, [])

    await expect(
      nowhere.invite(JSON.parse(owner) as RequestIdentity, {
        name: 'Kanzlei Sommer',
        scopes: ['read:ledger'],
      }),
    ).rejects.toMatchObject({ status: 503 })
    expect(await firms()).toEqual([])
  })

  it('is taken back before anybody used it', async () => {
    const { id, code } = await invited()

    await http().delete(`/tax-firms/${id}`).set('x-test-identity', owner).expect(204)
    expect((await redeem(code).expect(400)).body).toEqual(refusedGrant)
  })

  it('leaves neither its code nor a token in the database or the change log', async () => {
    const { code } = await invited()
    const pair = (await redeem(code).expect(200)).body as Pair

    for (const table of ['tax_firms', 'tax_firm_tokens', 'audit_entries', 'access_log']) {
      const { rows } = await admin.query<{ said: string }>(
        `select coalesce(string_agg(t::text, ' '), '') as said from ${table} t`,
      )

      for (const secret of [
        code,
        code.replaceAll('-', ''),
        pair.access_token,
        pair.refresh_token,
      ]) {
        expect([table, rows[0]?.said.includes(secret)]).toEqual([table, false])
      }
    }
  })

  it('is the owner’s to give, in the own business, with scopes there are', async () => {
    const { id } = await invited()

    for (const role of roleKeys.filter((key) => key !== 'owner')) {
      const who = as(north, role)

      await invite({}, who).expect(403)
      await http().get('/tax-firms').set('x-test-identity', who).expect(403)
      await http()
        .put(`/tax-firms/${id}/scopes`)
        .set('x-test-identity', who)
        .send({ scopes: ['read:documents'] })
        .expect(403)
      await http().delete(`/tax-firms/${id}`).set('x-test-identity', who).expect(403)
    }

    await invite({ name: ' ' }).expect(400)
    await invite({ scopes: [] }).expect(400)
    await invite({ scopes: ['write:closing'] }).expect(400)

    expect(await firms(as(south, 'owner'))).toEqual([])
    await http().delete(`/tax-firms/${id}`).set('x-test-identity', as(south, 'owner')).expect(404)
    await http()
      .put(`/tax-firms/${id}/scopes`)
      .set('x-test-identity', as(south, 'owner'))
      .send({ scopes: ['read:documents'] })
      .expect(404)
    expect(await firms()).toMatchObject([
      { state: 'invited', scopes: ['read:ledger', 'read:periods'] },
    ])
  })
})

describe('a token', () => {
  it('is renewed, and an answer that got lost costs nothing', async () => {
    const { pair } = await connected()

    expect(await works(pair)).toBe(200)

    const lost = (await renew(pair).expect(200)).body as Pair

    expect(await works(pair)).toBe(200)

    const next = (await renew(pair).expect(200)).body as Pair

    expect(await works(lost)).toBe(401)
    expect(await works(next)).toBe(200)
    expect(await works(pair)).toBe(401)
  })

  it('that is spent and comes back locks the connection: somebody has a copy', async () => {
    const { pair } = await connected()
    const next = (await renew(pair).expect(200)).body as Pair

    expect(await works(next)).toBe(200)
    expect((await renew(pair).expect(400)).body).toEqual(refusedGrant)
    expect(await works(next)).toBe(401)
    expect((await renew(next).expect(400)).body).toEqual(refusedGrant)
    expect(await firms()).toMatchObject([{ state: 'ended', endedBecause: 'copied' }])
  })

  it('that was replaced before its first use locks the connection as well', async () => {
    const { pair } = await connected()
    const hub = (await renew(pair).expect(200)).body as Pair
    // Somebody with a copy of the first pair renews it too, and goes on with that.
    const thief = (await renew(pair).expect(200)).body as Pair

    expect(await works(thief)).toBe(200)
    expect(await works(hub)).toBe(401)
    expect((await renew(hub).expect(400)).body).toEqual(refusedGrant)
    expect(await works(thief)).toBe(401)
    await renew(thief).expect(400)
    expect(await firms()).toMatchObject([{ state: 'ended', endedBecause: 'copied' }])
  })

  it('is spent by a renewal of the pair after it as well as by its use', async () => {
    const { pair } = await connected()
    const second = (await renew(pair).expect(200)).body as Pair

    await renew(second).expect(200)
    expect(await works(pair)).toBe(401)
    expect((await renew(pair).expect(400)).body).toEqual(refusedGrant)
    expect(await firms()).toMatchObject([{ state: 'ended' }])
  })

  it('that is spent locks the connection also once it is too old to be renewed', async () => {
    const { pair } = await connected()
    const next = (await renew(pair).expect(200)).body as Pair

    expect(await works(next)).toBe(200)
    await admin.query(
      `update tax_firm_tokens set created_at = now() - interval '${String(renewalDays + 1)} days' where generation = 1`,
    )
    await renew(pair).expect(400)
    expect(await firms()).toMatchObject([{ state: 'ended', endedBecause: 'copied' }])
  })

  it('that ran out unused ends no pair before it', async () => {
    const { pair } = await connected()

    expect(await works(pair)).toBe(200)

    const lost = (await renew(pair).expect(200)).body as Pair

    await admin.query('update tax_firm_tokens set access_until = now() where generation = 2')
    expect(await works(lost)).toBe(401)
    await renew(pair).expect(200)
    expect(await firms()).toMatchObject([{ state: 'connected' }])
  })

  it('can be renewed again where the answer was lost, however old the pair is', async () => {
    const { pair } = await connected()

    await renew(pair).expect(200)
    await admin.query(
      `update tax_firm_tokens set created_at = now() - interval '${String(renewalDays + 1)} days' where generation = 1`,
    )

    const again = (await renew(pair).expect(200)).body as Pair

    expect(await works(again)).toBe(200)
  })

  it('is good for an hour, and its renewal for ninety days', async () => {
    const { pair } = await connected()
    const { rows } = await admin.query<{ minutes: string }>(
      'select extract(epoch from access_until - created_at) / 60 as minutes from tax_firm_tokens',
    )

    expect(Number(rows[0]?.minutes)).toBe(60)
    expect(renewalDays).toBe(90)
    await admin.query('update tax_firm_tokens set access_until = now()')
    expect(await works(pair)).toBe(401)

    const next = (await renew(pair).expect(200)).body as Pair

    await admin.query(
      `update tax_firm_tokens set created_at = now() - interval '${String(renewalDays)} days 1 minute'`,
    )
    expect(await firms()).toMatchObject([{ state: 'idle' }])
    await renew(next).expect(400)
  })

  it('opens nothing the moment the business cuts the connection', async () => {
    const { id, pair } = await connected()

    expect(await works(pair)).toBe(200)
    await http().delete(`/tax-firms/${id}`).set('x-test-identity', owner).expect(204)
    expect(await works(pair)).toBe(401)
    await renew(pair).expect(400)
    await http().delete(`/tax-firms/${id}`).set('x-test-identity', owner).expect(404)
    expect(await firms()).toMatchObject([{ state: 'ended', endedBecause: 'cut' }])
  })

  it('is asked for as OAuth 2.0 does it, ten refusals in ten minutes at the most', async () => {
    expect((await ask({}).expect(400)).body).toMatchObject({ error: 'invalid_request' })
    expect((await ask({ grant_type: 'password' }).expect(400)).body).toMatchObject({
      error: 'unsupported_grant_type',
    })
    expect((await ask({ grant_type: 'authorization_code' }).expect(400)).body).toMatchObject({
      error: 'invalid_request',
    })
    await http()
      .post('/api/kanzlei/v1/token')
      .type('json')
      .send('{"grant_type":"authorization_code"}')
      .expect(415)

    const { code } = await invited()

    for (let tries = 3; tries < 10; tries += 1) {
      await redeem('0000-0000').expect(400)
    }

    const held = await redeem(code).expect(429)

    expect(Number(held.headers['retry-after'])).toBeGreaterThan(590)
    expect(held.body).toMatchObject({ code: 'too_many_attempts' })
  })

  it('is not given for a request that says something twice, and the code stays good', async () => {
    const { code } = await invited()

    for (const form of [
      `grant_type=authorization_code&grant_type=authorization_code&code=${code}`,
      `grant_type=authorization_code&code=0000-0000&code=${code}`,
    ]) {
      const { body } = await http()
        .post('/api/kanzlei/v1/token')
        .type('form')
        .send(form)
        .expect(400)

      expect(body).toMatchObject({ error: 'invalid_request' })
    }

    await redeem(code).expect(200)
  })

  it('is not read further than a code or a token is long', async () => {
    const { code } = await invited()

    await http()
      .post('/api/kanzlei/v1/token')
      .type('form')
      .send(`grant_type=authorization_code&code=${code}&x=${'y'.repeat(4096)}`)
      .expect(400)
    await redeem(code).expect(200)
  })

  it('is counted for a whole network of an address of version 6', async () => {
    for (let index = 1; index <= 11; index += 1) {
      const { status } = await redeem('0000-0000').set(
        'x-forwarded-for',
        `2001:db8:1:2::${String(index)}`,
      )

      expect([index, status]).toEqual([index, index <= 10 ? 400 : 429])
    }

    await redeem('0000-0000').set('x-forwarded-for', '2001:db8:1:3::1').expect(400)
  })

  it('is asked for by others while one of them breaks off in the middle', async () => {
    const { pair } = await connected()

    await app.listen(0, '127.0.0.1')

    const socket = dial((app.getHttpServer().address() as AddressInfo).port, '127.0.0.1')

    await once(socket, 'connect')
    socket.write(
      'POST /api/kanzlei/v1/token HTTP/1.1\r\nHost: nord\r\nX-Forwarded-For: 198.51.100.66\r\n' +
        'Content-Type: application/x-www-form-urlencoded\r\nContent-Length: 100\r\n\r\ngrant',
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    socket.destroy()
    await new Promise((resolve) => setTimeout(resolve, 100))

    const again = await renew(pair).set('x-forwarded-for', '198.51.100.66')

    expect([again.status, again.body, again.headers['retry-after']]).toEqual([
      429,
      { code: 'too_many_attempts', message: expect.any(String) },
      '120',
    ])
    await renew(pair).set('x-forwarded-for', '203.0.113.9').expect(200)
  })

  it('is not guessed faster by guessing at the same moment, and a good code costs no try', async () => {
    const { code } = await invited()

    await redeem(code).expect(200)

    const lookups = vi.spyOn(database, 'forInstance')
    const answers = await Promise.all(Array.from({ length: 20 }, () => redeem('0000-0000')))

    expect(answers.filter(({ status }) => status === 400)).toHaveLength(10)
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(10)
    // Neither the answer nor the good code among them would say so: the rest is not looked up at all.
    expect(lookups).toHaveBeenCalledTimes(10)
    lookups.mockRestore()
  })

  it('is waited for by its own address alone, and by nobody after it failed', async () => {
    const controller = app.get(TaxFirmApiController) as unknown as { turns: Map<string, unknown> }
    const other = () => redeem('0000-0000').set('x-forwarded-for', '203.0.113.9')
    let fail: (reason: Error) => void = () => undefined
    const lookups = vi.spyOn(database, 'forInstance').mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    const answers: string[] = []
    const noted = async (name: string, sent: Promise<{ status: number }>) => {
      answers.push(`${name} ${String((await sent).status)}`)
    }
    const hanging = noted('hanging', Promise.resolve(redeem('0000-0000')))

    await vi.waitFor(() => {
      expect(lookups).toHaveBeenCalledTimes(1)
    })

    const next = noted('next', Promise.resolve(redeem('0000-0000')))

    await noted('other', Promise.resolve(other()))
    expect(answers).toEqual(['other 400'])
    fail(new Error('The database is away.'))
    await Promise.all([hanging, next])
    expect(answers.toSorted()).toEqual(['hanging 500', 'next 400', 'other 400'])
    expect(controller.turns.size).toBe(0)
    lookups.mockRestore()
  })

  it('is handed to every firm of an address that asks at the same moment', async () => {
    const pairs = []

    for (let firm = 0; firm < 12; firm += 1) {
      pairs.push((await connected()).pair)
    }

    const answers = await Promise.all(pairs.map((pair) => renew(pair)))

    expect(answers.map(({ status }) => status)).toEqual(pairs.map(() => 200))
  })
})

describe('two firms of one business', () => {
  /** Ages the pairs of a firm, or one of them. */
  const aged = (id: string, days: number, generation: number | null = null) =>
    admin.query(
      `update tax_firm_tokens set created_at = created_at - make_interval(days => $2)
        where tax_firm_id = $1 and generation = coalesce($3, generation)`,
      [id, days, generation],
    )
  const both = async () => [await connected(), await connected({ name: 'Kanzlei Winter' })] as const
  const stateOf = async (id: string) => (await firms()).find((firm) => firm.id === id)

  it('are invited, changed and cut one by one', async () => {
    const waiting = await invited({
      name: ' Kanzlei Herbst ',
      scopes: ['read:periods', 'read:periods'],
    })
    const [one, other] = await both()

    expect(await stateOf(waiting.id)).toMatchObject({
      name: 'Kanzlei Herbst',
      scopes: ['read:periods'],
      state: 'invited',
    })
    await http().delete('/tax-firms/keine').set('x-test-identity', owner).expect(404)
    await http()
      .put(`/tax-firms/${one.id}/scopes`)
      .set('x-test-identity', owner)
      .send({ scopes: ['read:documents', 'read:documents'] })
      .expect(204)
    expect(await stateOf(one.id)).toMatchObject({ scopes: ['read:documents'] })
    expect(await stateOf(other.id)).toMatchObject({ scopes: ['read:ledger', 'read:periods'] })

    await http().delete(`/tax-firms/${one.id}`).set('x-test-identity', owner).expect(204)
    expect(await works(one.pair)).toBe(401)
    expect(await works(other.pair)).toBe(200)
    await renew(other.pair).expect(200)
    // Those that see something first, and the newest of them before the rest.
    expect((await firms()).map((firm) => [firm.id, firm.state])).toEqual([
      [other.id, 'connected'],
      [waiting.id, 'invited'],
      [one.id, 'ended'],
    ])
    await http()
      .put(`/tax-firms/${one.id}/scopes`)
      .set('x-test-identity', owner)
      .send({ scopes: ['read:ledger'] })
      .expect(404)
  })

  it('end each by itself, whatever the other does', async () => {
    const [one, other] = await both()

    await aged(one.id, renewalDays + 1)
    expect(await works(other.pair)).toBe(200)
    await renew(other.pair).expect(200)
    expect(await stateOf(one.id)).toMatchObject({ state: 'idle', lastAccessAt: null })
    expect(await stateOf(other.id)).toMatchObject({ state: 'connected' })
    expect((await renew(one.pair).expect(400)).body).toEqual(refusedGrant)
  })

  it('use their pairs each for itself, and forget only their own', async () => {
    const [one, other] = await both()

    await renew(other.pair).expect(200)
    // The new pair of the other is not used by this, so its old one still counts.
    expect(await works(one.pair)).toBe(200)
    const next = (await renew(one.pair).expect(200)).body as Pair
    expect(await works(other.pair)).toBe(200)

    // A renewal forgets what is older than any copy matters, and not what the other firm has.
    const later = (await renew(other.pair).expect(200)).body as Pair

    expect(await works(later)).toBe(200)
    await aged(other.id, 2 * renewalDays + 1, 1)

    const third = (await renew(next).expect(200)).body as Pair

    await aged(one.id, 2 * renewalDays + 1, 1)
    await aged(one.id, 2 * renewalDays - 1, 2)
    await renew(third).expect(200)
    expect(
      (
        await admin.query(
          'select generation from tax_firm_tokens where tax_firm_id = $1 order by generation',
          [one.id],
        )
      ).rows,
    ).toEqual([2, 3, 4].map((generation) => ({ generation })))
    await renew(other.pair).expect(400)
    expect(await stateOf(other.id)).toMatchObject({ state: 'ended', endedBecause: 'copied' })
    expect(await stateOf(one.id)).toMatchObject({ state: 'connected' })
  })

  it('can come back with the pair they have for as long as the answers are lost', async () => {
    const { id, pair } = await connected()

    for (let lost = 0; lost < 4; lost += 1) {
      await renew(pair).expect(200)
      await aged(id, 80)
    }

    expect(await works((await renew(pair).expect(200)).body as Pair)).toBe(200)
  })
})

describe('what a firm asks', () => {
  it('stands in the log of both sides, with who asked by the number of the hub', async () => {
    const { pair } = await connected()

    await log(pair.access_token, {
      'X-Request-Id': 'hub-000001',
      'X-OpenGewerk-User': 'user-17',
    }).expect(200)
    await log(pair.access_token, {
      'X-Request-Id': 'a b',
      'X-OpenGewerk-User': 'Anna Weber',
    }).expect(200)

    const { body } = await log(pair.access_token, {}, '?limit=2').expect(200)

    expect(body).toEqual({
      items: [
        {
          id: expect.any(String),
          occurred_at: expect.stringMatching(/^[\d-]+T[\d:.]+Z$/),
          method: 'GET',
          path: '/api/kanzlei/v1/access-log',
          status_code: 200,
          resource_type: 'access-log',
          firm_name: 'Kanzlei Sommer',
          request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
        expect.objectContaining({ request_id: 'hub-000001', user_reference: 'user-17' }),
      ],
      next_cursor: null,
    })

    const office = (await http().get('/access-log').set('x-test-identity', owner).expect(200))
      .body as { entries: { who: string; path: string }[] }

    expect(office.entries.map((entry) => entry.who)).toEqual([
      'Kanzlei Sommer',
      'Kanzlei Sommer',
      'Kanzlei Sommer, Kennung user-17',
    ])
    expect(await firms()).toMatchObject([{ lastAccessAt: expect.any(String) }])
  })

  it('comes page by page, without a line twice or left out', async () => {
    const { pair } = await connected()

    for (let times = 0; times < 5; times += 1) {
      await log(pair.access_token).expect(200)
    }

    // All at one moment, so that only their names tell them apart.
    const { rows } = await admin.query<{ id: string }>(
      "update access_log set occurred_at = now() - interval '1 minute' returning id",
    )
    const seen: string[] = []
    let cursor = ''

    for (let pages = 0; pages < 4; pages += 1) {
      const { body } = (await log(pair.access_token, {}, `?limit=2${cursor}`).expect(200)) as {
        body: { items: { id: string }[]; next_cursor: string | null }
      }

      seen.push(...body.items.map((item) => item.id))

      if (body.next_cursor === null) {
        break
      }

      cursor = `&cursor=${body.next_cursor}`
    }

    expect(seen).toHaveLength(5)
    expect(seen).toEqual(
      rows
        .map(({ id }) => id)
        .toSorted()
        .toReversed(),
    )
    expect((await log(pair.access_token, {}, '?limit=0').expect(400)).body).toMatchObject({
      code: 'parameter_invalid',
      parameter: 'limit',
    })
    await log(pair.access_token, {}, '?cursor=x').expect(400)

    for (const place of [
      ...[
        '2026-13-01T00:00:00',
        '2027-02-30T00:00:00',
        '0000-01-01T00:00:00',
        '2026-12-01T25:00:00',
      ].map((moment) => `${moment}.000000Z ${newId()}`),
      `2026-12-01 ${newId()}`,
      '2026-12-01T10:00:00.000000Z',
      '2026-12-01T10:00:00.000000Z niemand',
    ]) {
      const none = Buffer.from(place).toString('base64url')

      expect((await log(pair.access_token, {}, `?cursor=${none}`)).body).toMatchObject({
        code: 'parameter_invalid',
        parameter: 'cursor',
      })
    }

    for (const wrong of ['501', '-1', '1.5', 'zehn', '1000']) {
      await log(pair.access_token, {}, `?limit=${wrong}`).expect(400)
    }

    await log(pair.access_token, {}, '?limit=500').expect(200)
    await log(pair.access_token, {}, '?limit=1&limit=2').expect(400)
    await log(pair.access_token, {}, '?cursor=a&cursor=b').expect(400)
  })

  it('is of its own business and its own connection alone', async () => {
    const one = await connected()
    const other = await connected({ name: 'Kanzlei Winter' })
    const elsewhere = await connected({ name: 'Kanzlei Süd' }, as(south, 'owner'))

    for (const { pair } of [one, other, elsewhere]) {
      await log(pair.access_token).expect(200)
    }

    const { body } = (await log(one.pair.access_token).expect(200)) as {
      body: { items: { firm_name: string }[] }
    }

    expect(body.items.map((item) => item.firm_name)).toEqual(['Kanzlei Sommer'])
  })

  it('is refused to a hub of another contract, and without a token that counts', async () => {
    const { pair } = await connected()

    for (const token of ['', 'x', pair.refresh_token]) {
      expect((await log(token).expect(401)).body).toMatchObject({ code: 'unauthenticated' })
    }

    const other = await log(pair.access_token, { 'X-OpenGewerk-Api-Version': '0.7.0' }).expect(409)

    expect(other.headers['x-opengewerk-api-version']).toBe('0.8.0')
    await ask({ grant_type: 'refresh_token' }).set('X-OpenGewerk-Api-Version', '9.0.0').expect(409)
    // The refusal of a firm that is known stands in the log as well.
    expect((await log(pair.access_token).expect(200)).body as { items: object[] }).toMatchObject({
      items: [{ status_code: 409 }],
    })
  })

  it('has every request with a token that was given out, also one that no longer counts', async () => {
    const { id, pair } = await connected()
    const lines = async () =>
      (
        await admin.query<{ line: string }>(
          `select concat_ws(' ', status_code, tax_firm_id = $1, request_id) as line
             from access_log order by occurred_at, id`,
          [id],
        )
      ).rows.map(({ line }) => line)

    await admin.query('update tax_firm_tokens set access_until = now()')

    const { body } = await log(pair.access_token, { 'X-Request-Id': 'hub-000001' }).expect(401)

    // Told no more than whoever makes one up, and it is no access of the firm.
    expect(body).toEqual((await log('x').expect(401)).body)
    expect(await lines()).toEqual(['401 t hub-000001'])
    expect(await firms()).toMatchObject([{ lastAccessAt: null }])

    const next = (await renew(pair).expect(200)).body as Pair

    await log(next.access_token, { 'X-Request-Id': 'hub-000002' }).expect(200)

    const [seen] = await firms()

    // A copy of the first pair, before the connection is locked for it and after.
    await log(pair.access_token, { 'X-Request-Id': 'copy-00001' }).expect(401)
    await renew(pair).expect(400)
    await log(next.access_token, { 'X-Request-Id': 'hub-000003' }).expect(401)
    expect(await lines()).toEqual([
      '401 t hub-000001',
      '200 t hub-000002',
      '401 t copy-00001',
      '401 t hub-000003',
    ])
    expect((await firms())[0]?.lastAccessAt).toBe(seen?.lastAccessAt)
  })

  it('has ten lines an hour at the most of tokens that no longer count', async () => {
    const { pair } = await connected()
    const next = (await renew(pair).expect(200)).body as Pair

    await log(next.access_token).expect(200)

    const lines = async () =>
      Number(
        (
          await admin.query<{ count: string }>(
            'select count(*) from access_log where status_code = 401',
          )
        ).rows[0]?.count,
      )
    const copies = async (count: number) => {
      const answers = await Promise.all(Array.from({ length: count }, () => log(pair.access_token)))

      expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 401))
    }

    await copies(15)
    expect(await lines()).toBe(10)

    // The hub itself has every line, and an hour later there is room again.
    await log(next.access_token, { 'X-Request-Id': 'hub-000001' }).expect(200)
    expect(
      (await admin.query("select 1 from access_log where request_id = 'hub-000001'")).rows,
    ).toHaveLength(1)
    await admin.query("update access_log set occurred_at = occurred_at - interval '61 minutes'")
    await copies(1)
    expect(await lines()).toBe(staleTokensLogged + 1)
  })

  it('is by the version every answer names, also one given before anybody is asked', async () => {
    const { pair } = await connected()

    for (const [answer, status] of [
      [await log(pair.access_token), 200],
      [await log('x'), 401],
      [await ask({}), 400],
      [await http().post('/api/kanzlei/v1/token').type('json').send('{}'), 415],
      [await http().get('/api/kanzlei/v1/nothing'), 404],
    ] as const) {
      expect([answer.status, answer.headers['x-opengewerk-api-version']]).toEqual([status, '0.8.0'])
    }

    expect((await http().get('/tax-firms')).headers).not.toHaveProperty('x-opengewerk-api-version')
  })

  it('leaves another firm its own ten', async () => {
    const [first, second] = [await connected(), await connected({ name: 'Kanzlei Winter' })]

    await admin.query('update tax_firm_tokens set access_until = now()')

    for (let index = 0; index <= staleTokensLogged; index += 1) {
      await log(first.pair.access_token).expect(401)
    }

    await log(second.pair.access_token).expect(401)
    expect(
      (await admin.query('select 1 from access_log where tax_firm_id = $1', [second.id])).rows,
    ).toHaveLength(1)
  })

  it('has as the last access also one where nothing had changed', async () => {
    const { pair } = await connected()

    await log(pair.access_token, { 'If-None-Match': '*' }).expect(304)
    expect(await firms()).toMatchObject([{ lastAccessAt: expect.any(String) }])
  })

  it('tells a token that no longer counts nothing about the contract either', async () => {
    const { pair } = await connected()

    await admin.query('update tax_firm_tokens set access_until = now()')

    for (const token of [pair.access_token, 'x']) {
      await log(token, { 'X-OpenGewerk-Api-Version': '0.7.0' }).expect(401)
    }

    // And a hub of another version was shown nothing.
    const next = (await renew(pair).expect(200)).body as Pair

    await log(next.access_token, { 'X-OpenGewerk-Api-Version': '0.7.0' }).expect(409)
    expect(await firms()).toMatchObject([{ lastAccessAt: null }])
  })

  it('is not sent again where nothing changed', async () => {
    const { pair } = await connected()

    const first = await log(pair.access_token, {}, '?limit=1').expect(200)

    const etag = String(first.headers['etag'])

    for (const known of [etag, `W/${etag}`, `"x", ${etag}`, '*']) {
      await admin.query('truncate access_log')
      await log(
        pair.access_token,
        // As `fetch` sends it beside a condition.
        { 'If-None-Match': known, 'Cache-Control': 'no-cache' },
        '?limit=1',
      ).expect(304)
    }

    expect((await admin.query('select status_code from access_log')).rows).toEqual([
      { status_code: 304 },
    ])

    // The log has that line now, so the state from before is an old one.
    await log(pair.access_token, { 'If-None-Match': etag }, '?limit=1').expect(200)
  })

  it('stays on no way station, and a long address is cut in the log', async () => {
    const { pair } = await connected()
    const answer = await log(pair.access_token, {}, `?x=${'y'.repeat(600)}`).expect(200)

    expect(answer.headers['cache-control']).toBe('private, no-cache')

    const { rows } = await admin.query<{ length: number }>(
      'select length(path)::int as length from access_log',
    )

    expect(rows).toEqual([{ length: 500 }])
  })

  it('goes nowhere when its line cannot be written', async () => {
    const { pair } = await connected()

    await admin.query('revoke insert on access_log from opengewerk_app')

    try {
      const { status, body } = await log(pair.access_token)

      expect(status).toBeGreaterThanOrEqual(400)
      expect(body).not.toHaveProperty('items')
    } finally {
      await admin.query('grant insert on access_log to opengewerk_app')
    }
  })
})

describe('the rollback of 0219', () => {
  const rollback = readFileSync(join(migrationsFolder, 'down', '0219_tax_firms.sql'), 'utf8')
  const leftAfter = async () => {
    const client = await admin.connect()

    try {
      await client.query('begin; set local role opengewerk_owner')
      await client.query(rollback)

      // Whatever of it is still there, by name.
      const { rows } = await client.query<{ left: string }>(
        `select 'right' as left from tenant_roles where 'tax_firm.manage' = any (rights)
         union all select tablename from pg_tables
          where schemaname = 'public' and tablename like 'tax_firm%'
         union all select proname::text from pg_proc where proname = 'tax_firm_for'
         union all select relname::text from pg_class
          where relname = 'tenant_roles' and not relforcerowsecurity
         union all select column_name::text from information_schema.columns
          where table_name = 'access_log'
            and (column_name in ('tax_firm_id', 'user_reference', 'request_id', 'scope', 'missing_scope')
              or (column_name = 'user_id' and is_nullable = 'YES'))`,
      )

      return rows.map(({ left }) => left)
    } finally {
      await client.query('rollback')
      client.release()
    }
  }

  it('takes everything back, and stops once a firm was invited', async () => {
    await shipRoles(admin, north)
    expect(await leftAfter()).toEqual([])
    await invited()
    await expect(leftAfter()).rejects.toThrow(/die Rücknahme von 0219 bricht ab/)
  })
})
