import 'reflect-metadata'

import { Agent, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { ConflictException, type INestApplication } from '@nestjs/common'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import {
  otherAccountSignedIn,
  syncRights,
  type SyncValue,
  type TenantId,
} from '@opengewerk/platform-domain'
import { eq, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { type Authorization, AUTHORIZATION, AuthorizationGuard } from '../api/authorization.js'
import { databaseErrors } from '../api/database-errors.js'
import { TRUSTED_ORIGINS } from '../api/handed-in.js'
import { type FoundIdentity, IDENTITY_SOURCE } from '../api/identity.js'
import {
  largestTransmissionBytes,
  mostOperationsPerTransmission,
  readJsonBodiesOnly,
  SameOriginGuard,
} from '../api/origin.js'
import { sentByHand } from '../api/probe-sending.js'
import { headerIdentities, testIdentityHeader } from '../api/test-identity.js'
import { accountsOf } from '../authentication/administration.js'
import {
  probeAuthorization,
  probeCatalogue,
  type ProbeFoundation,
  probeFoundation,
} from '../authentication/probe-application.js'
import { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { standingInLine } from '../database/test-database.js'
import { lockedOneByOne, serverSync } from './apply.js'
import { longestSyncText, syncParts, type SyncRoutes } from './controller.js'
import { fingerprintOf } from './narrowing.js'
import {
  letterLines,
  letters,
  letterSeals,
  notes,
  probePermissionFor,
  probeSyncAccess,
  type ProbeSyncIdentity,
  probeSyncMade,
  type ProbeSyncRight,
  probeSyncRoutes,
  probeSyncRules,
  shelves,
} from './probe-sync.js'
import { syncTables } from './tables.js'

/**
 * The routes a device syncs through, for an application that is nobody's
 * (ADR 0010): the probe application with its shelves, notes, letters and
 * their lines. What the routes do here they do without knowing an entity by
 * name. What the probe application hands them is what every application
 * hands them: the right each operation asks for, its words for a refusal of
 * the database, and what the device of somebody holds.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const south = { id: newId<'tenant'>(), name: 'Mandant Süd' }

/** Who sent a note, in the order the transmissions arrived. */
const senders: string[] = []

/** A database error that names a reference to nothing. */
function isMissingReference(error: unknown): boolean {
  return [error, (error as { cause?: unknown } | undefined)?.cause].some(
    (candidate) => (candidate as { code?: unknown } | undefined)?.code === '23503',
  )
}

/** What the probe application says to a refusal over a right, for its rights with those of the sync. */
const words: Authorization<ProbeSyncRight> = probeAuthorization

const sync = serverSync<FoundIdentity<ProbeSyncIdentity>>({
  rules: probeSyncRules,
  tables: syncTables({ shelves, notes, letters, letterLines }),
  checks: [
    // A mistake only the client can make: its form asks for a text first.
    ({ operation, values }) =>
      operation.entity === 'notes' && 'text' in values && String(values['text']).trim() === ''
        ? { kind: 'client', message: 'Eine Notiz braucht einen Text.' }
        : null,
    ({ operation, sender }) => {
      if (operation.entity === 'notes') {
        senders.push(sender.userId)
      }

      return null
    },
    // The server failing on its own, which is no reason to lose the entry.
    ({ operation, values }) => {
      if (operation.entity === 'notes' && values['text'] === 'Platte voll') {
        throw new Error('Kein Platz mehr auf dem Datenträger.')
      }

      // A transaction PostgreSQL broke off, as the driver raises it.
      if (operation.entity === 'notes' && values['text'] === 'Ring') {
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
      }

      return null
    },
  ],
})

/** The words of the probe application for a note on a shelf that does not exist. */
const answerFor: SyncRoutes['answerFor'] = (error) =>
  isMissingReference(error)
    ? new ConflictException('Dieses Regal gibt es nicht.')
    : databaseErrors().answerFor(error)

let foundation: ProbeFoundation
let admin: Pool
let database: Database
let app: INestApplication
let withoutScope: INestApplication

/**
 * The HTTP side of the probe application with the routes of the sync, as an
 * instance builds it: with JSON read in front of the routes by
 * `readJsonBodiesOnly` and nothing else. Or, with `parserInFront`, as the test
 * of an application may build it, with Nest's own parsers in front of every
 * route.
 */
async function instanceWith<Sender = FoundIdentity<ProbeSyncIdentity>>(
  routes: SyncRoutes<ProbeSyncIdentity, ProbeSyncRight, Sender>,
  { parserInFront = false }: { readonly parserInFront?: boolean } = {},
): Promise<INestApplication> {
  const syncing = syncParts({ access: probeSyncAccess, routes })
  const built = await Test.createTestingModule({
    controllers: syncing.controllers,
    providers: [
      { provide: Database, useValue: database },
      ...syncing.providers,
      { provide: IDENTITY_SOURCE, useValue: headerIdentities<ProbeSyncIdentity>() },
      { provide: AUTHORIZATION, useValue: words },
      { provide: TRUSTED_ORIGINS, useValue: [] },
      { provide: APP_GUARD, useClass: SameOriginGuard },
      { provide: APP_GUARD, useClass: AuthorizationGuard },
      { provide: APP_FILTER, useClass: databaseErrors().DatabaseExceptionFilter },
    ],
  }).compile()
  const instance = built.createNestApplication<NestExpressApplication>({
    bodyParser: parserInFront,
  })

  if (!parserInFront) {
    readJsonBodiesOnly(instance)
  }

  await instance.init()

  return instance
}

/** Somebody of a tenant, with the rights their roles add up to. */
function as(tenantId: TenantId, userId: string, ...rights: ProbeSyncRight[]): string {
  return JSON.stringify({ userId, tenantId, roles: [], rights })
}

/** Whoever works with notes on a device: syncs and writes notes, and nothing else. */
const olga = (tenantId: TenantId = north.id) =>
  as(tenantId, 'olga', syncRights.read, syncRights.write, 'notes.write')

/** Whoever keeps the shelves and writes the letters. */
const lena = (tenantId: TenantId = north.id) =>
  as(
    tenantId,
    'lena',
    syncRights.read,
    syncRights.write,
    'notes.write',
    'shelves.write',
    'letters.write',
  )

/** Whoever only looks: takes what has changed and sends nothing. */
const gustav = (tenantId: TenantId = north.id) => as(tenantId, 'gustav', syncRights.read)

interface Sent {
  readonly id: string
  readonly entity: string
  readonly recordId: string
  readonly kind: 'create' | 'update' | 'delete'
  readonly baseVersion: number | null
  readonly patches: { field: string; from: SyncValue; to: SyncValue }[]
  readonly recordedAt: string
  readonly place?: number
}

function operation(over: {
  entity: string
  recordId?: string
  kind?: Sent['kind']
  patches?: { field: string; from?: SyncValue; to: SyncValue }[]
}): Sent {
  return {
    id: newId<'operation'>(),
    entity: over.entity,
    recordId: over.recordId ?? newId<'record'>(),
    kind: over.kind ?? 'create',
    baseVersion: null,
    patches: (over.patches ?? []).map((patch) => ({
      field: patch.field,
      from: patch.from ?? null,
      to: patch.to,
    })),
    recordedAt: new Date().toISOString(),
  }
}

function push(
  who: string,
  operations: readonly Sent[],
  deviceId = 'probe-phone',
  instance: INestApplication = app,
  account?: string,
) {
  return request(instance.getHttpServer())
    .post('/sync')
    .set(testIdentityHeader, who)
    .send({ deviceId, ...(account === undefined ? {} : { account }), operations })
}

function pull(who: string, query = 'since=0', instance: INestApplication = app) {
  return request(instance.getHttpServer()).get(`/sync?${query}`).set(testIdentityHeader, who)
}

/** The stamp of the last change, named here and not taken from the list it is held against. */
const stampFields = ['updatedAt', 'updatedBy', 'deviceId']

interface PulledChange {
  readonly entity: string
  readonly rows: readonly Record<string, unknown>[]
}

/** The rows of one entity in an answer of a pull. */
function rowsOf(body: { changes: readonly PulledChange[] }, entity: string) {
  return body.changes.find((change) => change.entity === entity)?.rows ?? []
}

/** A shelf and a note on it, sent the way a device sends them. */
async function shelfWithNote(label: string, text: string, tenantId: TenantId = north.id) {
  const shelfId = newId<'shelf'>()
  const noteId = newId<'note'>()

  await push(lena(tenantId), [
    operation({
      entity: 'shelves',
      recordId: shelfId,
      patches: [{ field: 'label', to: label }],
    }),
    operation({
      entity: 'notes',
      recordId: noteId,
      patches: [
        { field: 'text', to: text },
        { field: 'shelfId', to: shelfId },
      ],
    }),
  ]).expect(201)

  return { shelfId, noteId }
}

/** Closes a shelf, the way a route of the office would: online, not through the sync. */
function close(shelfId: string, tenantId: TenantId = north.id) {
  return database.forTenant({ tenantId, userId: 'lena', reason: 'shelves.write' }, (tx) =>
    tx
      .update(shelves)
      .set({ closed: true })
      .where(eq(shelves.id, shelfId as never)),
  )
}

beforeAll(async () => {
  foundation = await probeFoundation(probeSyncMade)
  admin = await foundation.kit.connect()
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
  const routes = probeSyncRoutes(sync, answerFor)

  app = await instanceWith(routes)
  // The same application, as one whose every device holds everything.
  withoutScope = await instanceWith({
    sync: routes.sync,
    permissionFor: routes.permissionFor,
    answerFor: routes.answerFor,
  })
}, 60_000)

beforeEach(async () => {
  await foundation.empty()
  await foundation.tenants(admin, [north, south])
  senders.length = 0
})

afterAll(async () => {
  await app.close()
  await withoutScope.close()
  await database.close()
  await admin.end()
  foundation.remove()
})

/** How far a tenant has got, as an open page asks (opengewerk#1460). */
describe('asking whether something changed', () => {
  const mark = async (who: string) => {
    const answer = await request(app.getHttpServer())
      .get('/sync/mark')
      .set(testIdentityHeader, who)
      .expect(200)

    return (answer.body as { mark: string }).mark
  }

  it('answers alike until something does, and otherwise after a change on a device', async () => {
    const { shelfId } = await shelfWithNote('Regal', 'Leiter')
    const before = await mark(gustav())

    expect(await mark(gustav())).toBe(before)

    await push(olga(), [
      operation({
        entity: 'notes',
        patches: [
          { field: 'text', to: 'Bohrer' },
          { field: 'shelfId', to: shelfId },
        ],
      }),
    ]).expect(201)

    expect(await mark(gustav())).not.toBe(before)
  })

  it('answers otherwise after a change of what is logged and not synced', async () => {
    await shelfWithNote('Regal', 'Leiter')

    const before = await mark(gustav())

    // The membership of somebody: no device holds it, the log does.
    await admin.query(
      "insert into auth_users (id, name, email) values ('neu', 'Nora Neu', 'neu@example.de')",
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'neu', '{member}')",
      [north.id],
    )

    expect(await mark(gustav())).not.toBe(before)
  })

  it('answers otherwise after a change that travels and stays out of the log', async () => {
    const { shelfId } = await shelfWithNote('Regal', 'Leiter')
    const before = await mark(gustav())

    // What an application keeps out of its log on purpose still reaches the devices.
    await admin.query('alter table shelves disable trigger audit_changes')

    try {
      await close(shelfId)
    } finally {
      await admin.query('alter table shelves enable trigger audit_changes')
    }

    expect(await mark(gustav())).not.toBe(before)
  })

  it('says nothing about another tenant', async () => {
    await shelfWithNote('Regal', 'Leiter')

    const before = await mark(gustav())

    await shelfWithNote('Regal', 'Leiter', south.id)
    expect(await mark(gustav())).toBe(before)
  })

  it('answers a tenant in which nothing happened yet', async () => {
    expect(await mark(gustav())).toMatch(/^\d+\.\d+$/)
  })

  // It says that something changed and nothing of what: a tax adviser reads
  // their lists from the server anew by it, and still pulls nothing.
  it('answers somebody without the right to exchange, who still gets no records', async () => {
    const peter = as(north.id, 'peter', 'notes.write')

    expect(await mark(peter)).toBe(await mark(gustav()))
    await request(app.getHttpServer())
      .get('/sync?since=0')
      .set(testIdentityHeader, peter)
      .expect(403)
  })

  it.each(['/sync/mark', '/sync/changes'])('is refused to nobody signed in: %s', async (path) => {
    await request(app.getHttpServer()).get(path).expect(401)
  })

  it('says the same on a line that stays open', async () => {
    const server = app.getHttpServer() as Server

    if (!server.listening) {
      await app.listen(0, '127.0.0.1')
    }

    const { port } = server.address() as AddressInfo
    const hangUp = new AbortController()
    const line = await fetch(`http://127.0.0.1:${String(port)}/sync/changes`, {
      headers: { [testIdentityHeader]: gustav() },
      signal: hangUp.signal,
    })
    const reader = line.body?.pipeThrough(new TextDecoderStream()).getReader()
    let said = ''

    while (!said.includes('\n\n')) {
      const read = await reader?.read()

      if (!read || read.done) {
        break
      }

      said += read.value
    }

    hangUp.abort()
    expect(said).toBe(`data: ${await mark(gustav())}\n\n`)
  })

  // A proxy takes an answer to HEAD for complete and hands the connection on.
  it('keeps no connection where only the head of a line is asked for', async () => {
    const server = app.getHttpServer() as Server

    if (!server.listening) {
      await app.listen(0, '127.0.0.1')
    }

    const { port } = server.address() as AddressInfo
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const ask = (method: string, path: string, who: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const asked = httpRequest(
          { agent, headers: { [testIdentityHeader]: who }, host: '127.0.0.1', method, path, port },
          (answer) => {
            answer.resume()
            answer.once('end', () => {
              resolve(answer.statusCode)
            })
          },
        )

        asked.setTimeout(3_000, () => asked.destroy(new Error(`${method} ${path} hangs`)))
        asked.once('error', reject)
        asked.end()
      })

    try {
      expect(await ask('HEAD', '/sync/changes', as(north.id, 'peter', 'notes.write'))).toBe(200)
      expect(await ask('GET', '/sync/mark', gustav())).toBe(200)
    } finally {
      agent.destroy()
    }
  })
})

describe('sending an outbox', () => {
  it('applies what a device queued up, with the person of the session as the sender', async () => {
    const noteId = newId<'note'>()
    const answer = await push(olga(), [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ]).expect(201)

    expect(
      (answer.body as { receipts: { outcome: string; reason: string | null }[] }).receipts,
    ).toMatchObject([{ outcome: 'applied', reason: null }])
    expect(senders).toEqual(['olga'])

    const [note] = await database.forTenant(
      { tenantId: north.id, userId: 'olga', reason: 'probe' },
      (tx) => tx.select().from(notes),
    )

    expect(note).toMatchObject({ id: noteId, text: 'Zähler ablesen', deviceId: 'probe-phone' })
  })

  it('applies a transmission in the order of its outbox, whatever the clock of the device said (opengewerk#955)', async () => {
    const noteId = newId<'note'>()

    await push(olga(), [
      operation({ entity: 'notes', recordId: noteId, patches: [{ field: 'text', to: 'Vorher' }] }),
    ]).expect(201)

    const at = (minutes: number) => new Date(Date.now() + minutes * 60 * 1000).toISOString()
    // Queued one after the other, with the clock put back an hour in between,
    // and sent the other way round.
    const first = {
      ...operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Vorher', to: 'A' }],
      }),
      recordedAt: at(0),
      place: 7,
    }
    const second = {
      ...operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'A', to: 'B' }],
      }),
      recordedAt: at(-60),
      place: 8,
    }
    const answer = await push(olga(), [second, first]).expect(201)

    expect(
      (answer.body as { receipts: { outcome: string }[] }).receipts.map(
        (receipt) => receipt.outcome,
      ),
    ).toEqual(['applied', 'applied'])

    const [note] = await database.forTenant(
      { tenantId: north.id, userId: 'olga', reason: 'probe' },
      (tx) =>
        tx
          .select()
          .from(notes)
          .where(eq(notes.id, noteId as never)),
    )

    expect(note?.text).toBe('B')
  })

  it('names in each receipt the version its record has with the operation, and for one seen before the version it has now (opengewerk#959)', async () => {
    const noteId = newId<'note'>()
    const receipts = async (operations: readonly Sent[]) =>
      (
        (await push(olga(), operations).expect(201)).body as {
          receipts: { reason: string | null; version?: number }[]
        }
      ).receipts.map((receipt) => [receipt.reason, receipt.version])
    const made = operation({
      entity: 'notes',
      recordId: noteId,
      patches: [{ field: 'text', to: 'Vorher' }],
    })
    const changed = operation({
      entity: 'notes',
      recordId: noteId,
      kind: 'update',
      patches: [{ field: 'text', from: 'Vorher', to: 'A' }],
    })

    expect(await receipts([made, changed])).toEqual([
      [null, 1],
      [null, 2],
    ])

    // Changed again since, and the answer to the first transmission was lost.
    await receipts([
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'A', to: 'B' }],
      }),
    ])

    expect(await receipts([made, changed])).toEqual([
      ['already_seen', 3],
      ['already_seen', 3],
    ])

    // Sent again naming another record, it is still the record it was applied to.
    const other = operation({ entity: 'notes', patches: [{ field: 'text', to: 'Andere' }] })

    expect(await receipts([other])).toEqual([[null, 1]])
    expect(await receipts([{ ...changed, recordId: other.recordId }])).toEqual([
      ['already_seen', 3],
    ])
    // A conflict changed nothing and names no version.
    expect(
      await receipts([
        operation({
          entity: 'notes',
          recordId: noteId,
          kind: 'update',
          patches: [{ field: 'text', from: 'Vorher', to: 'C' }],
        }),
      ]),
    ).toEqual([['changed_elsewhere', undefined]])
  })

  it('refuses a place in the outbox that is not a whole number from zero (opengewerk#955)', async () => {
    for (const place of [-1, 1.5, '3']) {
      const answer = await push(olga(), [
        {
          ...operation({ entity: 'notes', patches: [{ field: 'text', to: 'x' }] }),
          place,
        } as never,
      ]).expect(400)

      expect(answer.body).toMatchObject({
        message: 'Vorgang 1: place ist keine Stelle im Postausgang.',
      })
    }
  })

  it('takes the device from the transmission, not from an operation in it', async () => {
    const queued = {
      ...operation({ entity: 'notes', patches: [{ field: 'text', to: 'Sicherung prüfen' }] }),
      deviceId: 'somebody-else',
    }

    await push(olga(), [queued], 'olgas-phone').expect(201)

    const [note] = await database.forTenant(
      { tenantId: north.id, userId: 'olga', reason: 'probe' },
      (tx) => tx.select().from(notes),
    )

    expect(note?.deviceId).toBe('olgas-phone')
  })

  it('sends under the device of the session and refuses a transmission that names another, before anything is written', async () => {
    const noteId = newId<'note'>()
    const queued = operation({
      entity: 'notes',
      recordId: noteId,
      patches: [{ field: 'text', to: 'Zähler ablesen' }],
    })

    const refused = await push(on(olga(), 'olgas-phone'), [queued], 'lenas-phone').expect(400)

    expect((refused.body as { message: string }).message).toBe(
      'Die Übertragung nennt ein anderes Gerät als die Anmeldung. Bitte gleich noch einmal abgleichen.',
    )
    expect((await admin.query('select id from sync_operations')).rows).toEqual([])

    // The same outbox under the device of the session lands, and under it.
    await push(on(olga(), 'olgas-phone'), [queued], 'olgas-phone').expect(201)

    const [note] = await database.forTenant(
      { tenantId: north.id, userId: 'olga', reason: 'probe' },
      (tx) => tx.select().from(notes),
    )

    expect(note).toMatchObject({ id: noteId, deviceId: 'olgas-phone' })
    expect((await admin.query('select device_id from sync_operations')).rows).toEqual([
      { device_id: 'olgas-phone' },
    ])
  })

  it('refuses the changes of another account than the one signed in, before anything is written', async () => {
    const queued = operation({
      entity: 'notes',
      recordId: newId<'note'>(),
      patches: [{ field: 'text', to: 'Von Lena geschrieben' }],
    })

    // A client that went on running for Lena sends while Olga is signed in.
    const refused = await push(olga(), [queued], 'probe-phone', app, 'lena').expect(409)

    expect((refused.body as { message: string }).message).toContain('anderen Konto')
    expect((refused.body as { code: string }).code).toBe(otherAccountSignedIn)
    expect((await admin.query('select id from sync_operations')).rows).toEqual([])

    // Olga's own, and a client that names no account, go through.
    await push(olga(), [queued], 'probe-phone', app, 'olga').expect(201)
  })

  it('refuses an entity the application does not sync, names the operation and writes nothing', async () => {
    const crate = operation({ entity: 'crates', patches: [{ field: 'label', to: 'Kiste' }] })
    const answer = await push(olga(), [
      operation({ entity: 'notes', patches: [{ field: 'text', to: 'Davor' }] }),
      crate,
    ]).expect(400)

    expect(answer.body).toMatchObject({
      message: 'Diese Art von Datensatz wird nicht abgeglichen: crates',
      operationId: crate.id,
    })
    expect(
      await database.forTenant({ tenantId: north.id, userId: 'olga', reason: 'probe' }, (tx) =>
        tx.select().from(notes),
      ),
    ).toEqual([])
  })

  it('refuses an operation whose right the person lacks, in the words of the application', async () => {
    const letter = operation({ entity: 'letters', patches: [{ field: 'subject', to: 'Angebot' }] })
    const answer = await push(olga(), [letter]).expect(400)

    expect(answer.body).toMatchObject({
      message: words.missingPermission('letters.write'),
      operationId: letter.id,
    })
  })

  it('asks for the right to what an operation does, not only to what it touches', async () => {
    const { shelfId, noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    const other = newId<'shelf'>()

    await push(lena(), [
      operation({ entity: 'shelves', recordId: other, patches: [{ field: 'label', to: 'Boden' }] }),
    ]).expect(201)

    const moving = operation({
      entity: 'notes',
      recordId: noteId,
      kind: 'update',
      patches: [{ field: 'shelfId', from: shelfId, to: other }],
    })

    // Writing the text of the note is olga's; moving it to another shelf is not.
    const refused = await push(olga(), [moving]).expect(400)

    expect(refused.body).toMatchObject({
      message: words.missingPermission('shelves.write'),
      operationId: moving.id,
    })

    const moved = await push(lena(), [{ ...moving, id: newId<'operation'>() }]).expect(201)

    expect((moved.body as { receipts: { outcome: string }[] }).receipts[0]?.outcome).toBe('applied')
  })

  it('is refused to whoever may not send at all, before anything is read', async () => {
    await push(gustav(), [
      operation({ entity: 'notes', patches: [{ field: 'text', to: 'Heimlich' }] }),
    ]).expect(403)
    await request(app.getHttpServer())
      .post('/sync')
      .send({ deviceId: 'probe-phone', operations: [] })
      .expect(401)
  })

  /**
   * The outbox is read by its route, after the guards, and so for nobody
   * they turn away: not as JSON, and not at all. What is no JSON is answered
   * with 401 without a session and with what is wrong with it only with one;
   * and four megabytes announced and ten bytes sent are answered at once,
   * where reading them would wait for the rest.
   */
  it('is read only for whoever may send: without a session it is turned away unread', async () => {
    const noJson = '{"deviceId": nicht'

    await request(app.getHttpServer())
      .post('/sync')
      .set('Content-Type', 'application/json')
      .send(noJson)
      .expect(401)

    const announced = await sentByHand(
      app.getHttpServer(),
      '/sync',
      { 'content-type': 'application/json', 'content-length': String(4 * 1024 * 1024) },
      ['{"deviceId"'],
      false,
    )

    expect(announced?.status).toBe(401)

    const read = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .set('Content-Type', 'application/json')
      .send(noJson)
      .expect(400)

    expect(read.body).toMatchObject({ message: 'Die Anfrage ist kein gültiges JSON.' })
  })

  it('takes a transmission up to a limit of its own, far above that of a form, and not past it', async () => {
    // Twice what every other route reads, beside an empty list of operations.
    const large = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .send({ deviceId: 'probe-phone', operations: [], padding: 'x'.repeat(200 * 1024) })
      .expect(201)

    expect(large.body).toEqual({ receipts: [] })

    const tooLarge = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .send({
        deviceId: 'probe-phone',
        operations: [],
        padding: 'x'.repeat(largestTransmissionBytes),
      })
      .expect(413)

    expect(tooLarge.body).toMatchObject({
      message: 'Eine Übertragung des Postausgangs darf höchstens 8 MB groß sein.',
    })
  })

  /**
   * Eight megabytes of the smallest operations were tens of thousands, each a
   * row, a receipt and a line in the log, in one transaction that holds the
   * counter of the tenant. The number is bounded on its own, before a single
   * operation is read.
   */
  it('takes a text up to its length, and a longer one where the application names its field', async () => {
    const label = (to: string) =>
      operation({ entity: 'shelves', patches: [{ field: 'label', to }] })
    const note = (to: string) => operation({ entity: 'notes', patches: [{ field: 'text', to }] })
    const tooLong = label('x'.repeat(longestSyncText + 1))
    const refused = await push(lena(), [note('Davor'), tooLong]).expect(400)

    expect(refused.body).toMatchObject({
      message: 'Der Text im Feld label ist länger als 100.000 Zeichen und wird nicht abgeglichen.',
      operationId: tooLong.id,
    })

    const longNote = note('y'.repeat(2 * longestSyncText + 1))

    expect((await push(lena(), [longNote]).expect(400)).body).toMatchObject({
      operationId: longNote.id,
    })
    expect(
      await database.forTenant({ tenantId: north.id, userId: 'lena', reason: 'probe' }, (tx) =>
        tx.select().from(notes),
      ),
    ).toEqual([])

    await push(lena(), [label('x'.repeat(longestSyncText))]).expect(201)
    await push(lena(), [note('y'.repeat(2 * longestSyncText))]).expect(201)
  })

  it('takes no more operations in one transmission than its limit', async () => {
    const tooMany = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .send({
        deviceId: 'probe-phone',
        operations: Array.from({ length: mostOperationsPerTransmission + 1 }, () => ({})),
      })
      .expect(413)

    expect(tooMany.body).toMatchObject({
      message: 'Eine Übertragung des Postausgangs darf höchstens 2000 Vorgänge enthalten.',
    })
  })

  it('takes the outbox a parser in front of the route has read already, as the test of an application may build it', async () => {
    const parsedInFront = await instanceWith(probeSyncRoutes(sync, answerFor), {
      parserInFront: true,
    })

    try {
      const answer = await push(
        olga(),
        [operation({ entity: 'notes', patches: [{ field: 'text', to: 'Zähler ablesen' }] })],
        'probe-phone',
        parsedInFront,
      ).expect(201)

      expect((answer.body as { receipts: { outcome: string }[] }).receipts).toMatchObject([
        { outcome: 'applied' },
      ])
    } finally {
      await parsedInFront.close()
    }
  })

  it('refuses what is not an outbox, with what is wrong with it', async () => {
    expect((await push(olga(), [], '').expect(400)).body).toMatchObject({
      message: 'Es fehlt die Geräte-Kennung.',
    })

    const noList = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .send({ deviceId: 'probe-phone' })
      .expect(400)

    expect(noList.body).toMatchObject({ message: 'Es fehlt die Liste der Vorgänge.' })

    const merge = { ...operation({ entity: 'notes' }), kind: 'merge' }
    const unknownKind = await request(app.getHttpServer())
      .post('/sync')
      .set(testIdentityHeader, olga())
      .send({ deviceId: 'probe-phone', operations: [merge] })
      .expect(400)

    expect(unknownKind.body).toMatchObject({ message: 'Vorgang 1: unbekannte Art merge.' })
  })

  /**
   * Notes to make, then a change of a note the test holds: the transmission
   * waits at its last operation with everything before it taken, so what its
   * session holds then is all it took.
   */
  async function heldAtTheEnd(count: number, text: string) {
    const { noteId } = await shelfWithNote('Dachboden', text)
    const before = Array.from({ length: count }, (_, index) =>
      operation({ entity: 'notes', patches: [{ field: 'text', to: `${text} ${String(index)}` }] }),
    )
    const last = operation({
      entity: 'notes',
      recordId: noteId,
      kind: 'update',
      patches: [{ field: 'text', from: text, to: `${text}, erledigt` }],
    })
    const holder = await admin.connect()

    await holder.query('begin')
    await holder.query('select id from notes where id = $1 for update', [noteId])

    return { before, operations: [...before, last], holder }
  }

  /** Sent at once, for a test that waits for it while it runs. */
  function sending(operations: Parameters<typeof push>[1]) {
    return push(olga(), operations).then((answer) => answer)
  }

  /** Until `sessions` wait for a lock, failing with the answer of one that ended first. */
  async function waiting(sessions: number, ...sent: Promise<{ status: number; body: unknown }>[]) {
    await Promise.race([
      standingInLine(admin, sessions),
      ...sent.map((one) =>
        one.then((answer) => {
          throw new Error(
            `A transmission ended before it waited: ${String(answer.status)} ${JSON.stringify(answer.body)}`,
          )
        }),
      ),
    ])
  }

  function reasonFor(answer: { body: unknown }, operationId: string): string | null | undefined {
    return (
      answer.body as { receipts: { operationId: string; reason: string | null }[] }
    ).receipts.find((receipt) => receipt.operationId.toLowerCase() === operationId.toLowerCase())
      ?.reason
  }

  it('lets transmissions of the same tenant and operation wait for each other when one names them in capitals (GHSA-9f85-85g8-g7w3)', async () => {
    // A large one held at its end, which holds its tenant alone; a small one
    // names the tenant in capitals and sends one of its operations again.
    {
      const large = await heldAtTheEnd(lockedOneByOne + 5, 'Mandant groß')
      const again = large.before[0]

      try {
        const sentLarge = sending(large.operations)

        await waiting(1, sentLarge)

        const sentSmall = push(
          olga(north.id.toUpperCase() as TenantId),
          again === undefined ? [] : [again],
        ).then((answer) => answer)

        await waiting(2, sentLarge, sentSmall)
        await large.holder.query('commit')

        expect((await sentLarge).status).toBe(201)

        const small = await sentSmall

        expect(small.status).toBe(201)
        expect(reasonFor(small, again?.id ?? '')).toBe('already_seen')
      } finally {
        await large.holder.query('rollback')
        large.holder.release()
      }
    }

    // Two small ones, the second with the id of the operation in capitals.
    {
      const small = await heldAtTheEnd(0, 'Vorgang groß')
      const [only] = small.operations

      try {
        const first = sending(small.operations)

        await waiting(1, first)

        const second = sending(only === undefined ? [] : [{ ...only, id: only.id.toUpperCase() }])

        await waiting(2, first, second)
        await small.holder.query('commit')

        expect((await first).status).toBe(201)

        const again = await second

        expect(again.status).toBe(201)
        expect(reasonFor(again, only?.id ?? '')).toBe('already_seen')
      } finally {
        await small.holder.query('rollback')
        small.holder.release()
      }
    }
  })

  it('takes one lock for a large transmission, however many operations it carries, and one more than its operations for a small one (GHSA-9f85-85g8-g7w3)', async () => {
    const held = async (count: number) => {
      const { operations, holder } = await heldAtTheEnd(count, `Sicherung ${String(count)}`)

      try {
        const sent = sending(operations)

        await waiting(1, sent)

        const { rows } = await admin.query<{ locks: number }>(
          `select count(*)::int as locks from pg_locks
            where locktype = 'advisory' and granted and pid = (
              select pid from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock' limit 1)`,
        )

        await holder.query('commit')
        expect((await sent).status).toBe(201)

        return { operations: operations.length, locks: rows[0]?.locks }
      } finally {
        await holder.query('rollback')
        holder.release()
      }
    }

    expect(await held(lockedOneByOne + 10)).toEqual({ operations: lockedOneByOne + 11, locks: 1 })
    expect(await held(3)).toEqual({ operations: 4, locks: 5 })
  })

  it('lets a large transmission and a small one with the same operation wait for each other, in either order (GHSA-9f85-85g8-g7w3)', async () => {
    // The large one first, held at its end; the small one sends one of its
    // operations again.
    {
      const large = await heldAtTheEnd(lockedOneByOne + 5, 'Groß zuerst')
      const again = large.before[0]

      try {
        const sentLarge = sending(large.operations)

        await waiting(1, sentLarge)

        const sentSmall = sending(again === undefined ? [] : [again])

        await waiting(2, sentLarge, sentSmall)
        await large.holder.query('commit')

        expect((await sentLarge).status).toBe(201)

        const small = await sentSmall

        expect(small.status).toBe(201)
        expect(reasonFor(small, again?.id ?? '')).toBe('already_seen')
      } finally {
        await large.holder.query('rollback')
        large.holder.release()
      }
    }

    // The small one first, held at its end; the large one carries one of its
    // operations.
    {
      const small = await heldAtTheEnd(2, 'Klein zuerst')
      const again = small.before[0]
      const others = Array.from({ length: lockedOneByOne + 5 }, (_, index) =>
        operation({
          entity: 'notes',
          patches: [{ field: 'text', to: `Groß danach ${String(index)}` }],
        }),
      )

      try {
        const sentSmall = sending(small.operations)

        await waiting(1, sentSmall)

        const sentLarge = sending(again === undefined ? others : [again, ...others])

        await waiting(2, sentSmall, sentLarge)
        await small.holder.query('commit')

        expect((await sentSmall).status).toBe(201)

        const large = await sentLarge

        expect(large.status).toBe(201)
        expect(reasonFor(large, again?.id ?? '')).toBe('already_seen')
      } finally {
        await small.holder.query('rollback')
        small.holder.release()
      }
    }
  })

  /**
   * A device that lost the answer sends its queue again, and the first
   * transmission may still be at work when the second arrives. The receipt
   * that makes a second transmission harmless is written at the end of the
   * first, so the second found none, applied the operation again and then
   * failed on that receipt: the device was told its transmission was refused
   * over an operation the server had taken.
   *
   * The note is held until one transmission waits to write it and the other
   * waits for the first. Sent off together and left to chance, one is through
   * before the other asks, and nothing is ever at stake.
   */
  it('takes an operation once when its transmission arrives twice at the same moment', async () => {
    const { noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    const reworded = operation({
      entity: 'notes',
      recordId: noteId,
      kind: 'update',
      patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
    })
    const holder = await admin.connect()

    try {
      await holder.query('begin')
      await holder.query('select id from notes where id = $1 for update', [noteId])

      const both = Promise.all([push(olga(), [reworded]), push(olga(), [reworded])])

      await standingInLine(admin, 2)
      await holder.query('commit')

      const answers = await both

      expect(answers.map((answer) => answer.status)).toEqual([201, 201])
      expect(
        answers
          .flatMap((answer) => (answer.body as { receipts: { reason: string | null }[] }).receipts)
          .map((receipt) => receipt.reason)
          .sort(),
      ).toEqual(['already_seen', null].sort())
    } finally {
      await holder.query('rollback')
      holder.release()
    }

    const [note] = await database.forTenant(
      { tenantId: north.id, userId: 'olga', reason: 'probe' },
      (tx) =>
        tx
          .select()
          .from(notes)
          .where(eq(notes.id, noteId as never)),
    )

    // Written once: the text is the new one, and the version moved by one.
    expect(note).toMatchObject({ text: 'Zähler abgelesen', version: 2 })
  })

  it('answers a mistake only the client can make with its sentence, naming the operation', async () => {
    const empty = operation({ entity: 'notes', patches: [{ field: 'text', to: '   ' }] })
    const answer = await push(olga(), [empty]).expect(400)

    expect(answer.body).toMatchObject({
      message: 'Eine Notiz braucht einen Text.',
      operationId: empty.id,
    })
  })

  it('answers a refusal of the database in the words of the application, naming the operation', async () => {
    const nowhere = operation({
      entity: 'notes',
      patches: [
        { field: 'text', to: 'Auf welchem Regal?' },
        { field: 'shelfId', to: newId<'shelf'>() },
      ],
    })
    const answer = await push(olga(), [nowhere]).expect(409)

    expect(answer.body).toMatchObject({
      message: 'Dieses Regal gibt es nicht.',
      operationId: nowhere.id,
    })
  })

  it('answers a NUL in a text as a mistake of the client, naming the operation (opengewerk#1143)', async () => {
    // PostgreSQL holds a NUL in no text: in a text column it refuses one with
    // 22021, in a value of JSON with 22P05.
    const inText = operation({
      entity: 'notes',
      patches: [{ field: 'text', to: 'Zähler\u0000stand' }],
    })
    const inJson = operation({
      entity: 'notes',
      patches: [
        { field: 'text', to: 'Zählerstand' },
        { field: 'details', to: '{"room": "Keller\\u0000"}' },
      ],
    })

    for (const sent of [inText, inJson]) {
      const answer = await push(olga(), [sent]).expect(400)

      expect(answer.body).toMatchObject({
        message: 'Die Angaben passen nicht zum Datenmodell.',
        operationId: sent.id,
      })
    }
  })

  it('names no operation over a failure of its own, and says its cause in the log (opengewerk#1105)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const answer = await push(olga(), [
      operation({ entity: 'notes', patches: [{ field: 'text', to: 'Platte voll' }] }),
    ]).expect(500)

    expect(answer.body).not.toHaveProperty('operationId')
    expect(logged).toHaveBeenCalledWith(
      'Eine Übertragung ließ sich nicht anwenden.',
      expect.objectContaining({ message: 'Kein Platz mehr auf dem Datenträger.' }),
    )
  })

  it('names no operation over a transmission the database broke off, so that the device keeps it for its next round (opengewerk#1132)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const answer = await push(olga(), [
      operation({ entity: 'notes', patches: [{ field: 'text', to: 'Ring' }] }),
    ]).expect(503)

    expect(answer.body).not.toHaveProperty('operationId')
  })
})

