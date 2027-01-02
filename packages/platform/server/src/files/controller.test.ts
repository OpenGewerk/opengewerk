import 'reflect-metadata'

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { type AddressInfo, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type DynamicModule, type INestApplication, Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import {
  fileDamaged,
  fileNotChecked,
  largestFileBytes,
  type MemberIdentity,
  type TenantId,
} from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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
import { INSTANCE_SETTINGS } from '../instance/instance.controller.js'
import { InstanceSettingsCache } from '../instance/settings.js'
import { bodiesBusy, bodyReadLimits, bodyReads } from '../api/body-reads.js'
import {
  afterScanMs,
  fileParts,
  type InfectedFile,
  type InfectedFileHandler,
  infectedTelling,
  scanFailureLimits,
} from './controller.js'
import { scanSlotLimits, scanSlots } from './scan-slots.js'
import { type FileScanner, scannerWaitMs } from './scanner.js'
import { FileStore } from './store.js'
import { testHeicPhoto } from './test-pictures.js'
import type { UploadAllowance } from './upload-limits.js'

/**
 * The route the bytes of a file are stored through (#23), for an application
 * that is nobody's: the probe application, whose people store a file with the
 * right to write a note. What the route holds: the bytes are stored under
 * their hash with the type they show, once however often they come, never as
 * a picture because of a declared type alone; what does not match its hash,
 * is no byte stream, is empty or too large is refused; only whoever has the
 * right the application named stores one; and the store is shared while every
 * tenant reaches a file through a row of its own. And what an hour lets an
 * account and a tenant store, and the room the volume keeps free, on modules
 * of their own with small numbers.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Mandant Nord' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Mandant Süd' }

const people = {
  mia: { tenant: north.id, rights: ['notes.write'] },
  nina: { tenant: north.id, rights: ['notes.write'] },
  gero: { tenant: north.id, rights: ['members.read'] },
  susi: { tenant: south.id, rights: ['notes.write'] },
} as const satisfies Record<string, { tenant: TenantId; rights: readonly ProbeRight[] }>

type Person = keyof typeof people

/** The smallest PNG there is, one transparent pixel. */
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
const plan = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n')
const notes = Buffer.from('Zähler 1: 12345 kWh\n')

let foundation: ProbeFoundation
let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let limited: INestApplication
let limitedRoot: string
let full: INestApplication
let fullRoot: string

/**
 * Three files of the least size a file counts for fill an hour of an
 * account, five fill the hour of a tenant. The volume keeps nothing free.
 */
const smallAllowance: UploadAllowance = {
  accountBytesPerHour: 300_000,
  tenantBytesPerHour: 500_000,
  instanceBytesPerHour: 100_000_000,
  leastCountedBytes: 100_000,
  keptFreeBytes: 0,
  lastFreeBytes: 0,
  tenantMadeBytesPerHour: 0,
}

/** No volume has this much free, so nothing goes in. */
const noRoom: UploadAllowance = { ...smallAllowance, keptFreeBytes: Number.MAX_SAFE_INTEGER }

function hashOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function identityOf(person: Person): string {
  const { tenant, rights } = people[person]
  const identity: MemberIdentity<ProbeRight> = {
    userId: person,
    tenantId: tenant,
    roles: [],
    rights: [...rights],
  }

  return JSON.stringify(identity)
}

async function upload(
  bytes: Buffer,
  mediaType: string,
  person: Person = 'mia',
  expected = 200,
  to: INestApplication = app,
) {
  const answer = await request(to.getHttpServer())
    .put(`/files/${hashOf(bytes)}`)
    .set(testIdentityHeader, identityOf(person))
    .set('Content-Type', 'application/octet-stream')
    .set('X-Media-Type', mediaType)
    .send(bytes)
    .expect(expected)

  return answer.body as { sha256: string; sizeBytes: number; mediaType: string; message?: string }
}

/** Whether these bytes lie in the store under this directory. */
function kept(root: string, bytes: Buffer): boolean {
  const hash = hashOf(bytes)

  return existsSync(join(root, hash.slice(0, 2), hash.slice(2, 4), hash))
}

/** Whether a tenant has a row for these bytes. */
async function recorded(bytes: Buffer): Promise<boolean> {
  const { rows } = await admin.query('select 1 from files where sha256 = $1', [hashOf(bytes)])

  return rows.length > 0
}

async function started(
  store: FileStore,
  allowance?: UploadAllowance,
  settings?: InstanceSettingsCache,
  scanning?: { readonly scanner: FileScanner; readonly infected?: InfectedFileHandler },
) {
  const started = (
    await Test.createTestingModule({
      imports: [ProbeFilesModule.create(database, store, allowance, settings, scanning)],
    }).compile()
  ).createNestApplication()

  await started.listen(0, '127.0.0.1')

  return started
}

/**
 * The module of an application, as far as the file store goes: the route and
 * its store. Nothing reads the body in front of the route.
 */
@Module({})
class ProbeFilesModule {
  static create(
    database: Database,
    store: FileStore,
    allowance?: UploadAllowance,
    settings?: InstanceSettingsCache,
    scanning?: { readonly scanner: FileScanner; readonly infected?: InfectedFileHandler },
  ): DynamicModule {
    const parts = fileParts({
      access: probeAccess,
      upload: 'notes.write',
      store,
      ...(allowance ? { allowance } : {}),
      ...(scanning ?? {}),
    })

    return {
      module: ProbeFilesModule,
      controllers: parts.controllers,
      providers: [
        { provide: Database, useValue: database },
        ...(settings ? [{ provide: INSTANCE_SETTINGS, useValue: settings }] : []),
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
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
  storageRoot = mkdtempSync(join(tmpdir(), 'file-route-'))

  app = (
    await Test.createTestingModule({
      imports: [ProbeFilesModule.create(database, new FileStore(storageRoot))],
    }).compile()
  ).createNestApplication()
  // Listening, so that a test can send the head of a request and hold back
  // its body.
  await app.listen(0, '127.0.0.1')

  limitedRoot = mkdtempSync(join(tmpdir(), 'file-route-limited-'))
  limited = await started(new FileStore(limitedRoot), smallAllowance)
  fullRoot = mkdtempSync(join(tmpdir(), 'file-route-full-'))
  full = await started(new FileStore(fullRoot), noRoom)
}, 60_000)

afterAll(async () => {
  await full.close()
  await limited.close()
  await app.close()
  await database.close()
  await admin.end()
  foundation.remove()
  rmSync(storageRoot, { recursive: true, force: true })
  rmSync(limitedRoot, { recursive: true, force: true })
  rmSync(fullRoot, { recursive: true, force: true })
})

describe('the route of the file store', () => {
  it('is refused to an application whose catalogue lacks the right it names', () => {
    expect(() => fileParts({ access: probeAccess, upload: 'letters.write' as ProbeRight })).toThrow(
      'The catalogue lacks the right to store a file: letters.write',
    )
  })
})

describe('the bytes of a file', () => {
  it('are stored under their hash, with the type the bytes show', async () => {
    const stored = await upload(png, 'application/octet-stream')

    expect(stored).toEqual({
      sha256: hashOf(png),
      sizeBytes: png.byteLength,
      mediaType: 'image/png',
    })
  })

  it('are stored once, however often they are sent', async () => {
    await upload(plan, 'application/pdf')
    await upload(plan, 'application/pdf')

    const { rows } = await admin.query(
      'select count(*)::int as count from files where tenant_id = $1 and sha256 = $2',
      [north.id, hashOf(plan)],
    )

    expect(rows[0]).toEqual({ count: 1 })
  })

  it('are never recorded as a picture because of a declared type alone', async () => {
    const pretending = Buffer.from('<script>alert(1)</script>')

    expect((await upload(pretending, 'image/png')).mediaType).toBe('application/octet-stream')
    expect((await upload(notes, 'text/plain; charset=utf-8')).mediaType).toBe('text/plain')
  })

  it('are recorded as a HEIC photo when they are one, and never for the declared type', async () => {
    const page = Buffer.from('<!doctype html><title>Kein Foto</title>')

    expect((await upload(Buffer.from(testHeicPhoto), 'image/heic')).mediaType).toBe('image/heic')
    expect((await upload(page, 'image/heic')).mediaType).toBe('application/octet-stream')
    expect((await upload(page, 'image/heif')).mediaType).toBe('application/octet-stream')
  })

  it('are refused when they do not match the hash they were sent under', async () => {
    const answer = await request(app.getHttpServer())
      .put(`/files/${hashOf(plan)}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .send(notes)
      .expect(422)

    expect((answer.body as { message: string }).message).toMatch(/Prüfsumme/)
    // By which the device knows it from a file refused for good (opengewerk#1435).
    expect(answer.body).toMatchObject({ statusCode: 422, code: fileDamaged })
  })

  it('are refused when they wait for another account than the one signed in, and nothing is kept', async () => {
    const bytes = Buffer.from('ein Foto, das auf Anna wartet')
    const answer = await request(app.getHttpServer())
      .put(`/files/${hashOf(bytes)}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .set('X-Account', 'anna')
      .send(bytes)
      .expect(409)

    // Refused by the guard, as every route is (opengewerk#882).
    expect((answer.body as { message: string }).message).toMatch(/anderes Konto/)
    expect((answer.body as { code: string }).code).toBe('other_account')

    const { rows } = await admin.query(
      'select count(*)::int as count from files where sha256 = $1',
      [hashOf(bytes)],
    )

    expect(rows[0]).toEqual({ count: 0 })

    // Named for the one signed in, it goes.
    await request(app.getHttpServer())
      .put(`/files/${hashOf(bytes)}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .set('X-Account', 'mia')
      .send(bytes)
      .expect(200)
  })

  it('are refused under a name that is no hash', async () => {
    await request(app.getHttpServer())
      .put('/files/..%2F..%2Fetc%2Fpasswd')
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .send(notes)
      .expect(400)
  })

  it('are refused as anything but a byte stream, empty, or above the limit', async () => {
    await request(app.getHttpServer())
      .put(`/files/${hashOf(notes)}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'text/plain')
      .send(notes.toString())
      .expect(415)
    await request(app.getHttpServer())
      .put(`/files/${hashOf(Buffer.alloc(0))}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(0))
      .expect(400)

    const tooLarge = Buffer.alloc(largestFileBytes + 1, 1)
    // The sentence of the route and not the one of the parser in front of it.
    const answer = await request(app.getHttpServer())
      .put(`/files/${hashOf(tooLarge)}`)
      .set(testIdentityHeader, identityOf('mia'))
      .set('Content-Type', 'application/octet-stream')
      .send(tooLarge)
      .expect(413)

    expect((answer.body as { message: string }).message).toMatch(/größer als 25 MB/)
  })

  it('are stored only by whoever has the right the application named', async () => {
    await upload(notes, 'text/plain', 'gero', 403)
  })

  /**
   * A file may be 25 MB, and a parser in front of the route took all of it
   * into memory before a guard had asked who was sending: for a request
   * without a session, megabytes were read and then turned away
   * (opengewerk-haustechnik#31).
   *
   * So the head of a request announces 20 MB here and its body never comes.
   * A server that reads first waits for it; one that asks first answers.
   */
  it('are not waited for when nobody is signed in, or somebody without the right', async () => {
    const withoutItsBody = (identity: string | null) =>
      new Promise<number>((resolve, reject) => {
        const { port } = app.getHttpServer().address() as AddressInfo
        const sent = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'PUT',
            path: `/files/${hashOf(notes)}`,
            headers: {
              'content-type': 'application/octet-stream',
              'content-length': String(20 * 1024 * 1024),
              ...(identity === null ? {} : { [testIdentityHeader]: identity }),
            },
          },
          (answer) => {
            clearTimeout(waiting)
            answer.resume()
            sent.destroy()
            resolve(answer.statusCode ?? 0)
          },
        )
        const waiting = setTimeout(() => {
          sent.destroy()
          reject(new Error('The server waited for the body before it answered.'))
        }, 3000)

        // A connection cut after the answer is how this ends, not a failure.
        sent.on('error', () => undefined)
        sent.write(Buffer.alloc(1024))
      })

    expect(await withoutItsBody(null)).toBe(401)
    expect(await withoutItsBody(identityOf('gero'))).toBe(403)
  })

  it('lie in the store once, and every tenant reaches them through a row of its own', async () => {
    const shared = Buffer.from('Beide Mandanten legen dieselbe Datei ab.\n')

    await upload(shared, 'text/plain', 'mia')
    await upload(shared, 'text/plain', 'susi')

    const { rows } = await admin.query<{ tenant_id: string }>(
      'select tenant_id from files where sha256 = $1 order by tenant_id',
      [hashOf(shared)],
    )
    const hash = hashOf(shared)
    const onDisk = readdirSync(join(storageRoot, hash.slice(0, 2), hash.slice(2, 4)))

    expect(rows.map((row) => row.tenant_id)).toEqual([north.id, south.id].sort())
    expect(onDisk).toEqual([hash])
  })
})

/**
 * The virus scan before a file is stored (#340), with a scanner that finds
 * every file holding the word VIRUS and checks the rest.
 */
describe('a file the virus scanner looks at', () => {
  const heard: { userId: string; file: InfectedFile }[] = []
  let failing = false
  let hanging = false
  // Whether a file holding WACKELIG is one clamd fails on, or checks (#1286).
  let wobbly = true
  let scannedRoot: string
  let scanned: INestApplication

  const scanner: FileScanner = {
    switchedOn: true,
    scan: (bytes) => {
      const text = Buffer.from(bytes).toString('latin1')

      return Promise.resolve(
        text.includes('VIRUS')
          ? { state: 'infected', signature: 'Probe-Signatur' }
          : text.includes('WACKELIG')
            ? wobbly
              ? {
                  state: 'failed',
                  reason: 'Der Virenscanner meldete einen Fehler bei der Prüfung.',
                  reached: true,
                }
              : { state: 'clean' }
            : text.includes('ARCHIV')
              ? {
                  state: 'unscannable',
                  reason:
                    'Die Datei ist zu groß oder zu tief verschachtelt, um sie ganz zu prüfen.',
                }
              : text.includes('ZU GROSS')
                ? {
                    state: 'failed',
                    reason: 'Der Virenscanner ist gerade nicht zu erreichen.',
                    reached: false,
                  }
                : text.includes('KEIN PLATZ')
                  ? {
                      state: 'failed',
                      reason: 'Der Virenscanner meldete einen Fehler bei der Prüfung.',
                      reached: true,
                    }
                  : { state: 'clean' },
      )
    },
    available: () => Promise.resolve(true),
  }

  beforeAll(async () => {
    scannedRoot = mkdtempSync(join(tmpdir(), 'file-route-scanned-'))
    scanned = await started(new FileStore(scannedRoot), undefined, undefined, {
      scanner,
      infected: (identity, file) => {
        if (failing) {
          return Promise.reject(new Error('Der Bescheid ging nicht hinaus.'))
        }

        if (hanging) {
          return new Promise<void>(() => {})
        }

        heard.push({ userId: identity.userId, file })

        return Promise.resolve()
      },
    })
  })

  afterAll(async () => {
    await scanned.close()
    rmSync(scannedRoot, { recursive: true, force: true })
  })

  it('is refused with a finding, not stored, and the application hears of it once', async () => {
    const bytes = Buffer.from('Ein Anhang mit VIRUS darin')
    const answer = await upload(bytes, 'text/plain', 'mia', 422, scanned)

    expect(answer.message).toBe(
      'In der Datei hat der Virenscanner Schadsoftware gefunden (Probe-Signatur). Sie ist nicht gespeichert.',
    )
    expect(kept(scannedRoot, bytes)).toBe(false)
    expect(await recorded(bytes)).toBe(false)
    expect(heard).toEqual([
      {
        userId: 'mia',
        file: {
          sha256: hashOf(bytes),
          sizeBytes: bytes.byteLength,
          mediaType: expect.any(String) as string,
          signature: 'Probe-Signatur',
        },
      },
    ])
  })

  it('is refused all the same when the application cannot be told', async () => {
    failing = true

    try {
      const bytes = Buffer.from('Noch ein VIRUS')

      await upload(bytes, 'text/plain', 'mia', 422, scanned)
      expect(kept(scannedRoot, bytes)).toBe(false)
    } finally {
      failing = false
    }
  })

  it('is refused within its time when telling the finding does not end', async () => {
    const before = infectedTelling.ms

    hanging = true
    infectedTelling.ms = 200

    try {
      const bytes = Buffer.from('Ein VIRUS, dessen Bescheid hängt')

      await upload(bytes, 'text/plain', 'mia', 422, scanned)
      expect(kept(scannedRoot, bytes)).toBe(false)
    } finally {
      hanging = false
      infectedTelling.ms = before
    }
  })

  it('is refused with 507 when the room ran out while it was scanned, and counts nothing', async () => {
    let full = false
    let fills = true

    class FillingStore extends FileStore {
      override freeBytes(): Promise<number> {
        return Promise.resolve(full ? 0 : Number.MAX_SAFE_INTEGER)
      }
    }

    const filling: FileScanner = {
      switchedOn: true,
      scan() {
        full = fills

        return Promise.resolve({ state: 'clean' })
      },
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-filling-'))
    const small = await started(
      new FillingStore(root),
      { ...smallAllowance, keptFreeBytes: 1 },
      undefined,
      { scanner: filling },
    )

    try {
      // Three files fill the hour of an account here; four without room
      // leave it as it was.
      for (const index of [1, 2, 3, 4]) {
        full = false
        await upload(
          Buffer.from(`Kein Platz mehr ${String(index)}`),
          'text/plain',
          'nina',
          507,
          small,
        )
        expect(kept(root, Buffer.from(`Kein Platz mehr ${String(index)}`))).toBe(false)
      }

      fills = false
      full = false

      for (const index of [1, 2, 3]) {
        await upload(Buffer.from(`Wieder Platz ${String(index)}`), 'text/plain', 'nina', 200, small)
      }
    } finally {
      await small.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused for now when a scanner switched on says it checked nothing', async () => {
    const lazy: FileScanner = {
      switchedOn: true,
      scan: () => Promise.resolve({ state: 'unchecked', reason: 'Nicht geprüft.' }),
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-lazy-'))
    const lazyApp = await started(new FileStore(root), undefined, undefined, { scanner: lazy })

    try {
      const bytes = Buffer.from('Eine Datei, die niemand prüfte')

      await upload(bytes, 'text/plain', 'mia', 503, lazyApp)
      expect(kept(root, bytes)).toBe(false)
    } finally {
      await lazyApp.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused for now, and counts nothing, when the room cannot be asked again in time', async () => {
    let scanned = false

    class SlowStore extends FileStore {
      override freeBytes(): Promise<number> {
        return scanned ? new Promise<number>(() => {}) : Promise.resolve(Number.MAX_SAFE_INTEGER)
      }
    }

    const quick: FileScanner = {
      switchedOn: true,
      scan() {
        scanned = true

        return Promise.resolve({ state: 'clean' })
      },
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-slow-room-'))
    const slowRoom = await started(
      new SlowStore(root),
      { ...smallAllowance, keptFreeBytes: 1 },
      undefined,
      {
        scanner: quick,
      },
    )

    // The time for the place, the scan and the room is the wait for a place
    // and two constants: a wait below zero leaves a fraction of a second.
    scanSlots.limits = { ...scanSlotLimits, waitMs: 200 - scannerWaitMs - afterScanMs }

    try {
      for (const index of [1, 2, 3, 4]) {
        scanned = false

        const answer = await upload(
          Buffer.from(`Langsamer Platz ${String(index)}`),
          'text/plain',
          'nina',
          503,
          slowRoom,
        )

        expect(answer.message).toContain('nicht rechtzeitig prüfen')
        expect(kept(root, Buffer.from(`Langsamer Platz ${String(index)}`))).toBe(false)
      }
    } finally {
      scanSlots.limits = { ...scanSlotLimits }
      await slowRoom.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is not stored when the first look at the room took the time already', async () => {
    let looks = 0

    class SlowFirstStore extends FileStore {
      override async freeBytes(): Promise<number> {
        looks += 1

        // The look of `admit`, before the scan, is slow; the one after is not.
        if (looks % 2 === 1) {
          await new Promise((resolve) => setTimeout(resolve, 400))
        }

        return Number.MAX_SAFE_INTEGER
      }
    }

    const quick: FileScanner = {
      switchedOn: true,
      scan: () => Promise.resolve({ state: 'clean' }),
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-slow-first-'))
    const slowFirst = await started(
      new SlowFirstStore(root),
      { ...smallAllowance, keptFreeBytes: 1 },
      undefined,
      { scanner: quick },
    )

    // As in the test before: the time is the wait for a place and two constants.
    scanSlots.limits = { ...scanSlotLimits, waitMs: 200 - scannerWaitMs - afterScanMs }

    try {
      const bytes = Buffer.from('Langsamer erster Blick')
      const answer = await upload(bytes, 'text/plain', 'nina', 503, slowFirst)

      expect(answer.message).toContain('länger gedauert, als eine Anfrage dauern darf')
      expect(kept(root, bytes)).toBe(false)
    } finally {
      scanSlots.limits = { ...scanSlotLimits }
      await slowFirst.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('gives the scan what is left of the time after a slow first look at the room', async () => {
    const given: (number | undefined)[] = []

    class SlowFirstStore extends FileStore {
      looks = 0

      override async freeBytes(): Promise<number> {
        this.looks += 1

        if (this.looks === 1) {
          await new Promise((resolve) => setTimeout(resolve, 400))
        }

        return Number.MAX_SAFE_INTEGER
      }
    }

    const listening: FileScanner = {
      switchedOn: true,
      scan(_bytes, waitMs) {
        given.push(waitMs)

        return Promise.resolve({ state: 'clean' })
      },
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-left-'))
    const left = await started(
      new SlowFirstStore(root),
      { ...smallAllowance, keptFreeBytes: 1 },
      undefined,
      { scanner: listening },
    )

    // Five seconds in all for the place and the scan.
    scanSlots.limits = { ...scanSlotLimits, waitMs: 5_000 - scannerWaitMs }

    try {
      await upload(Buffer.from('Ein Scan mit dem Rest der Zeit'), 'text/plain', 'nina', 200, left)

      expect(given).toHaveLength(1)
      expect(given[0]).toBeGreaterThan(0)
      // What the slow first look took is not given to the scan again.
      // A little room, as a timer may fire a fraction of a millisecond early.
      expect(given[0]).toBeLessThanOrEqual(5_000 - 390)
    } finally {
      scanSlots.limits = { ...scanSlotLimits }
      await left.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is not stored without a scanner either when the first look at the room took the time', async () => {
    let looks = 0

    class SlowFirstStore extends FileStore {
      override async freeBytes(): Promise<number> {
        looks += 1

        // The look of `admit`, before the scan, is slow; the one after is not.
        if (looks % 2 === 1) {
          await new Promise((resolve) => setTimeout(resolve, 400))
        }

        return Number.MAX_SAFE_INTEGER
      }
    }

    const root = mkdtempSync(join(tmpdir(), 'file-route-unscanned-slow-first-'))
    const slowFirst = await started(
      new SlowFirstStore(root),
      { ...smallAllowance, keptFreeBytes: 1 },
      undefined,
      undefined,
    )

    // As in the test before: the time is the wait for a place and two constants.
    scanSlots.limits = { ...scanSlotLimits, waitMs: 200 - scannerWaitMs - afterScanMs }

    try {
      const bytes = Buffer.from('Langsamer erster Blick ohne Scanner')
      const answer = await upload(bytes, 'text/plain', 'nina', 503, slowFirst)

      expect(answer.message).toContain('länger gedauert, als eine Anfrage dauern darf')
      expect(kept(root, bytes)).toBe(false)
    } finally {
      scanSlots.limits = { ...scanSlotLimits }
      await slowFirst.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused for now when the scanner that is there could not check it', async () => {
    const bytes = Buffer.from('Eine Datei, ZU GROSS für den Scanner')
    const answer = await upload(bytes, 'text/plain', 'mia', 503, scanned)

    expect(answer.message).toContain('Der Virenscanner konnte die Datei nicht prüfen.')
    expect(kept(scannedRoot, bytes)).toBe(false)
    expect(await recorded(bytes)).toBe(false)
  })

  it('is refused for good, and nobody told, when the scanner cannot check it whole', async () => {
    const before = heard.length
    const bytes = Buffer.from('Ein ARCHIV, das sich zu weit entpackt')
    const answer = await upload(bytes, 'application/zip', 'mia', 422, scanned)

    expect(answer.message).toBe(
      'Die Datei ist zu groß oder zu tief verschachtelt, um sie ganz zu prüfen. Sie ist nicht gespeichert.',
    )
    expect(kept(scannedRoot, bytes)).toBe(false)
    expect(heard).toHaveLength(before)
  })

  it('counts nothing against the hour when the scanner could not check it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-limited-'))
    const small = await started(new FileStore(root), smallAllowance, undefined, { scanner })

    try {
      // Three files fill the hour of an account here; four the scanner
      // could not check leave it as it was.
      for (const index of [1, 2, 3, 4]) {
        await upload(Buffer.from(`ZU GROSS ${String(index)}`), 'text/plain', 'nina', 503, small)
      }

      for (const index of [1, 2, 3]) {
        await upload(Buffer.from(`Sauber ${String(index)}`), 'text/plain', 'nina', 200, small)
      }
    } finally {
      await small.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('is refused for now, and counts nothing, when no place on the scanner frees in time', async () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    let scanning = () => {}
    const inScan = new Promise<void>((resolve) => {
      scanning = resolve
    })
    const slow: FileScanner = {
      switchedOn: true,
      async scan() {
        scanning()
        await gate

        return { state: 'clean' }
      },
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-busy-'))
    const busy = await started(new FileStore(root), smallAllowance, undefined, { scanner: slow })

    scanSlots.limits = { ...scanSlotLimits, waitMs: 100 }

    try {
      const first = upload(Buffer.from('Die erste Datei'), 'text/plain', 'nina', 200, busy)

      await Promise.race([
        inScan,
        first.then(() => {
          throw new Error('The first upload ended before the scanner had it.')
        }),
      ])

      // Three files fill the hour of an account here: the second, third and
      // fourth find no place, and the hour is left as it was.
      for (const index of [2, 3, 4]) {
        const answer = await upload(
          Buffer.from(`Datei ${String(index)}`),
          'text/plain',
          'nina',
          503,
          busy,
        )

        expect(answer.message).toContain('Der Virenscanner prüft gerade andere Dateien.')
      }

      open()
      await first
      await upload(Buffer.from('Die zweite Datei'), 'text/plain', 'nina', 200, busy)
    } finally {
      open()
      scanSlots.limits = { ...scanSlotLimits }
      await busy.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the place of a file in the limits of reading while it waits on the scanner', async () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    let scanning = () => {}
    const inScan = new Promise<void>((resolve) => {
      scanning = resolve
    })
    const slow: FileScanner = {
      switchedOn: true,
      async scan() {
        scanning()
        await gate

        return { state: 'clean' }
      },
      available: () => Promise.resolve(true),
    }
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-slow-'))
    const waiting = await started(new FileStore(root), undefined, undefined, { scanner: slow })
    const before = bodyReads.limits

    bodyReads.limits = { ...before, accountBytes: 100 }

    try {
      const first = upload(Buffer.from('W'.repeat(60)), 'text/plain', 'nina', 200, waiting)

      // A first upload that ends before its scan fails here, not by hanging.
      await Promise.race([
        inScan,
        first.then(() => {
          throw new Error('The first upload ended before the scanner had it.')
        }),
      ])

      // The first still waits on the scanner and holds its 60 bytes: a second
      // of 60 would be more than the account may hold at once.
      const second = await upload(Buffer.from('V'.repeat(60)), 'text/plain', 'nina', 429, waiting)

      expect(second.message).toBe(bodiesBusy)

      open()
      await first
    } finally {
      open()
      bodyReads.limits = before
      await waiting.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('counts a file clamd took and failed on, so that filling or slowing it is bounded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'file-route-scanned-full-'))
    const small = await started(new FileStore(root), smallAllowance, undefined, { scanner })

    try {
      for (const index of [1, 2, 3]) {
        await upload(Buffer.from(`KEIN PLATZ ${String(index)}`), 'text/plain', 'nina', 503, small)
      }

      await upload(Buffer.from('KEIN PLATZ 4'), 'text/plain', 'nina', 429, small)
    } finally {
      await small.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('names the file in the refusal when the scanner had it, and not when it never reached it (#1285)', async () => {
    const had = await upload(Buffer.from('KEIN PLATZ beim Scan'), 'text/plain', 'mia', 503, scanned)
    const unreached = await upload(
      Buffer.from('ZU GROSS beim Scan'),
      'text/plain',
      'mia',
      503,
      scanned,
    )

    // A device goes on with the next file over the first, and stops its
    // round over the second, which every file would get alike.
    expect(had).toMatchObject({ code: fileNotChecked })
    expect(had.message).toBe(
      'Der Virenscanner konnte die Datei nicht prüfen. Der Virenscanner meldete einen Fehler bei der ' +
        'Prüfung. Sie ist nicht gespeichert; ein neuer Versuch geht später.',
    )
    expect(unreached).not.toHaveProperty('code')
  })

  it('is refused for good once clamd failed on it three times over the hour while it checked others (#1286)', async () => {
    const stuck = Buffer.from('KEIN PLATZ dauerhaft')
    const young = Buffer.from('KEIN PLATZ erst seit eben')
    let clean = 0
    const another = () =>
      upload(
        Buffer.from(`Sauber zwischendurch ${String((clean += 1))}`),
        'text/plain',
        'mia',
        200,
        scanned,
      )
    const before = { ...scanFailureLimits }

    try {
      // Three failures while others are checked, but within the hour: not
      // enough yet.
      for (const _ of [1, 2, 3]) {
        await upload(young, 'text/plain', 'mia', 503, scanned)
        await another()
      }

      await upload(young, 'text/plain', 'mia', 503, scanned)

      scanFailureLimits.overMs = 0

      // A scanner that fails on every file says nothing about this one: no
      // other file answered between, and the failures do not count.
      for (const _ of [1, 2, 3, 4]) {
        await upload(stuck, 'text/plain', 'mia', 503, scanned)
      }

      await another()
      await upload(stuck, 'text/plain', 'mia', 503, scanned)

      // Another tenant's tries are its own: the same bytes there start again,
      // and add nothing to these, though the scanner answered between.
      await another()
      await upload(stuck, 'text/plain', 'susi', 503, scanned)

      // The third that counts: refused as a file that cannot be checked.
      await another()
      const refused = await upload(stuck, 'text/plain', 'mia', 422, scanned)

      expect(refused.message).toBe(
        'Der Virenscanner ist mehrmals an dieser Datei gescheitert, zuletzt: Der Virenscanner meldete ' +
          'einen Fehler bei der Prüfung. Sie lässt sich nicht prüfen und ist nicht gespeichert.',
      )
      expect(kept(scannedRoot, stuck)).toBe(false)
    } finally {
      Object.assign(scanFailureLimits, before)
    }
  })

  it('begins again for a file the scanner checked between, and is not refused for good over failures that no longer count (#1286)', async () => {
    const wobbling = Buffer.from('WACKELIG ab und zu')
    const stuck = Buffer.from('KEIN PLATZ früh dreimal')
    let clean = 0
    const another = () =>
      upload(
        Buffer.from(`Sauber dazwischen ${String((clean += 1))}`),
        'text/plain',
        'mia',
        200,
        scanned,
      )
    const before = { ...scanFailureLimits }

    try {
      scanFailureLimits.overMs = 0

      // A file that fails, is checked and fails again: its own answer is no
      // proof that the scanner works for others, and it begins again.
      for (const _ of [1, 2, 3]) {
        wobbly = true
        await upload(wobbling, 'text/plain', 'mia', 503, scanned)
        wobbly = false
        await upload(wobbling, 'text/plain', 'mia', 200, scanned)
      }

      wobbly = true
      await upload(wobbling, 'text/plain', 'mia', 503, scanned)

      // A file that never reached clamd is no failure of clamd with it, even
      // with others checked between.
      for (const _ of [1, 2, 3, 4]) {
        await another()
        await upload(Buffer.from('ZU GROSS nie erreicht'), 'text/plain', 'mia', 503, scanned)
      }

      // Three failures that count, early in the hour.
      scanFailureLimits.overMs = 3_600_000

      for (const _ of [1, 2, 3]) {
        await another()
        await upload(stuck, 'text/plain', 'mia', 503, scanned)
      }

      // The hour is over, but the scanner checked nothing since: this one
      // does not count, and refuses for now only.
      scanFailureLimits.overMs = 0
      await upload(stuck, 'text/plain', 'mia', 503, scanned)

      // A file quiet for longer than a day begins again: the failure after
      // the pause is its first, and refuses for now only.
      await another()
      scanFailureLimits.quietMs = -1
      await upload(stuck, 'text/plain', 'mia', 503, scanned)
      scanFailureLimits.quietMs = before.quietMs

      // Two more that count, and it is refused for good.
      for (const expected of [503, 422]) {
        await another()
        await upload(stuck, 'text/plain', 'mia', expected, scanned)
      }
    } finally {
      wobbly = true
      Object.assign(scanFailureLimits, before)
    }
  })

  it('is stored when the scanner finds nothing', async () => {
    const bytes = Buffer.from('Ein sauberer Lageplan')

    await upload(bytes, 'text/plain', 'mia', 200, scanned)
    expect(kept(scannedRoot, bytes)).toBe(true)
  })

  it('is stored unchecked without a scanner, and the route says there is none', async () => {
    const bytes = Buffer.from('Ohne Scanner, auch mit VIRUS')

    await upload(bytes, 'text/plain', 'mia', 200, app)
    expect(kept(storageRoot, bytes)).toBe(true)

    const none = await request(app.getHttpServer())
      .get('/files/scanner')
      .set(testIdentityHeader, identityOf('mia'))
      .expect(200)
    const there = await request(scanned.getHttpServer())
      .get('/files/scanner')
      .set(testIdentityHeader, identityOf('mia'))
      .expect(200)

    expect([none.body, there.body]).toEqual([{ available: false }, { available: true }])
    await request(app.getHttpServer())
      .get('/files/scanner')
      .set(testIdentityHeader, identityOf('gero'))
      .expect(403)
  })
})

describe('storing more than an hour allows', () => {
  const file = (name: string) => Buffer.from(`Datei ${name}\n`)

  it('is refused for an account above its hour, below it goes, and nothing refused is kept', async () => {
    for (const name of ['mia 1', 'mia 2', 'mia 3']) {
      await upload(file(name), 'text/plain', 'mia', 200, limited)
    }

    const refused = await upload(file('mia 4'), 'text/plain', 'mia', 429, limited)

    expect(refused.message).toMatch(/Von diesem Konto/)
    expect(kept(limitedRoot, file('mia 4'))).toBe(false)
    expect(await recorded(file('mia 4'))).toBe(false)
    expect(kept(limitedRoot, file('mia 3'))).toBe(true)
  })

  it('is refused for all of a tenant together above its hour, while another tenant stores', async () => {
    // The three files of the test before count for the tenant as well.
    await upload(file('nina 1'), 'text/plain', 'nina', 200, limited)
    await upload(file('nina 2'), 'text/plain', 'nina', 200, limited)

    const refused = await upload(file('nina 3'), 'text/plain', 'nina', 429, limited)

    expect(refused.message).toMatch(/alle zusammen/)
    expect(await recorded(file('nina 3'))).toBe(false)

    await upload(file('susi 1'), 'text/plain', 'susi', 200, limited)
  })
})

describe('storing on a volume without the room it keeps free', () => {
  it('is refused with a sentence, and nothing is kept', async () => {
    const file = Buffer.from('Eine Datei, für die kein Platz mehr ist.\n')
    const refused = await upload(file, 'text/plain', 'mia', 507, full)

    expect(refused.message).toMatch(/kaum noch Platz/)
    expect(kept(fullRoot, file)).toBe(false)
    expect(await recorded(file)).toBe(false)
  })
})

/**
 * The budget of a tenant in the store (B9 of the security audit), as the
 * settings of the instance give it: a tenant at its budget is refused, every
 * other tenant goes on storing.
 */
describe('storing beyond the budget of a tenant', () => {
  it('is refused for that tenant alone, with a sentence, and nothing is kept', async () => {
    const { rows } = await admin.query<{ bytes: string }>(
      'select coalesce(sum(size_bytes), 0) as bytes from files where tenant_id = $1',
      [north.id],
    )
    const root = mkdtempSync(join(tmpdir(), 'file-route-budget-'))
    const budgeted = await started(
      new FileStore(root),
      undefined,
      InstanceSettingsCache.fixed({
        mailInternalHosts: [],
        backupTime: '02:30',
        takenOverAt: null,
        tenantStorageBytes: Number(rows[0]?.bytes ?? 0) + 60,
        ownTenantsAllowed: true,
      }),
    )

    try {
      const first = Buffer.from('Vierzig Bytes, die noch hineinpassen.\n')
      const second = Buffer.from('Vierzig Bytes, die nicht mehr passen.\n')

      await upload(first, 'text/plain', 'mia', 200, budgeted)

      const refused = await upload(second, 'text/plain', 'mia', 507, budgeted)

      expect(refused.message).toMatch(/aufgebraucht/)
      expect(kept(root, second)).toBe(false)
      expect(await recorded(second)).toBe(false)

      await upload(second, 'text/plain', 'susi', 200, budgeted)
    } finally {
      await budgeted.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/**
 * A file is read whole into memory before anything checks it, and the budgets
 * of the hour count it only once it is in. Many slow files at once held as
 * many megabytes as their senders liked, for as long as Node let them. What
 * a tenant and the instance hold at once is counted now, from the length a
 * request announces.
 */
describe('a large body being read', () => {
  /** A request that announces `length` bytes, sends ten of them and holds the rest. */
  function held(person: Person, length: number) {
    const { port } = app.getHttpServer().address() as AddressInfo
    const sent = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'PUT',
      path: `/files/${'c'.repeat(64)}`,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(length),
        [testIdentityHeader]: identityOf(person),
      },
    })
    const answered = new Promise<number>((resolve) => {
      sent.on('response', (answer) => {
        answer.resume()
        resolve(answer.statusCode ?? 0)
      })
      sent.on('error', () => {
        resolve(0)
      })
      sent.on('close', () => {
        resolve(0)
      })
    })

    sent.write(Buffer.alloc(10, 0x43))

    return { sent, answered }
  }

  /**
   * The status of uploading these bytes, tried until it is `wanted`, it is
   * `over`, or long enough for the slowest machine has passed. A refusal while
   * the bytes are still going up may come as a cut connection instead of its
   * answer; that is a try that did not get through as well.
   */
  async function until(
    wanted: number,
    bytes: Buffer,
    person: Person,
    over: () => boolean = () => false,
  ): Promise<number> {
    const last = performance.now() + 15_000
    let status = 0

    while (status !== wanted && !over() && performance.now() < last) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      status = await request(app.getHttpServer())
        .put(`/files/${hashOf(bytes)}`)
        .set(testIdentityHeader, identityOf(person))
        .set('Content-Type', 'application/octet-stream')
        .send(bytes)
        .then(
          (answer) => answer.status,
          () => 0,
        )
    }

    return status
  }

  /** A body on its way that is slow in some way, until it is stopped. */
  interface SlowBody {
    /** Whether its connection is closed, which before `stop` only the server does. */
    readonly over: () => boolean
    readonly stop: () => Promise<void> | void
  }

  /**
   * Has the server read mia's slow body with these limits, sees nina kept out
   * by it, and then sees her let in again, which only the cut can bring about.
   *
   * On a busy machine the time of the body may be over before nina's first try
   * comes through, and nothing was seen (opengewerk#1437). Then once more
   * with more time: `times` as much.
   */
  async function seesItCutOff(
    limitsFor: (times: number) => Partial<typeof bodyReads.limits>,
    small: Buffer,
    begin: () => SlowBody,
  ): Promise<void> {
    for (const times of [1, 4, 16]) {
      let seen = false

      await within(limitsFor(times), async () => {
        const slow = begin()

        try {
          seen = (await until(429, small, 'nina', slow.over)) === 429

          if (seen) {
            expect(await until(200, small, 'nina')).toBe(200)
            // Its place is free, and its connection does not stay open either.
            await vi.waitFor(
              () => {
                expect(slow.over()).toBe(true)
              },
              { timeout: 5_000 },
            )
          }
        } finally {
          await slow.stop()
        }
      })

      if (seen) {
        return
      }
    }

    throw new Error('The slow body never kept anybody out.')
  }

  /** `held`, with a byte of its body every so often, if it says so. */
  function slowly(length: number, firstBytes: number, everyMs?: number): SlowBody {
    const { sent } = held('mia', length)
    let over = false

    sent.on('socket', (socket) => {
      socket.on('close', () => {
        over = true
      })
    })
    sent.write(Buffer.alloc(firstBytes, 0x43))

    const drip =
      everyMs === undefined
        ? undefined
        : setInterval(() => {
            sent.write(Buffer.alloc(1, 0x43))
          }, everyMs)

    return {
      over: () => over,
      stop: () => {
        clearInterval(drip)
        sent.destroy()
      },
    }
  }

  /** Runs `work` with these limits of `bodyReads`, and sets them back after. */
  async function within(limits: Partial<typeof bodyReads.limits>, work: () => Promise<void>) {
    const before = bodyReads.limits

    bodyReads.limits = { ...before, waitAfterCutMs: 0, ...limits }

    try {
      await work()
    } finally {
      bodyReads.limits = before
    }
  }

  it('is refused for a tenant that holds what it may, while another tenant is read, and the room comes back', async () => {
    const second = Buffer.alloc(200_000, 0x44)

    await within({ tenantBytes: 1_000_000, instanceBytes: 10_000_000 }, async () => {
      const first = held('mia', 900_000)

      try {
        // Mia's 900 kB and 200 kB more are more than the tenant may hold.
        expect(await until(429, second, 'nina')).toBe(429)
        // Another tenant is read meanwhile.
        await upload(Buffer.from('Eine Datei von Süd.\n'), 'text/plain', 'susi')
      } finally {
        first.sent.destroy()
        await first.answered
      }

      expect(await until(200, second, 'nina')).toBe(200)
    })
  })

  it('is refused for every tenant once the instance holds what it may', async () => {
    const small = Buffer.alloc(200_000, 0x45)

    await within({ tenantBytes: 10_000_000, instanceBytes: 1_000_000 }, async () => {
      const first = held('mia', 900_000)

      try {
        expect(await until(429, small, 'susi')).toBe(429)
      } finally {
        first.sent.destroy()
        await first.answered
      }

      expect(await until(200, small, 'susi')).toBe(200)
    })
  })

  /**
   * One account held the whole room of its tenant with a few connections and
   * a byte every half minute, and kept its colleagues out.
   */
  it('is refused for an account that holds what it may, while a colleague is read', async () => {
    const small = Buffer.alloc(200_000, 0x47)

    await within({ accountBytes: 1_000_000, tenantBytes: 10_000_000 }, async () => {
      const first = held('mia', 900_000)

      try {
        expect(await until(429, small, 'mia')).toBe(429)
        expect(await until(200, small, 'nina')).toBe(200)
      } finally {
        first.sent.destroy()
        await first.answered
      }
    })
  })

  it('is cut off when it stalls, and its room comes back', async () => {
    const small = Buffer.alloc(200_000, 0x46)

    // With a whole time this long and a thousand bytes sent the pace asks
    // nothing for minutes: only the silence cuts it off.
    await seesItCutOff(
      (times) => ({ tenantBytes: 1_000_000, quietMs: 300 * times, wholeMs: 1_000_000_000 }),
      small,
      () => slowly(900_000, 1000),
    )
  }, 60_000)

  /**
   * Silence was measured on the socket: a chunked body whose extension never
   * ended kept the socket busy without a byte of the body, and its place for
   * the whole four minutes.
   */
  it('is cut off when only the framing of a chunked body keeps coming', async () => {
    const small = Buffer.alloc(200_000, 0x4c)
    // A chunked body counts with the most a file may be.
    const limitsFor = (times: number) => ({
      tenantBytes: largestFileBytes + 100_000,
      quietMs: 300 * times,
      wholeMs: 1_000_000_000,
    })

    await seesItCutOff(limitsFor, small, () => {
      const { port } = app.getHttpServer().address() as AddressInfo
      const socket = connect(port, '127.0.0.1')
      let over = false
      const ended = new Promise<void>((resolve) => {
        socket.on('close', () => {
          over = true
          resolve()
        })
        socket.on('error', () => undefined)
      })

      socket.write(
        `PUT /files/${'d'.repeat(64)} HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
          'Content-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\n' +
          `${testIdentityHeader}: ${identityOf('mia')}\r\n\r\n` +
          `3e8\r\n${'x'.repeat(1000)}\r\n5;`,
      )

      // Characters of an extension that never ends: the socket stays busy,
      // the body gets no byte more.
      const framing = setInterval(() => {
        socket.write('a')
      }, 100)

      return {
        over: () => over,
        stop: () => {
          clearInterval(framing)
          socket.destroy()

          return ended
        },
      }
    })
  }, 60_000)

  it('is cut off when it keeps coming but takes longer than it is given', async () => {
    const small = Buffer.alloc(200_000, 0x48)

    await seesItCutOff(
      (times) => ({ tenantBytes: 1_000_000, quietMs: 60_000, wholeMs: 600 * times }),
      small,
      () => slowly(900_000, 1, 100),
    )
  }, 60_000)

  /**
   * A byte every half minute kept a place for four minutes, and two accounts
   * kept their colleagues out of the room of their tenant.
   */
  it('is cut off once it falls behind the pace at which what it announced comes in time', async () => {
    const small = Buffer.alloc(200_000, 0x4a)

    // Never so long without a byte, and the whole time is longer than nina
    // tries: only the pace cuts it off.
    await seesItCutOff(
      (times) => ({ tenantBytes: 1_000_000, quietMs: 300 * times, wholeMs: 60_000 }),
      small,
      () => slowly(900_000, 1, 100),
    )
  }, 60_000)

  it('makes an account wait whose sender broke off, and not its colleagues', async () => {
    const small = Buffer.alloc(200_000, 0x4b)

    await within({}, async () => {
      // What earlier tests left waiting is gone before this one counts.
      expect(await until(200, small, 'nina')).toBe(200)
    })

    await within({ tenantBytes: 1_000_000, waitAfterCutMs: 60_000 }, async () => {
      const first = held('mia', 900_000)

      // Being read, before its sender breaks off.
      expect(await until(429, small, 'nina')).toBe(429)
      first.sent.destroy()
      await first.answered

      expect(await until(429, small, 'mia')).toBe(429)
      expect(await until(200, small, 'nina')).toBe(200)
    })
  })

  it('leaves a tenant room for a largest file beside an account that holds all it may', () => {
    expect(bodyReadLimits.tenantBytes).toBeGreaterThanOrEqual(
      bodyReadLimits.accountBytes + largestFileBytes,
    )
  })

  /**
   * Cut off, a place came back at once and the same account took it again:
   * holding the room cost nothing but a connection.
   */
  it('makes the account whose body was cut off wait, and not its colleagues', async () => {
    const small = Buffer.alloc(200_000, 0x49)

    await within({}, async () => {
      // What earlier tests left waiting is gone before this one counts, so
      // that mia's body is read and then cut off, not refused at once.
      expect(await until(200, small, 'mia')).toBe(200)
    })

    await within({ quietMs: 300, waitAfterCutMs: 60_000 }, async () => {
      const stalled = held('mia', 900_000)

      try {
        // Read and then cut off: the connection ends without an answer, it
        // was no 429 at the door.
        expect(await stalled.answered).toBe(0)

        // Mia waits; her colleague does not.
        expect(await until(429, small, 'mia')).toBe(429)
        expect(await until(200, small, 'nina')).toBe(200)
      } finally {
        stalled.sent.destroy()
      }

      bodyReads.limits = { ...bodyReads.limits, waitAfterCutMs: 0 }
      expect(await until(200, small, 'mia')).toBe(200)
    })
  })
})
