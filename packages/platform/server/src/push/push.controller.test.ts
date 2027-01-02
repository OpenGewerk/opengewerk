import 'reflect-metadata'

import { type DynamicModule, type INestApplication, Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import type { MemberIdentity, TenantId } from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AUTHORIZATION, AuthorizationGuard } from '../api/authorization.js'
import { databaseErrors } from '../api/database-errors.js'
import { TRUSTED_ORIGINS } from '../api/handed-in.js'
import { IDENTITY_SOURCE } from '../api/identity.js'
import { SameOriginGuard } from '../api/origin.js'
import { headerIdentities, testIdentityHeader } from '../api/test-identity.js'
import {
  probeAccess,
  probeAuthorization,
  type ProbeFoundation,
  probeFoundation,
  type ProbeRight,
} from '../authentication/probe-application.js'
import { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { probePush } from '../database/probe-schema.js'
import { standingInLine } from '../database/test-database.js'
import { PUSH, type PushContext } from './context.js'
import { pushStore } from './outbox.js'
import { mostPushDevices, type PushOverview, pushParts } from './push.controller.js'
import { aBrowser, recordingPost, testVapid } from './test-browser.js'

/**
 * The routes of push on one's own devices, on an application that is
 * nobody's: in the probe application a device works at the front desk or in
 * the back office, and a person switches off what they hear about parcels and
 * visits. What they hold: whoever has the right switches push on for
 * themselves and nobody else, a device is only taken with an address on the
 * internet and keys that are keys, and an instance without a key says so.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Mandant Nord' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Mandant Süd' }

const people = {
  lena: { tenant: north.id, roles: ['lead'], rights: ['notes.write'] },
  mia: { tenant: north.id, roles: ['member'], rights: ['notes.write'] },
  gero: { tenant: north.id, roles: ['guest'], rights: ['members.read'] },
  nina: { tenant: north.id, roles: ['lead'], rights: ['notes.write', 'members.read'] },
  sven: { tenant: south.id, roles: ['lead'], rights: ['notes.write'] },
} as const

type Person = keyof typeof people

const vapid = testVapid()
const pushService = recordingPost()
const store = pushStore(probePush)

/** What the probe application says about push, in words of its own. */
const rules = {
  store,
  entries: ['front', 'back'] as ['front', 'back'],
  entryRefused: 'Ein Gerät steht am Empfang ("front") oder im Büro ("back").',
  occasions: {
    parcel_waiting: { label: 'Pakete', about: 'Wenn am Empfang ein Paket für dich wartet.' },
    // Only for whoever may see the members, who are the visitors' hosts:
    // it never concerns anybody else (opengewerk-haustechnik#398).
    visit_announced: {
      label: 'Besuch',
      about: 'Wenn sich Besuch für dich angemeldet hat.',
      right: 'members.read',
    },
  },
  test: {
    text: { title: 'Probe aus dem Probewerk', body: 'Push kommt an.' },
    urls: { front: '/empfang/konto', back: '/konto' },
  },
}

let foundation: ProbeFoundation
let admin: Pool
let database: Database
let app: INestApplication
/** The same routes on an instance without a key. */
let keyless: INestApplication

function as(person: Person): string {
  const { tenant, roles, rights } = people[person]
  const identity: MemberIdentity<ProbeRight> & { readonly sessionId: string } = {
    userId: person,
    tenantId: tenant,
    roles: [...roles],
    rights: [...rights],
    sessionId: `session-${person}`,
  }

  return JSON.stringify(identity)
}

/** Until a statement of the application waits for a lock another connection holds. */
async function waitingForALock() {
  for (let tries = 0; tries < 250; tries += 1) {
    const { rows } = await admin.query<{ waiting: string }>(
      `select count(*) as waiting from pg_stat_activity
        where wait_event_type = 'Lock'
          and datname = current_database()
          and pid <> pg_backend_pid()
          and (query like 'select pg_advisory_xact_lock%' or query like 'insert into "push_subscriptions"%')`,
    )

    if (Number(rows[0]?.waiting) > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error('Nothing came to wait')
}

function http(on: INestApplication = app) {
  return request(on.getHttpServer())
}

async function overview(person: Person): Promise<PushOverview> {
  const answer = await http().get('/push').set(testIdentityHeader, as(person)).expect(200)

  return answer.body as PushOverview
}

function subscription(endpoint = 'https://fcm.googleapis.com/fcm/send/abc:def') {
  const browser = aBrowser()

  return {
    browser,
    body: { endpoint, keys: browser.keys, entry: 'front', label: 'Chrome auf Windows' },
  }
}

async function subscribe(person: Person, body: object) {
  return http().put('/push/subscription').set(testIdentityHeader, as(person)).send(body)
}

/** The module of an application, as far as push goes. */
@Module({})
class ProbePushModule {
  static create(database: Database, push: PushContext | null): DynamicModule {
    const parts = pushParts({ access: probeAccess, rights: { write: 'notes.write' }, rules })

    return {
      module: ProbePushModule,
      controllers: parts.controllers,
      providers: [
        { provide: Database, useValue: database },
        { provide: PUSH, useValue: push },
        ...parts.providers,
        { provide: IDENTITY_SOURCE, useValue: headerIdentities<MemberIdentity<ProbeRight>>() },
        { provide: AUTHORIZATION, useValue: probeAuthorization },
        { provide: TRUSTED_ORIGINS, useValue: [] },
        { provide: APP_GUARD, useClass: SameOriginGuard },
        { provide: APP_GUARD, useClass: AuthorizationGuard },
        { provide: APP_FILTER, useClass: databaseErrors().DatabaseExceptionFilter },
      ],
    }
  }
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north, south])

  for (const [userId, person] of Object.entries(people)) {
    await admin.query('insert into auth_users (id, name, email) values ($1, $1, $2)', [
      userId,
      `${userId}@example.de`,
    ])
    await admin.query('insert into memberships (tenant_id, user_id, roles) values ($1, $2, $3)', [
      person.tenant,
      userId,
      [...person.roles],
    ])
  }

  database = Database.connect(foundation.kit.applicationDatabaseUrl())

  const resolve = (host: string) =>
    Promise.resolve(host.endsWith('.intern') ? ['10.0.0.1'] : ['142.250.185.74'])

  app = (
    await Test.createTestingModule({
      imports: [ProbePushModule.create(database, { vapid, post: pushService.post, resolve })],
    }).compile()
  ).createNestApplication()
  await app.listen(0, '127.0.0.1')

  keyless = (
    await Test.createTestingModule({
      imports: [ProbePushModule.create(database, null)],
    }).compile()
  ).createNestApplication()
  await keyless.listen(0, '127.0.0.1')
}, 60_000)