describe('whoever sent a transmission, read before its transaction', () => {
  /** The sender as this sync is told it: with the name of the account, which lives on the instance. */
  type Named = FoundIdentity<ProbeSyncIdentity> & { readonly name: string }

  /**
   * Who was read for which operations, in the order the transmissions
   * arrived, and how many transactions of the application stood open
   * meanwhile.
   */
  const read: { userId: string; entities: string[]; openTransactions: number }[] = []

  /** A sync whose seals carry the name of the account that sent them, and seal their letter. */
  const sealing = serverSync<Named>({
    rules: probeSyncRules,
    tables: syncTables({ shelves, notes, letters, letterLines, letterSeals }),
    complete: ({ operation, values, sender }) =>
      operation.entity === 'letter_seals' ? { ...values, sealedBy: sender.name } : values,
    afterWrite: async ({ tx, operation, values }) => {
      if (operation.entity === 'letter_seals') {
        await tx
          .update(letters)
          .set({ status: 'sealed' })
          .where(eq(letters.id, values['letterId'] as never))
      }
    },
  })

  let named: INestApplication

  beforeAll(async () => {
    named = await instanceWith<Named>({
      sync: sealing,
      permissionFor: probePermissionFor,
      answerFor,
      async senderOf(identity, operations) {
        // A transaction of the transmission already open would wait here, on
        // a connection of its own, for this one.
        const open = await database.forInstance((tx) =>
          tx.execute(sql`
            select count(*)::int as open from pg_stat_activity
             where usename = current_user
               and state like 'idle in transaction%'
               and pid <> pg_backend_pid()`),
        )

        read.push({
          userId: identity.userId,
          entities: operations.map((operation) => operation.entity),
          openTransactions: Number((open.rows[0] as { open: number } | undefined)?.open),
        })

        // On the instance, the way accounts are read, and never inside a tenant.
        const account = (await accountsOf(database, [identity.userId], identity.userId)).get(
          identity.userId,
        )

        if (!account) {
          throw new ConflictException('Dieses Konto gibt es nicht mehr.')
        }

        return { ...identity, name: account.name }
      },
    })
  })

  beforeEach(async () => {
    read.length = 0
    await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
      'lena',
      'Lena Leitung',
      'lena@example.de',
    ])
  })

  afterAll(async () => {
    await named.close()
  })

  /** A letter and a seal on it, as a device sends them in one transmission. */
  function letterWithSeal() {
    const letterId = newId<'letter'>()

    return {
      letterId,
      operations: [
        operation({
          entity: 'letters',
          recordId: letterId,
          patches: [{ field: 'subject', to: 'Angebot' }],
        }),
        operation({ entity: 'letter_seals', patches: [{ field: 'letterId', to: letterId }] }),
      ],
    }
  }

  it('is read once per transmission with its operations, before its transaction, and the sync is told it', async () => {
    const { letterId, operations } = letterWithSeal()

    await push(lena(), operations, 'probe-phone', named).expect(201)

    expect(read).toEqual([
      { userId: 'lena', entities: ['letters', 'letter_seals'], openTransactions: 0 },
    ])

    const seals = await database.forTenant(
      { tenantId: north.id, userId: 'lena', reason: 'probe' },
      (tx) => tx.select().from(letterSeals),
    )
    const [letter] = await database.forTenant(
      { tenantId: north.id, userId: 'lena', reason: 'probe' },
      (tx) => tx.select().from(letters).where(eq(letters.id, letterId)),
    )

    expect(seals.map((seal) => seal.sealedBy)).toEqual(['Lena Leitung'])
    expect(letter?.status).toBe('sealed')
  })

  it('is not read for a transmission refused over a right', async () => {
    // Olga writes notes and no letters.
    await push(olga(), letterWithSeal().operations, 'probe-phone', named).expect(400)

    expect(read).toEqual([])
  })

  it('refuses the transmission with what it throws, before anything is written', async () => {
    await admin.query("delete from auth_users where id = 'lena'")

    const answer = await push(lena(), letterWithSeal().operations, 'probe-phone', named).expect(409)

    expect(answer.body).toMatchObject({ message: 'Dieses Konto gibt es nicht mehr.' })
    // Not about an operation, so it names none.
    expect(answer.body).not.toHaveProperty('operationId')
    expect(
      await database.forTenant({ tenantId: north.id, userId: 'lena', reason: 'probe' }, (tx) =>
        tx.select().from(letters),
      ),
    ).toEqual([])
  })
})

describe('taking what has changed', () => {
  it('is refused to a tab asking for another account than the one signed in', async () => {
    await shelfWithNote('Keller', 'Zähler ablesen')

    const refused = await pull(olga()).set('X-Account', 'lena').expect(409)

    expect((refused.body as { code: string }).code).toBe(otherAccountSignedIn)
    expect(refused.body).not.toHaveProperty('changes')

    // Olga's own, and a tab that names no account, are answered.
    await pull(olga()).set('X-Account', 'olga').expect(200)
    await pull(olga()).expect(200)
  })

  it('hands a device every change since its cursor, with where to go on from', async () => {
    const { shelfId, noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    const answer = await pull(lena()).expect(200)
    const body = answer.body as {
      changes: PulledChange[]
      cursor: number
      hasMore: boolean
      narrowed: Record<string, string>
    }

    expect(rowsOf(body, 'shelves').map((row) => row['id'])).toEqual([shelfId])
    expect(rowsOf(body, 'notes').map((row) => row['id'])).toEqual([noteId])
    expect(body.hasMore).toBe(false)
    expect(body.cursor).toBeGreaterThan(0)
    expect(body.narrowed).toEqual({ letters: 'all', letter_lines: 'all', notes: 'all' })

    const later = (await pull(lena(), `since=${String(body.cursor)}`).expect(200)).body as {
      changes: PulledChange[]
      cursor: number
    }

    expect(later.changes.flatMap((change) => change.rows)).toEqual([])
    expect(later.cursor).toBe(body.cursor)
  })

  it('hands a device no stamp of the last change: not when, not who, not from which device', async () => {
    const { shelfId, noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    const body = (await pull(lena()).expect(200)).body as { changes: PulledChange[] }
    const rows = body.changes.flatMap((change) => change.rows)

    expect(rows.map((row) => row['id']).sort()).toEqual([shelfId, noteId].sort())

    for (const row of rows) {
      expect(Object.keys(row).filter((field) => stampFields.includes(field))).toEqual([])
      // What a device sends a change against and asks for more by.
      expect(row['version']).toBe(1)
      expect(row['changeSequence']).toEqual(expect.any(Number))
    }

    // Written all the same, on the row, for the change log of the tenant.
    const [stored] = await database.forTenant(
      { tenantId: north.id, userId: 'lena', reason: 'probe' },
      (tx) =>
        tx
          .select()
          .from(notes)
          .where(eq(notes.id, noteId as never)),
    )

    expect(stored).toMatchObject({ updatedBy: 'lena', deviceId: 'probe-phone' })
    expect(stored?.updatedAt).toBeInstanceOf(Date)
  })

  it('refuses a cursor that is not a whole number from zero', async () => {
    for (const since of ['-1', 'abc', '1.5']) {
      const answer = await pull(lena(), `since=${since}`).expect(400)

      expect(answer.body).toMatchObject({ message: 'Der Stand muss eine Zahl ab null sein.' })
    }
  })

  it('is refused to whoever may not take what has changed', async () => {
    await pull(as(north.id, 'niemand', syncRights.write)).expect(403)
  })

  it('narrows by who asks, and names what it narrowed to', async () => {
    const letterId = newId<'letter'>()

    await push(lena(), [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
    ]).expect(201)

    const writer = (await pull(lena()).expect(200)).body as {
      changes: PulledChange[]
      narrowed: Record<string, string>
    }
    const reader = (await pull(gustav()).expect(200)).body as {
      changes: PulledChange[]
      narrowed: Record<string, string>
    }

    expect(rowsOf(writer, 'letters').map((row) => row['id'])).toEqual([letterId])
    expect(writer.narrowed['letters']).toBe('all')
    expect(rowsOf(reader, 'letters')).toEqual([])
    expect(reader.narrowed['letters']).toBe('none')
  })

  it('narrows by what the device asks for, with a fingerprint that follows the set', async () => {
    const cellar = await shelfWithNote('Keller', 'Zähler ablesen')
    const attic = await shelfWithNote('Boden', 'Dachfenster schließen')

    await close(attic.shelfId)

    const open = (await pull(olga(), 'since=0&shelves=open').expect(200)).body as {
      changes: PulledChange[]
      narrowed: Record<string, string>
    }

    expect(rowsOf(open, 'notes').map((row) => row['id'])).toEqual([cellar.noteId])
    expect(open.narrowed['notes']).toBe(`shelves:${fingerprintOf([cellar.shelfId])}`)

    // The last open shelf closes, and the set the device holds is another one.
    await close(cellar.shelfId)

    const none = (await pull(olga(), 'since=0&shelves=open').expect(200)).body as {
      changes: PulledChange[]
      narrowed: Record<string, string>
    }

    expect(rowsOf(none, 'notes')).toEqual([])
    expect(none.narrowed['notes']).toBe(`shelves:${fingerprintOf([])}`)
    expect(none.narrowed['notes']).not.toBe(open.narrowed['notes'])

    // A device that asks for everything gets everything.
    const all = (await pull(olga()).expect(200)).body as { changes: PulledChange[] }

    expect(rowsOf(all, 'notes')).toHaveLength(2)
  })

  it('hands every row as the application answers it, in the transaction of the pull', async () => {
    await shelfWithNote('Keller', 'Zähler ablesen')

    const body = (await pull(olga()).expect(200)).body as { changes: PulledChange[] }

    expect(rowsOf(body, 'notes')[0]).toMatchObject({ text: 'Zähler ablesen', shelfLabel: 'Keller' })
    expect(rowsOf(body, 'shelves')[0]).not.toHaveProperty('shelfLabel')
  })

  it('hands a tenant nothing of the tenant next door', async () => {
    await shelfWithNote('Keller', 'Zähler ablesen', north.id)

    const body = (await pull(lena(south.id)).expect(200)).body as { changes: PulledChange[] }

    expect(body.changes.flatMap((change) => change.rows)).toEqual([])
  })

  it('hands every device everything and names nothing for an application without a scope', async () => {
    const letterId = newId<'letter'>()

    await push(
      lena(),
      [
        operation({
          entity: 'letters',
          recordId: letterId,
          patches: [{ field: 'subject', to: 'Angebot' }],
        }),
      ],
      'probe-phone',
      withoutScope,
    ).expect(201)

    const body = (await pull(gustav(), 'since=0', withoutScope).expect(200)).body as {
      changes: PulledChange[]
      narrowed: Record<string, string>
    }

    expect(rowsOf(body, 'letters').map((row) => row['id'])).toEqual([letterId])
    expect(body.narrowed).toEqual({})
  })
})

/** The same somebody, in a session opened on one device. */
function on(who: string, deviceId: string): string {
  return JSON.stringify({ ...(JSON.parse(who) as Record<string, unknown>), deviceId })
}

function conflictsOf(who: string) {
  return request(app.getHttpServer()).get('/sync/conflicts').set(testIdentityHeader, who)
}

function resolveAs(who: string, id: string) {
  return request(app.getHttpServer())
    .post(`/sync/conflicts/${id}/resolve`)
    .set(testIdentityHeader, who)
}

/**
 * Lena corrects the label of a shelf from one of her devices: a conflict,
 * since a shelf changes with a connection only.
 */
async function relabelFrom(deviceId: string, shelfId: string, from: string, to: string) {
  const sent = await push(
    on(lena(), deviceId),
    [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        kind: 'update',
        patches: [{ field: 'label', from, to }],
      }),
    ],
    deviceId,
  ).expect(201)

  expect((sent.body as { receipts: { outcome: string }[] }).receipts).toMatchObject([
    { outcome: 'conflict' },
  ])
}