beforeEach(async () => {
  await admin.query('delete from push_outbox')
  await admin.query('delete from push_subscriptions')
  await admin.query('delete from push_opt_outs')
  await admin.query('delete from auth_sessions')

  for (const [userId, person] of Object.entries(people)) {
    await admin.query(
      `insert into auth_sessions (credential_generation, id, token, user_id, expires_at, active_tenant_id, created_at, updated_at)
         values (0, $1, $1, $2, now() + interval '1 day', $3, now(), now())`,
      [`session-${userId}`, userId, person.tenant],
    )
  }

  pushService.posted.length = 0
  pushService.answer({ status: 201, retryAfter: null })
})

afterAll(async () => {
  await app.close()
  await keyless.close()
  await database.close()
  await admin.end()
  foundation.remove()
})

describe('the account', () => {
  it('says whether the instance sends push, with its key, the occasions in their words and the devices', async () => {
    expect(await overview('nina')).toEqual({
      available: true,
      publicKey: vapid.publicKey,
      occasions: [
        {
          key: 'parcel_waiting',
          label: 'Pakete',
          about: 'Wenn am Empfang ein Paket für dich wartet.',
          on: true,
        },
        {
          key: 'visit_announced',
          label: 'Besuch',
          about: 'Wenn sich Besuch für dich angemeldet hat.',
          on: true,
        },
      ],
      devices: [],
    })
  })

  it('offers an occasion that names a right only to whoever holds it (opengewerk-haustechnik#398)', async () => {
    expect((await overview('lena')).occasions.map((occasion) => occasion.key)).toEqual([
      'parcel_waiting',
    ])
    expect((await overview('nina')).occasions.map((occasion) => occasion.key)).toEqual([
      'parcel_waiting',
      'visit_announced',
    ])
  })

  it('without a key says so and takes no device', async () => {
    const answer = await http(keyless).get('/push').set(testIdentityHeader, as('lena')).expect(200)

    expect(answer.body).toMatchObject({ available: false, publicKey: null })

    await http(keyless)
      .put('/push/subscription')
      .set(testIdentityHeader, as('lena'))
      .send(subscription().body)
      .expect(409)
  })

  it('is closed to whoever lacks the right the application names', async () => {
    await http().get('/push').set(testIdentityHeader, as('gero')).expect(403)
  })
})