describe('the conflicts', () => {
  /**
   * A conflict is the device's whose change it was, and the person on it
   * decides (ADR 0005). Listed for everybody who may sync, it handed out the
   * values of records a device is no longer given since it holds only its
   * part of the tenant, and anybody could mark it decided
   * (GHSA-4jfj-cxqw-qgpj, opengewerk-haustechnik#31).
   */
  it('shows the values of a record only where the scope of a pull would hand it', async () => {
    const { noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    // The same application, for somebody whose device a pull hands no note.
    const notesAway = await instanceWith({
      ...probeSyncRoutes(sync, answerFor),
      scope: () => ({ narrow: (entity) => (entity === 'notes' ? sql`false` : undefined) }),
    })
    const lenasPhone = on(lena(), 'lenas-phone')

    try {
      await push(
        lenasPhone,
        [
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler abgelesen', to: 'Zähler fehlt' }],
          }),
        ],
        'lenas-phone',
      ).expect(201)

      type Listed = { recordId: string; found: Record<string, unknown> }[]
      const hidden = (
        await request(notesAway.getHttpServer())
          .get('/sync/conflicts')
          .set(testIdentityHeader, lenasPhone)
          .expect(200)
      ).body as Listed
      const shown = (await conflictsOf(lenasPhone).expect(200)).body as Listed

      expect(hidden.map((conflict) => [conflict.recordId, conflict.found])).toEqual([[noteId, {}]])
      expect(shown.map((conflict) => [conflict.recordId, conflict.found])).toEqual([
        [noteId, { text: 'Zähler ablesen' }],
      ])
    } finally {
      await notesAway.close()
    }
  })

  it('lists what a device has to decide and closes it once, for that device alone', async () => {
    const { shelfId } = await shelfWithNote('Keller', 'Zähler ablesen')

    // A shelf is corrected with a connection, not from a device.
    const sent = await push(
      on(lena(), 'lenas-phone'),
      [
        operation({
          entity: 'shelves',
          recordId: shelfId,
          kind: 'update',
          patches: [{ field: 'label', from: 'Keller', to: 'Dachboden' }],
        }),
      ],
      'lenas-phone',
    ).expect(201)

    expect(
      (sent.body as { receipts: { outcome: string; reason: string }[] }).receipts,
    ).toMatchObject([{ outcome: 'conflict', reason: 'online_only' }])

    const listed = (await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body as {
      id: string
      entity: string
      recordId: string
      reason: string
    }[]

    expect(listed).toMatchObject([{ entity: 'shelves', recordId: shelfId, reason: 'online_only' }])

    const id = listed[0]?.id ?? ''

    // Another device of the tenant neither sees it nor closes it, whoever is
    // on it: somebody else, the same person on a second device, or a session
    // that was never opened as a device.
    for (const elsewhere of [on(olga(), 'olgas-phone'), on(lena(), 'lenas-tablet'), olga()]) {
      expect((await conflictsOf(elsewhere).expect(200)).body).toEqual([])
      await resolveAs(elsewhere, id).expect(404)
    }

    // Not from the tenant next door either, which does not even learn it
    // exists, and not without the right to write.
    await resolveAs(on(olga(south.id), 'lenas-phone'), id).expect(404)
    await resolveAs(on(gustav(), 'lenas-phone'), id).expect(403)

    const resolved = await resolveAs(on(lena(), 'lenas-phone'), id).expect(201)

    expect(resolved.body).toEqual({ resolved: id })

    await resolveAs(on(lena(), 'lenas-phone'), id).expect(404)
    expect((await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body).toEqual([])
  })

  /**
   * One device passes from hand to hand. A conflict is therefore the person's
   * as well as the device's (opengewerk-haustechnik#360).
   */
  it('belongs to the person as well as the device: whoever comes next on it neither sees nor closes it, and the person sees it again', async () => {
    const { shelfId } = await shelfWithNote('Keller', 'Zähler ablesen')

    await relabelFrom('shared-tablet', shelfId, 'Keller', 'Dachboden')

    const [mine] = (await conflictsOf(on(lena(), 'shared-tablet')).expect(200)).body as {
      id: string
    }[]
    const id = mine?.id ?? ''

    expect(mine).toMatchObject({ recordId: shelfId, deviceId: 'shared-tablet', userId: 'lena' })

    // Olga on the same tablet after her neither gets the conflict nor closes it.
    expect((await conflictsOf(on(olga(), 'shared-tablet')).expect(200)).body).toEqual([])
    await resolveAs(on(olga(), 'shared-tablet'), id).expect(404)

    // Lena again on the tablet, signed in once more: hers, open, whole.
    expect((await conflictsOf(on(lena(), 'shared-tablet')).expect(200)).body).toMatchObject([
      { id, wanted: { label: 'Dachboden' }, seen: { label: 'Keller' }, found: { label: 'Keller' } },
    ])
    await resolveAs(on(lena(), 'shared-tablet'), id).expect(201)
  })

  it('comes without fields and values while the person no longer sees the record, and is closed all the same', async () => {
    const { shelfId } = await shelfWithNote('Geheim', 'Zähler ablesen')

    await relabelFrom('lenas-phone', shelfId, 'Geheim', 'Dachboden')
    await relabelFrom('lenas-phone', shelfId, 'Geheim', 'Speicher')

    // From now on the shelf is out of Lena's sight, as a record outside her
    // areas is in an application: a policy of the kind such an application
    // adds, asked under the row level security of the request.
    await admin.query(
      `create policy hidden_from_lena on shelves as restrictive for select
         using (label <> 'Geheim' or current_setting('app.user_id', true) <> 'lena')`,
    )

    try {
      // One more from the phone, which had seen the label before the shelf
      // went out of sight: the server finds nothing, the device's picture of
      // the shelf is in it all the same.
      await relabelFrom('lenas-phone', shelfId, 'Geheim', 'Keller')

      const listed = (await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body as {
        id: string
        fields: string[]
        wanted: Record<string, unknown>
        seen: Record<string, unknown>
        found: Record<string, unknown>
      }[]

      // That they are there, about what and why, and nothing of the shelf.
      expect(listed).toMatchObject([
        { entity: 'shelves', recordId: shelfId, reason: 'online_only' },
        { entity: 'shelves', recordId: shelfId, reason: 'online_only' },
        { entity: 'shelves', recordId: shelfId, reason: 'record_missing' },
      ])
      expect(
        listed.map(({ fields, wanted, seen, found }) => ({ fields, wanted, seen, found })),
      ).toEqual([
        { fields: [], wanted: {}, seen: {}, found: {} },
        { fields: [], wanted: {}, seen: {}, found: {} },
        { fields: [], wanted: {}, seen: {}, found: {} },
      ])

      await resolveAs(on(lena(), 'lenas-phone'), listed[0]?.id ?? '').expect(201)
    } finally {
      await admin.query('drop policy hidden_from_lena on shelves')
    }

    // In sight again, the two left open have their values back: what is shown
    // is asked when the list is, not when the conflict came, and what the
    // server holds is what the shelf holds now, also where the conflict found
    // nothing of it.
    expect((await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body).toMatchObject([
      { wanted: { label: 'Speicher' }, seen: { label: 'Geheim' }, found: { label: 'Geheim' } },
      { wanted: { label: 'Keller' }, seen: { label: 'Geheim' }, found: { label: 'Geheim' } },
    ])
  })

  it('keeps what the person put in where it holds no value of the server: a record made on the device and refused', async () => {
    const letterId = newId<'letter'>()

    await push(lena(), [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
    ]).expect(201)
    // Sent from the office meanwhile, so the letter takes no new line.
    await database.forTenant(
      { tenantId: north.id, userId: 'lena', reason: 'letters.write' },
      (tx) =>
        tx
          .update(letters)
          .set({ status: 'sent' })
          .where(eq(letters.id, letterId as never)),
    )

    const lineId = newId<'letter-line'>()

    await push(
      on(lena(), 'lenas-phone'),
      [
        operation({
          entity: 'letter_lines',
          recordId: lineId,
          patches: [
            { field: 'letterId', to: letterId },
            { field: 'quantity', to: 3 },
          ],
        }),
      ],
      'lenas-phone',
    ).expect(201)

    // The line is nowhere, so nobody sees it; what the conflict holds is what
    // Lena put in, and she gets it to write the line anew.
    expect((await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body).toMatchObject([
      { recordId: lineId, reason: 'record_is_fixed', wanted: { letterId, quantity: 3 } },
    ])
  })

  it('stays with the person who sent it from a desk, whatever device the transmission names', async () => {
    const { noteId } = await shelfWithNote('Keller', 'Zähler ablesen')
    const text = (to: string) =>
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to }],
      })

    await push(on(lena(), 'lenas-phone'), [text('Zähler abgelesen')], 'lenas-phone').expect(201)
    // Olga at a desk, whose session names no device, with a transmission that
    // names Lena's phone: the conflict is Olga's.
    await push(olga(), [text('Zähler fehlt')], 'lenas-phone').expect(201)

    expect((await conflictsOf(on(lena(), 'lenas-phone')).expect(200)).body).toEqual([])
    expect((await conflictsOf(on(olga(), 'lenas-phone')).expect(200)).body).toMatchObject([
      { recordId: noteId, userId: 'olga', wanted: { text: 'Zähler fehlt' } },
    ])
  })
})

describe('the routes of the sync, put together', () => {
  it('are refused for a catalogue without the rights of the sync', () => {
    expect(() =>
      syncParts({ access: { catalogue: probeCatalogue }, routes: probeSyncRoutes(sync) }),
    ).toThrow('The catalogue lacks the rights of the sync: sync.read, sync.write')
  })
})