describe('a device', () => {
  it('is taken, the same browser again updates its row, and one handed on starts afresh', async () => {
    const { body } = subscription()
    const first = await subscribe('mia', { ...body, entry: 'back' })

    expect(first.status).toBe(200)
    expect((await overview('mia')).devices).toEqual([
      expect.objectContaining({
        id: (first.body as { id: string }).id,
        label: 'Chrome auf Windows',
        entry: 'back',
        thisSession: true,
      }),
    ])

    // A message is waiting for Mia on it.
    await admin.query(
      `insert into push_outbox (tenant_id, kind, cause, subscription_id, title, body, url, expires_at)
       values ($1, 'parcel_waiting', 'waiting-for-mia', $2, 'Für Mia', 'Nur für Mia', '/', now() + interval '1 day')`,
      [north.id, (first.body as { id: string }).id],
    )

    // Mia again: the same row.
    const same = await subscribe('mia', body)

    expect((same.body as { id: string }).id).toBe((first.body as { id: string }).id)

    // The tablet is handed to Lena: the same endpoint becomes hers, as a row of
    // its own, and the message waiting for Mia does not go along.
    const again = await subscribe('lena', body)

    expect((again.body as { id: string }).id).not.toBe((first.body as { id: string }).id)
    expect((await overview('mia')).devices).toEqual([])
    expect((await overview('lena')).devices).toHaveLength(1)
    expect(
      (await admin.query("select id from push_outbox where cause = 'waiting-for-mia'")).rows,
    ).toEqual([])
  })

  /**
   * Mia and Lena sign up the same browser at the same moment. Mia's comes
   * first, with a message waiting on it, and is held open until Lena's waits
   * for it: Lena's then finds Mia's row and takes nothing of hers along.
   */
  it('signed up by two at once takes them one after the other, and the second takes nothing of the first', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/zugleich:abc'
    const { body } = subscription(endpoint)
    const held = await admin.connect()
    let mias: string

    try {
      await held.query('begin')
      // Mia's sign up as the route makes it, its turn taken.
      await held.query(
        `select pg_advisory_xact_lock(hashtext('opengewerk.push_endpoint'), hashtext($1))`,
        [`${north.id}:${endpoint}`],
      )
      mias = String(
        (
          await held.query<{ id: string }>(
            `insert into push_subscriptions (tenant_id, user_id, entry, label, endpoint, p256dh, auth)
             values ($1, 'mia', 'front', 'Chrome auf Windows', $2, $3, $4) returning id`,
            [north.id, endpoint, body.keys.p256dh, body.keys.auth],
          )
        ).rows[0]?.id,
      )
      await held.query(
        `insert into push_outbox (tenant_id, kind, cause, subscription_id, title, body, url, expires_at)
         values ($1, 'parcel_waiting', 'zugleich-for-mia', $2, 'Für Mia', 'Nur für Mia', '/', now() + interval '1 day')`,
        [north.id, mias],
      )

      const lenas = subscribe('lena', body).then((answer) => answer)

      await waitingForALock()
      await held.query('commit')

      const answer = await lenas

      expect(answer.status).toBe(200)
      expect((answer.body as { id: string }).id).not.toBe(mias)
    } finally {
      held.release()
    }

    expect(
      (await admin.query("select id from push_outbox where cause = 'zugleich-for-mia'")).rows,
    ).toEqual([])
  })

  /**
   * Each device is a row the job sends to and a value in its statements, and a
   * person could subscribe any number of them, until the statements of the
   * whole business were too large to run. A device already subscribed comes
   * again whatever the number.
   */
  it('takes no more devices of one person than the limit, and the same one again', async () => {
    for (let device = 0; device < mostPushDevices; device += 1) {
      const { body } = subscription(`https://fcm.googleapis.com/fcm/send/device-${String(device)}`)

      expect((await subscribe('lena', body)).status).toBe(200)
    }

    const { body: oneTooMany } = subscription('https://fcm.googleapis.com/fcm/send/one-too-many')
    const refused = await subscribe('lena', oneTooMany)

    expect(refused.status).toBe(409)
    expect((refused.body as { message: string }).message).toContain(
      `höchstens ${String(mostPushDevices)} Geräte`,
    )

    const { body: again } = subscription('https://fcm.googleapis.com/fcm/send/device-0')

    expect((await subscribe('lena', again)).status).toBe(200)
  })

  it('is refused inside a network, without HTTPS, with keys that are no keys and in no entry', async () => {
    const { body } = subscription()

    expect(
      (await subscribe('lena', { ...body, endpoint: 'https://push.firma.intern/x' })).status,
    ).toBe(422)
    expect(
      (await subscribe('lena', { ...body, endpoint: 'http://push.example.com/x' })).status,
    ).toBe(422)
    expect(
      (await subscribe('lena', { ...body, keys: { p256dh: 'AAAA', auth: 'AAAA' } })).status,
    ).toBe(422)

    const garage = await subscribe('lena', { ...body, entry: 'garage' })

    expect(garage.status).toBe(400)
    expect((garage.body as { message: string }).message).toBe(rules.entryRefused)
    expect((await subscribe('lena', { endpoint: body.endpoint })).status).toBe(400)
    expect((await overview('lena')).devices).toEqual([])
  })

  it('is taken off only by the person it belongs to', async () => {
    const answer = await subscribe('lena', subscription().body)
    const id = (answer.body as { id: string }).id

    for (const person of ['mia', 'sven'] as const) {
      await http()
        .delete(`/push/subscriptions/${id}`)
        .set(testIdentityHeader, as(person))
        .expect(404)
    }

    await http().delete(`/push/subscriptions/${id}`).set(testIdentityHeader, as('lena')).expect(200)
    expect((await overview('lena')).devices).toEqual([])
  })

  // A pass over the outbox holds the write locks of the tenant first and
  // comes to a waiting message after (opengewerk#1176). The device taken off
  // or handed on takes its messages along: it waits for the pass, instead of
  // the two waiting for each other.
  for (const [name, takeOff] of [
    [
      'taken off by its person',
      (id: string) => http().delete(`/push/subscriptions/${id}`).set(testIdentityHeader, as('mia')),
    ],
    ['handed on to another', (_: string, body: object) => subscribe('lena', body)],
  ] as const) {
    it(`${name} goes after a pass that holds the write locks, without the two waiting for each other`, async () => {
      const { body } = subscription()
      const id = ((await subscribe('mia', body)).body as { id: string }).id
      const written = await admin.query<{ id: string }>(
        `insert into push_outbox (tenant_id, kind, cause, subscription_id, title, body, url, expires_at)
         values ($1, 'parcel_waiting', 'waiting-for-mia', $2, 'Für Mia', 'Nur für Mia', '/', now() + interval '1 day')
         returning id`,
        [north.id, id],
      )
      const pass = await admin.connect()
      let answer: Promise<{ readonly status: number } | { readonly failed: unknown }> | null = null

      try {
        await pass.query('begin')
        await pass.query(
          `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'mia', true),
                  set_config('app.reason', 'push', true)`,
          [north.id],
        )
        await pass.query('select public.file_naming_lock($1)', [north.id])

        answer = (async () => {
          try {
            return await takeOff(id, body)
          } catch (error) {
            return { failed: error }
          }
        })()

        await standingInLine(admin, 1)
        await pass.query(`update push_outbox set status = 'sent', sent_at = now() where id = $1`, [
          written.rows[0]?.id,
        ])
        await pass.query('commit')

        const taken = await answer

        if ('failed' in taken) {
          throw taken.failed
        }

        expect(taken.status).toBe(200)
      } finally {
        // Ends the transaction and gives the connection back whatever went
        // wrong above, and lets the request end before the test does.
        await pass.query('rollback').catch(() => undefined)
        pass.release()
        await answer
      }

      expect((await overview('mia')).devices).toEqual([])
      expect(
        (await admin.query("select id from push_outbox where cause = 'waiting-for-mia'")).rows,
      ).toEqual([])
    })
  }

  // Deleting a person holds the devices of the person before its first
  // logged change (`holdPerson`) and takes the write locks after.
  for (const [name, takeOff] of [
    [
      'taken off by its person',
      (id: string) => http().delete(`/push/subscriptions/${id}`).set(testIdentityHeader, as('mia')),
    ],
    ['handed on to another', (_: string, body: object) => subscribe('lena', body)],
  ] as const) {
    it(`${name} goes after the deletion of its person that holds it first, without the two waiting for each other`, async () => {
      const { body } = subscription()
      const id = ((await subscribe('mia', body)).body as { id: string }).id
      const person = await admin.connect()
      let answer: Promise<{ readonly status: number } | { readonly failed: unknown }> | null = null

      try {
        await person.query('begin')
        await person.query(
          `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
                  set_config('app.reason', 'Person gelöscht', true)`,
          [north.id],
        )
        await person.query('select 1 from push_subscriptions where id = $1 for no key update', [id])

        answer = (async () => {
          try {
            return await takeOff(id, body)
          } catch (error) {
            return { failed: error }
          }
        })()

        await standingInLine(admin, 1)
        await person.query('select public.file_naming_lock($1)', [north.id])
        await person.query('commit')

        const taken = await answer

        if ('failed' in taken) {
          throw taken.failed
        }

        expect(taken.status).toBe(200)
      } finally {
        await person.query('rollback').catch(() => undefined)
        person.release()
        await answer
      }

      expect((await overview('mia')).devices).toEqual([])
    })
  }

  // Taking a device off holds its row before the write locks; signing the
  // same browser up again holds it in the same order.
  it('is signed up again by its person beside taking it off, without the two waiting for each other', async () => {
    const { body } = subscription()
    const id = ((await subscribe('mia', body)).body as { id: string }).id
    const off = await admin.connect()
    let answer: Promise<{ readonly status: number } | { readonly failed: unknown }> | null = null

    try {
      await off.query('begin')
      await off.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'mia', true),
                set_config('app.reason', 'Gerät abgemeldet', true)`,
        [north.id],
      )
      // As the route does: the row of the device first.
      await off.query('select 1 from push_subscriptions where id = $1 for no key update', [id])

      answer = (async () => {
        try {
          return await subscribe('mia', body)
        } catch (error) {
          return { failed: error }
        }
      })()

      await standingInLine(admin, 1)
      await off.query('select public.file_naming_lock($1)', [north.id])
      await off.query('delete from push_subscriptions where id = $1', [id])
      await off.query('commit')

      const signed = await answer

      if ('failed' in signed) {
        throw signed.failed
      }

      expect(signed.status).toBe(200)
    } finally {
      await off.query('rollback').catch(() => undefined)
      off.release()
      await answer
    }

    expect((await overview('mia')).devices).toHaveLength(1)
  })

  it('answers 404 for a device that is not there without waiting for a logged change of the tenant', async () => {
    const change = await admin.connect()
    let answer: Promise<number> | null = null

    try {
      await change.query('begin')
      await change.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
                set_config('app.reason', 'Lange Änderung', true)`,
        [north.id],
      )
      await change.query('select public.file_naming_lock($1)', [north.id])

      answer = http()
        .delete(`/push/subscriptions/${newId()}`)
        .set(testIdentityHeader, as('mia'))
        .then((response) => response.status)

      expect(
        await Promise.race([
          answer,
          new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
        ]),
      ).toBe(404)
    } finally {
      await change.query('rollback').catch(() => undefined)
      change.release()
      // The request ends too, whatever the race said.
      await answer?.catch(() => undefined)
    }
  })

  // A change of roles locks the memberships of the tenant before it writes;
  // the key of a new device checks the membership of its person.
  it('is taken beside a change of roles that locks the memberships first, without the two waiting for each other', async () => {
    const { body } = subscription('https://fcm.googleapis.com/fcm/send/rollen:abc')
    const roles = await admin.connect()
    let answer: Promise<{ readonly status: number } | { readonly failed: unknown }> | null = null

    try {
      await roles.query('begin')
      await roles.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
                set_config('app.reason', 'Rollen', true)`,
        [north.id],
      )
      await roles.query('select 1 from memberships where tenant_id = $1 for update', [north.id])

      answer = (async () => {
        try {
          return await subscribe('lena', body)
        } catch (error) {
          return { failed: error }
        }
      })()

      await standingInLine(admin, 1)
      await roles.query('select public.file_naming_lock($1)', [north.id])
      await roles.query('commit')

      const taken = await answer

      if ('failed' in taken) {
        throw taken.failed
      }

      expect(taken.status).toBe(200)
    } finally {
      // Ends the transaction and gives the connection back whatever went
      // wrong above, and lets the request end before the test does.
      await roles.query('rollback').catch(() => undefined)
      roles.release()
      await answer
    }
  })

  it('is not listed once its session has ended', async () => {
    await subscribe('lena', subscription().body)
    await admin.query("delete from auth_sessions where id = 'session-lena'")

    expect((await overview('lena')).devices).toEqual([])
  })
})

describe('an occasion', () => {
  it('is switched off and on for the person asking and nobody else', async () => {
    const off = await http()
      .put('/push/occasions/parcel_waiting')
      .set(testIdentityHeader, as('nina'))
      .send({ on: false })
      .expect(200)

    expect(off.body).toEqual([
      expect.objectContaining({ key: 'parcel_waiting', on: false }),
      expect.objectContaining({ key: 'visit_announced', on: true }),
    ])
    expect((await overview('mia')).occasions.every((occasion) => occasion.on)).toBe(true)

    await http()
      .put('/push/occasions/parcel_waiting')
      .set(testIdentityHeader, as('nina'))
      .send({ on: true })
      .expect(200)

    expect((await overview('nina')).occasions.every((occasion) => occasion.on)).toBe(true)
  })

  it('that the application does not know, or a body without a yes or no, is refused', async () => {
    for (const unknown of ['task_due', 'test', 'toString']) {
      await http()
        .put(`/push/occasions/${unknown}`)
        .set(testIdentityHeader, as('lena'))
        .send({ on: false })
        .expect(404)
    }

    await http()
      .put('/push/occasions/parcel_waiting')
      .set(testIdentityHeader, as('lena'))
      .send({ on: 'nein' })
      .expect(400)
  })
})

describe('the test message', () => {
  it('goes at once to every signed in device of the person, in the words of the application', async () => {
    const { browser, body } = subscription()
    await subscribe('lena', body)

    const answer = await http().post('/push/test').set(testIdentityHeader, as('lena')).expect(201)

    expect(answer.body).toEqual({ sent: 1, failed: 0 })
    expect(pushService.posted).toHaveLength(1)
    expect(browser.read(pushService.posted[0]?.body ?? Buffer.alloc(0))).toMatchObject({
      title: 'Probe aus dem Probewerk',
      body: 'Push kommt an.',
      url: '/empfang/konto',
    })
  })

  it('reaches a device whatever its person switched off', async () => {
    await subscribe('lena', subscription().body)

    for (const occasion of Object.keys(rules.occasions)) {
      await http()
        .put(`/push/occasions/${occasion}`)
        .set(testIdentityHeader, as('lena'))
        .send({ on: false })
        .expect(200)
    }

    await http().post('/push/test').set(testIdentityHeader, as('lena')).expect(201)
  })

  it('is refused while push is on nowhere', async () => {
    await http().post('/push/test').set(testIdentityHeader, as('lena')).expect(409)
  })
})

describe('the routes', () => {
  it('ask the catalogue of the application for the right they are given', () => {
    expect(() =>
      pushParts({
        access: probeAccess,
        rights: { write: 'push.write' as ProbeRight },
        rules,
      }),
    ).toThrow('The catalogue lacks the right of push: push.write')
  })
})
