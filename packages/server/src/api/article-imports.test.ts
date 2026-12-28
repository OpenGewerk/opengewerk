import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { type ClientRequest, request as httpRequest, type Server } from 'node:http'
import { type AddressInfo, connect as openSocket } from 'node:net'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { ArticleImport, IsoDate, SupplierId } from '@opengewerk/domain'
import { Database, FileStore, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { holdingsOf } from '../datanorm/holdings.js'
import { ArticleImports, endInterruptedImports } from '../datanorm/imports.js'
import type { ImportPlan } from '../datanorm/plan.js'
import { startPlanning } from '../datanorm/planner.js'
import { holdLinks } from '../datanorm/take-over.js'
import { cp850, header, zipOf } from '@opengewerk/platform-server/testing'
import { deliveryTooLarge, largestUnpackedBytes } from '@opengewerk/platform-server'
import { ApiModule } from './api.module.js'
import { ArticleImportsController } from './article-imports.controller.js'
import { as, testIdentities as identities } from './test-identity.js'
import { holdQuery, waitingFor, waitingForProcess } from './test-hold.js'

/**
 * Imports from DATANORM through the routes (#297): the preview that writes
 * nothing, the takeover in one piece with one record in the log, a second
 * import of the same files that finds nothing to do, price files, deletions,
 * a takeover that breaks off halfway and leaves nothing behind, and the
 * imports a restart cut off.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Kohm GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

const office = as(north.id, 'office')
const technician = as(north.id, 'technician')
const elsewhere = as(south.id, 'owner')

/** The day the tests take for today: before the day of the files. */
const today = '2026-09-28' as IsoDate

let admin: Pool
let database: Database
let app: INestApplication
let imports: ArticleImports
let storageRoot: string

let hansa = ''
/** A supplier of the other business. */
let southern = ''
let cable = ''
let other = ''
let breaker = ''

function http() {
  return request(app.getHttpServer())
}

async function send(
  method: 'post' | 'patch' | 'put',
  path: string,
  body: Record<string, unknown>,
  status: number,
  who = office,
) {
  const answer = await http()[method](path).set('x-test-identity', who).send(body).expect(status)

  return answer.body as Record<string, unknown> & { id: string; message?: string }
}

async function get(path: string, who = office, status = 200) {
  const answer = await http().get(path).set('x-test-identity', who).expect(status)

  return answer.body as unknown
}

/** Stores a file of a delivery on the route of the imports, as the office does. */
function put(
  bytes: Uint8Array,
  who = office,
  sha256 = createHash('sha256').update(bytes).digest('hex'),
  supplier = hansa,
) {
  return http()
    .put(`/suppliers/${supplier}/imports/files/${sha256}`)
    .set('x-test-identity', who)
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from(bytes))
}

/**
 * Waits until the controller reads the file a test holds open (opengewerk#1179).
 * Sent at once after it, a second file could otherwise take the place of the
 * business first, and the held file would be the one refused. Should the held
 * file be answered before it is read, its status says why.
 */
async function whileReading(controller: ArticleImportsController, answered: Promise<number>) {
  const reading = controller as unknown as { held: number }
  let status: number | null = null

  let failure: unknown = null

  void answered.then(
    (code) => {
      status = code
    },
    (error: unknown) => {
      failure = error ?? 'no reason'
    },
  )

  // The field the controller keeps its bytes in: a test that no longer finds
  // it would wait for nothing and let the race back in.
  expect(typeof reading.held).toBe('number')

  for (const until = Date.now() + 10_000; !(reading.held > 0);) {
    if (status !== null) {
      throw new Error(`The held file was answered with ${String(status)} before it was read.`)
    }

    if (failure !== null) {
      throw new Error('The held file failed before it was read.', { cause: failure })
    }

    if (Date.now() > until) {
      throw new Error('The held file was not read within ten seconds.')
    }

    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Before a limit test sends: bytes still held are the rest of a test that
 * failed before, and are told as such instead of a failure that follows.
 */
function nothingHeld(controller: ArticleImportsController) {
  expect((controller as unknown as { held: number }).held, 'bytes held from a test before').toBe(0)
}

/** The status the server answers a request with that a test sends by hand. */
function answerOf(sent: ClientRequest): Promise<number> {
  const answered = new Promise<number>((resolve, reject) => {
    sent.on('response', (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    sent.on('error', reject)
  })

  // A test that fails before it waits for the answer ends the request in its
  // clean-up; the failure it tells is its own, not this one.
  void answered.catch(() => undefined)

  return answered
}

async function upload(bytes: Uint8Array, who = office): Promise<string> {
  const answer = await put(bytes, who).expect(200)

  return (answer.body as { sha256: string }).sha256
}

/** Uploads the files, starts the import and waits for its preview. */
async function preview(files: readonly { name: string; bytes: Uint8Array }[]) {
  const named = []

  for (const file of files) {
    named.push({ name: file.name, sha256: await upload(file.bytes) })
  }

  const started = (await send(
    'post',
    `/suppliers/${hansa}/imports`,
    { files: named },
    202,
  )) as unknown as ArticleImport

  expect(started.status).toBe('reading')
  await imports.settled()

  return (await get(`/suppliers/${hansa}/imports/${started.id}`)) as ArticleImport
}

/**
 * Keeps the server open until the test ends, for one that sends a request
 * while another is under way. Supertest opens it for each request and closes
 * it again, and took the connection of the second one with the first (#1372).
 */
async function keepListening(): Promise<void> {
  const server = app.getHttpServer() as Server

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  )
}

async function takeOver(id: string) {
  const applying = (await send(
    'post',
    `/suppliers/${hansa}/imports/${id}/apply`,
    {},
    202,
  )) as unknown as ArticleImport

  expect(applying.status).toBe('applying')
  await imports.settled()

  return (await get(`/suppliers/${hansa}/imports/${id}`)) as ArticleImport
}

async function count(query: string, values: unknown[] = []): Promise<number> {
  const { rows } = await admin.query<{ count: string }>(query, values)

  return Number(rows[0]?.count)
}

/** Entries of the log about the article tables, which an import does not write. */
function articleEntries(): Promise<number> {
  return count(
    `select count(*) from audit_entries
      where tenant_id = $1
        and table_name in ('articles', 'article_prices', 'supplier_articles', 'purchase_prices', 'list_prices')`,
    [north.id],
  )
}

const catalogue = cp850([
  header('011026'),
  // Sold by the supplier already: a new list price per 1000 metres.
  'A;N;5700123;00;Mantelleitung NYM-J;3 × 1,5 mm²;1;3;m;98000;RG12;042;;',
  // Its copper: base 150 euros for 100 kg, 43.2 kg a kilometre.
  'B;N;5700123; ; ; ;1;150;432; ; ;0420;0;0; ; ;',
  // New, under a number the business uses for something else.
  'A;N;5709912;00;Kabelbinder 200x4,8;schwarz UV;1;2;Stck;350;RG30;042;;',
  // An article of the business, found by its EAN.
  'A;N;6100001;00;Leitungsschutzschalter B16;1-polig;1;0;Stck;1290;RG20;051;;',
  'B;N;6100001; ; ; ;;;;4006381333948; ;0510;0;0; ; ;',
  // New, with a net price only.
  'A;N;6200002;00;Abzweigdose;AP 80x80 grau;2;0;Stck;145;RG30;042;;',
  // With the copper of its terminals: 0.5 kg for 1000 pieces, on no base.
  'B;N;6200002; ; ; ;1;0;5; ; ;0420;0;0; ; ;',
  // Deleted, but never sold here.
  'A;L;7300003;00;Alt;;1;0;Stck;100;;;;',
])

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
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-imports-'))

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities, { files: new FileStore(storageRoot) })],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  imports = app.get(ArticleImports)
  imports.today = () => today
  southern = (await send('post', '/suppliers', { name: 'Großhandel Süd' }, 201, elsewhere)).id

  hansa = (await send('post', '/suppliers', { name: 'Elektro-Großhandel Hansa' }, 201)).id
  // The business's markup on material, 25 % (#463). The cable and the breaker
  // below have selling prices entered by hand and keep them.
  await admin.query(
    `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
       values ($1, 'material.markup_basis_points', '2026-01-01', 'basis_points', 2500)`,
    [north.id],
  )
  cable = (
    await send(
      'post',
      '/articles',
      {
        number: '1042',
        designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
        ean: '4006381333931',
        unit: 'metre',
        frequent: true,
        price: { unitPriceCents: 92, validFrom: '2026-03-01' },
      },
      201,
    )
  ).id
  other = (
    await send(
      'post',
      '/articles',
      { number: '5709912', designation: 'Anderes', unit: 'piece' },
      201,
    )
  ).id
  breaker = (
    await send(
      'post',
      '/articles',
      {
        number: '2101',
        designation: 'Leitungsschutzschalter B16, 1-polig',
        ean: '4006381333948',
        unit: 'piece',
        price: { unitPriceCents: 890, validFrom: '2026-01-01' },
      },
      201,
    )
  ).id
  await send(
    'post',
    `/articles/${cable}/suppliers`,
    {
      supplierId: hansa,
      supplierNumber: '5700123',
      price: { unitPriceCents: 54, validFrom: '2026-03-01' },
    },
    201,
  )
})

afterAll(async () => {
  await imports.settled()
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('a file of a delivery', () => {
  it('is stored above the 25 MB of every other file, by whoever may import', async () => {
    // An assortment of a little over 26 MB: the route of every other file refuses it.
    const large = new Uint8Array(26_000_000).fill(0x41)
    const sha256 = createHash('sha256').update(large).digest('hex')

    await http()
      .put(`/files/${sha256}`)
      .set('x-test-identity', office)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from(large))
      .expect(413)

    const stored = await put(large).expect(200)

    expect(stored.body).toEqual({ sha256, sizeBytes: 26_000_000 })
    expect(
      await count('select count(*) from files where tenant_id = $1 and sha256 = $2', [
        north.id,
        sha256,
      ]),
    ).toBe(1)
  })

  /**
   * Files larger together than a delivery may unpack to are refused when the
   * import is started, by the sizes stored with them, before anything of
   * them is loaded into the process.
   */
  it('is refused when its files together are larger than a delivery may unpack to', async () => {
    const parts = ['V 011026 Teil eins', 'V 011026 Teil zwei'].map((part) =>
      new TextEncoder().encode(part),
    )
    const named = []

    for (const [index, part] of parts.entries()) {
      named.push({ name: `teil${String(index + 1)}.001`, sha256: await upload(part) })
    }

    const hashes = named.map((file) => file.sha256)

    await admin.query(
      'update files set size_bytes = $1 where tenant_id = $2 and sha256 = any($3)',
      [largestUnpackedBytes / 2 + 1, north.id, hashes],
    )

    try {
      const refused = await send('post', `/suppliers/${hansa}/imports`, { files: named }, 422)

      expect(refused.message).toBe(deliveryTooLarge)
    } finally {
      await admin.query(
        'update files set size_bytes = $1 where tenant_id = $2 and sha256 = any($3)',
        [parts[0]?.length ?? 0, north.id, hashes],
      )
    }
  })

  it('is refused without the rights of an import, with a hash of other bytes, and empty', async () => {
    const bytes = new TextEncoder().encode('V 011026')

    await put(bytes, technician).expect(403)
    await put(bytes, office, 'a'.repeat(64)).expect(422)
    await put(new Uint8Array(0)).expect(400)
  })

  /**
   * A page that went on uploading after another account took it over sent
   * the files of the business before to the supplier of that one, under the
   * one now, and they were stored under the one now.
   */
  it('is refused at a supplier that is not of the business, before its body is read', async () => {
    const bytes = new TextEncoder().encode('V an einen fremden Lieferanten')
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    await put(bytes, elsewhere).expect(404)
    await put(bytes, elsewhere, sha256, newId<'supplier'>()).expect(404)
    expect(await count('select count(*) from files where sha256 = $1', [sha256])).toBe(0)

    await put(bytes, elsewhere, sha256, southern).expect(200)
    expect(
      await count('select count(*) from files where tenant_id = $1 and sha256 = $2', [
        south.id,
        sha256,
      ]),
    ).toBe(1)

    // Answered while the body is still open: refused before a byte is read,
    // not after the whole file was held and hashed.
    const server = app.getHttpServer() as Server

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    try {
      const { port } = server.address() as AddressInfo
      const open = httpRequest({
        host: '127.0.0.1',
        port,
        method: 'PUT',
        path: `/suppliers/${hansa}/imports/files/${'e'.repeat(64)}`,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': '1000000',
          'x-test-identity': elsewhere,
        },
      })
      const answered = new Promise<number>((resolve, reject) => {
        open.on('response', (response) => {
          response.resume()
          resolve(response.statusCode ?? 0)
        })
        open.on('error', reject)
      })

      open.write(Buffer.alloc(1000, 0x45))

      try {
        expect(
          await Promise.race([
            answered,
            new Promise<string>((resolve) =>
              setTimeout(() => {
                resolve('no answer while the body is open')
              }, 5000),
            ),
          ]),
        ).toBe(404)
      } finally {
        open.on('error', () => undefined)
        open.destroy()
      }
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('is read one at a time for each business, and a second one meanwhile is refused before its body is read', async () => {
    const server = app.getHttpServer() as Server

    nothingHeld(app.get(ArticleImportsController))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    try {
      const { port } = server.address() as AddressInfo
      const bytes = new Uint8Array(2_000_000).fill(0x42)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      // The first file, its body sent only in part and held open.
      const first = httpRequest({
        host: '127.0.0.1',
        port,
        method: 'PUT',
        path: `/suppliers/${hansa}/imports/files/${sha256}`,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.length),
          'x-test-identity': office,
        },
      })
      const answered = answerOf(first)

      first.write(Buffer.from(bytes.subarray(0, 1000)))

      // Once the first is being read, a second is refused.
      await whileReading(app.get(ArticleImportsController), answered)
      await put(new TextEncoder().encode('V neben dem ersten')).expect(429)

      // Another business is not locked out by it; with the instance holding
      // no more than the first one announced, it would be.
      await put(
        new TextEncoder().encode('V eines anderen Betriebs'),
        elsewhere,
        undefined,
        southern,
      ).expect(200)

      const controller = app.get(ArticleImportsController)
      const before = controller.readLimits

      controller.readLimits = { ...before, instanceBytes: bytes.length }

      try {
        await put(
          new TextEncoder().encode('V eines anderen Betriebs, voll'),
          elsewhere,
          undefined,
          southern,
        ).expect(429)
      } finally {
        controller.readLimits = before
      }

      first.end(Buffer.from(bytes.subarray(1000)))
      expect(await answered).toBe(200)

      // And the next one after it is read again.
      await put(new TextEncoder().encode('V nach dem ersten')).expect(200)
    } finally {
      // A test that failed above leaves the first open: it ends here, so
      // that the failure is told instead of a timeout. Its place on the
      // instance comes back only once the read notices, after the test.
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it.each([
    [
      'stalls',
      {
        quietMs: 300,
        wholeMs: 60_000,
        instanceBytes: 400_000_000,
        waitAfterCutMs: 0,
        leastBytesPerSecond: 0,
      },
      0,
    ],
    [
      'trickles in too long',
      {
        quietMs: 60_000,
        wholeMs: 600,
        instanceBytes: 400_000_000,
        waitAfterCutMs: 0,
        leastBytesPerSecond: 0,
      },
      100,
    ],
  ] as const)(
    'is cut off when it %s, and the next one is read again',
    async (_how, limits, every) => {
      const controller = app.get(ArticleImportsController)
      const before = controller.readLimits
      const server = app.getHttpServer() as Server

      controller.readLimits = limits
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

      try {
        const { port } = server.address() as AddressInfo
        const slow = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'b'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1000000',
            'x-test-identity': office,
          },
        })
        const ended = new Promise<void>((resolve) => {
          slow.on('error', () => {
            resolve()
          })
          slow.on('close', () => {
            resolve()
          })
        })
        const drip =
          every > 0
            ? setInterval(() => {
                slow.write(Buffer.alloc(10, 0x43))
              }, every)
            : undefined

        slow.write(Buffer.alloc(10, 0x43))

        try {
          await ended
        } finally {
          clearInterval(drip)
        }

        // The place is free again.
        await put(new TextEncoder().encode(`V nach dem langsamen, ${_how}`)).expect(200)
      } finally {
        controller.readLimits = before
        await new Promise((resolve) => server.close(resolve))
      }
    },
  )

  it('holds on the instance only the bytes it announced, so that a business announcing a few locks out no other', async () => {
    const controller = app.get(ArticleImportsController)

    nothingHeld(controller)

    const before = controller.readLimits
    const server = app.getHttpServer() as Server

    // Room for a thousand bytes: a place counted for a file, small or large,
    // would be taken by the eleven bytes below.
    controller.readLimits = { ...before, instanceBytes: 1_000 }
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    const { port } = server.address() as AddressInfo
    const few = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'PUT',
      path: `/suppliers/${hansa}/imports/files/${'b'.repeat(64)}`,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': '11',
        'x-test-identity': office,
      },
    })

    const fewAnswered = answerOf(few)

    few.write(Buffer.alloc(1, 0x42))

    try {
      // Once it is read, its own business is refused a second file.
      await whileReading(controller, fewAnswered)
      await put(new TextEncoder().encode('V neben wenigen Bytes')).expect(429)

      await put(
        new TextEncoder().encode('V eines anderen Betriebs neben wenigen Bytes'),
        elsewhere,
        undefined,
        southern,
      ).expect(200)
    } finally {
      few.destroy()
      controller.readLimits = { ...before, waitAfterCutMs: 0 }

      try {
        await put(new TextEncoder().encode('V wieder frei nach wenigen Bytes')).expect(200)
      } finally {
        controller.readLimits = before
        await new Promise((resolve) => server.close(resolve))
      }
    }
  })

  // A slow line is no reason to cut a file off that keeps coming and is in
  // within the time the route gives it (#1153), and neither is a clock of the
  // system set forward meanwhile (#1162).
  it('is stored when it trickles in evenly above the least rate and is whole within the time it is given', async () => {
    const controller = app.get(ArticleImportsController)
    const before = controller.readLimits
    const server = app.getHttpServer() as Server
    const bytes = new Uint8Array(20_000).fill(0x45)
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    controller.readLimits = {
      quietMs: 300,
      wholeMs: 4_000,
      instanceBytes: 400_000_000,
      waitAfterCutMs: 0,
      leastBytesPerSecond: 5_000,
    }
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      const { port } = server.address() as AddressInfo
      const even = httpRequest({
        host: '127.0.0.1',
        port,
        method: 'PUT',
        path: `/suppliers/${hansa}/imports/files/${sha256}`,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.length),
          'x-test-identity': office,
        },
      })
      const answered = new Promise<number>((resolve, reject) => {
        even.on('response', (response) => {
          response.resume()
          resolve(response.statusCode ?? 0)
        })
        even.on('error', reject)
      })

      // A thousand bytes every 100 ms: about two seconds in all, never 300 ms
      // without one, twice the least rate and ahead of the pace. Halfway the
      // clock of the system jumps a minute ahead.
      for (let at = 0; at < bytes.length; at += 1_000) {
        even.write(Buffer.from(bytes.subarray(at, at + 1_000)))

        if (at === 10_000) {
          vi.setSystemTime(Date.now() + 60_000)
        }

        await new Promise((resolve) => setTimeout(resolve, 100))
      }

      even.end()
      expect(await answered).toBe(200)
    } finally {
      vi.useRealTimers()
      controller.readLimits = before
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it.each([
    ['cut off for stalling', false],
    ['broken off by its sender', true],
  ] as const)(
    'makes an account whose file was %s wait, and its business, and no other business',
    async (_how, breakOff) => {
      const controller = app.get(ArticleImportsController)
      const before = controller.readLimits
      const server = app.getHttpServer() as Server
      // Another account of the same business; `as` names everybody `test`.
      const owner = JSON.stringify({ userId: 'other', tenantId: north.id, roles: ['owner'] })

      controller.readLimits = {
        quietMs: 300,
        wholeMs: 60_000,
        instanceBytes: 400_000_000,
        waitAfterCutMs: 60_000,
        leastBytesPerSecond: 0,
      }
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

      try {
        const { port } = server.address() as AddressInfo
        const slow = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'c'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1000000',
            'x-test-identity': office,
          },
        })
        const ended = new Promise<void>((resolve) => {
          slow.on('error', () => {
            resolve()
          })
          slow.on('close', () => {
            resolve()
          })
        })

        slow.write(Buffer.alloc(10, 0x43))

        if (breakOff) {
          // Before any deadline: the sender breaks off itself, and the server
          // sees it once its socket closes.
          await new Promise((resolve) => setTimeout(resolve, 50))
          slow.destroy()
        }

        await ended

        // Until the server has seen the end of it the place is still taken; the
        // wait is told apart from that by its sentence.
        const waiting =
          'Die letzte Datei kam nicht vollständig an. Bitte in ein paar Minuten noch einmal versuchen.'
        let said = ''

        for (let attempt = 0; attempt < 50 && said !== waiting; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20))
          said = String(
            (
              (await put(new TextEncoder().encode(`V wartet noch ${String(attempt)}`), office))
                .body as { message?: string }
            ).message,
          )
        }

        expect(said).toBe(waiting)
        // Its business waits with it, another business does not.
        expect(
          (await put(new TextEncoder().encode('V ein anderes Konto'), owner).expect(429)).body,
        ).toMatchObject({ message: waiting })
        await put(
          new TextEncoder().encode('V ein anderer Betrieb'),
          JSON.stringify({ userId: 'south', tenantId: south.id, roles: ['owner'] }),
          undefined,
          southern,
        ).expect(200)

        // Its wait over, both store again.
        controller.readLimits = { ...controller.readLimits, waitAfterCutMs: 0 }
        await put(new TextEncoder().encode('V wartet nicht mehr'), office).expect(200)
        await put(new TextEncoder().encode('V auch nicht mehr'), owner).expect(200)
      } finally {
        controller.readLimits = before
        await new Promise((resolve) => server.close(resolve))
      }
    },
  )

  /**
   * The route asks whether the supplier is the business's before it reads a
   * byte. A sender that broke off meanwhile closed the request before the
   * read listened for it, and the read held the place of the business for
   * good; so did one that had sent the whole file before it broke off, which
   * the read can no longer take either.
   */
  it.each([
    ['with part of its file', false],
    ['with all of its file', true],
  ] as const)(
    'gives the place back when its sender broke off %s while the route asked about the supplier',
    async (_how, whole) => {
      const controller = app.get(ArticleImportsController)
      const before = controller.readLimits
      const server = app.getHttpServer() as Server
      const asking = imports.refuseUnlessSupplier.bind(imports)
      let askedAbout: () => void = () => undefined
      let answer: () => void = () => undefined
      const asked = new Promise<void>((resolve) => {
        askedAbout = resolve
      })
      const held = new Promise<void>((resolve) => {
        answer = resolve
      })

      controller.readLimits = { ...before, waitAfterCutMs: 60_000 }
      imports.refuseUnlessSupplier = async (importer, supplierId) => {
        askedAbout()
        await held

        return asking(importer, supplierId)
      }
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

      try {
        const { port } = server.address() as AddressInfo
        const broken = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'d'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': whole ? '10' : '1000000',
            'x-test-identity': office,
          },
        })
        const ended = new Promise<void>((resolve) => {
          broken.on('error', () => {
            resolve()
          })
          broken.on('close', () => {
            resolve()
          })
        })

        if (whole) {
          broken.end(Buffer.alloc(10, 0x44))
        } else {
          broken.write(Buffer.alloc(10, 0x44))
        }

        await asked
        // The server has what was sent before the sender goes.
        await new Promise((resolve) => setTimeout(resolve, 50))
        broken.destroy()
        await ended
        // The server sees the socket close before the route goes on.
        await new Promise((resolve) => setTimeout(resolve, 50))
        imports.refuseUnlessSupplier = asking
        answer()

        // Counted as broken off, so its business waits; held, it would say
        // that a file of the business is being stored right now.
        const waiting =
          'Die letzte Datei kam nicht vollständig an. Bitte in ein paar Minuten noch einmal versuchen.'
        let said = ''

        for (let attempt = 0; attempt < 50 && said !== waiting; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20))
          said = String(
            (
              (await put(new TextEncoder().encode(`V nach dem Abbruch ${String(attempt)}`)))
                .body as {
                message?: string
              }
            ).message,
          )
        }

        expect(said).toBe(waiting)

        controller.readLimits = { ...controller.readLimits, waitAfterCutMs: 0 }
        await put(new TextEncoder().encode('V wieder frei')).expect(200)
      } finally {
        imports.refuseUnlessSupplier = asking
        answer()
        controller.readLimits = before
        await new Promise((resolve) => server.close(resolve))
      }
    },
  )

  /**
   * A file of an import was measured on its silence alone, and that on the
   * socket: a byte every half minute, or only the framing of a chunked body,
   * held one of the two places of the instance for the whole time.
   */
  describe('held by a sender that sends next to nothing', () => {
    const waiting =
      'Die letzte Datei kam nicht vollständig an. Bitte in ein paar Minuten noch einmal versuchen.'

    /** What the business is told about its next file, asked until it is the wait or a second has passed. */
    async function toldToWait(): Promise<string> {
      let said = ''

      for (let attempt = 0; attempt < 50 && said !== waiting; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        said = String(
          (
            (await put(new TextEncoder().encode(`V danach ${String(attempt)}`))).body as {
              message?: string
            }
          ).message,
        )
      }

      return said
    }

    async function within(
      limits: Partial<ArticleImportsController['readLimits']>,
      work: () => Promise<void>,
    ) {
      const controller = app.get(ArticleImportsController)
      const before = controller.readLimits
      const server = app.getHttpServer() as Server

      controller.readLimits = { ...before, waitAfterCutMs: 60_000, ...limits }
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

      try {
        await work()
      } finally {
        controller.readLimits = { ...controller.readLimits, waitAfterCutMs: 0 }

        try {
          await put(new TextEncoder().encode('V wieder frei nach dem Tropfen')).expect(200)
        } finally {
          controller.readLimits = before
          await new Promise((resolve) => server.close(resolve))
        }
      }
    }

    it('is cut off once it falls behind the pace at which the file comes in time', async () => {
      await within({ quietMs: 300, wholeMs: 60_000, leastBytesPerSecond: 0 }, async () => {
        const { port } = app.getHttpServer().address() as AddressInfo
        const slow = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'f'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1000000',
            'x-test-identity': office,
          },
        })

        slow.on('error', () => undefined)
        slow.write(Buffer.alloc(10, 0x46))

        // Never 300 ms without a byte, and far from a minute: only the pace
        // cuts it off.
        const drip = setInterval(() => {
          slow.write(Buffer.alloc(1, 0x46))
        }, 100)

        try {
          expect(await toldToWait()).toBe(waiting)
        } finally {
          clearInterval(drip)
          slow.destroy()
        }
      })
    })

    it('is cut off when it announced a few bytes and sends one now and then', async () => {
      await within({ quietMs: 300, wholeMs: 60_000, leastBytesPerSecond: 1_000 }, async () => {
        const { port } = app.getHttpServer().address() as AddressInfo
        const slow = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'a'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '11',
            'x-test-identity': office,
          },
        })

        slow.on('error', () => undefined)
        slow.write(Buffer.alloc(1, 0x41))

        // A byte every 100 ms keeps up with eleven bytes in a minute, never
        // with the least rate: only that cuts it off.
        const drip = setInterval(() => {
          slow.write(Buffer.alloc(1, 0x41))
        }, 100)

        try {
          expect(await toldToWait()).toBe(waiting)
        } finally {
          clearInterval(drip)
          slow.destroy()
        }
      })
    })

    it('is cut off when only the framing of a chunked body keeps coming', async () => {
      await within({ quietMs: 300, wholeMs: 1_000_000_000, leastBytesPerSecond: 0 }, async () => {
        const { port } = app.getHttpServer().address() as AddressInfo
        const socket = openSocket(port, '127.0.0.1')

        socket.on('error', () => undefined)
        socket.write(
          `PUT /suppliers/${hansa}/imports/files/${'e'.repeat(64)} HTTP/1.1\r\n` +
            'Host: 127.0.0.1\r\nContent-Type: application/octet-stream\r\n' +
            `Transfer-Encoding: chunked\r\nx-test-identity: ${office}\r\n\r\n` +
            `3e8\r\n${'x'.repeat(1000)}\r\n5;`,
        )

        // Characters of an extension that never ends: the socket stays busy,
        // the file gets no byte more.
        const framing = setInterval(() => {
          socket.write('a')
        }, 100)

        try {
          expect(await toldToWait()).toBe(waiting)
        } finally {
          clearInterval(framing)
          socket.destroy()
        }
      })
    })

    it('lets the business send again on time when the clock of the system is set back meanwhile (#1162)', async () => {
      await within({ quietMs: 300, waitAfterCutMs: 800 }, async () => {
        vi.useFakeTimers({ toFake: ['Date'] })

        const { port } = app.getHttpServer().address() as AddressInfo
        const stalled = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: `/suppliers/${hansa}/imports/files/${'c'.repeat(64)}`,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1000',
            'x-test-identity': office,
          },
        })

        stalled.on('error', () => undefined)
        stalled.write(Buffer.alloc(10, 0x43))

        try {
          expect(await toldToWait()).toBe(waiting)
          // Ten minutes back, then a second of real time: the wait of 800 ms
          // is over all the same.
          vi.setSystemTime(Date.now() - 600_000)
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          await put(new TextEncoder().encode('V nach der Wartezeit')).expect(200)
        } finally {
          vi.useRealTimers()
          stalled.destroy()
        }
      })
    })
  })
})

describe('an import from DATANORM', () => {
  let first = ''

  it('reads the files into a preview and writes nothing yet', async () => {
    const articlesBefore = await count('select count(*) from articles where tenant_id = $1', [
      north.id,
    ])
    const read = await preview([
      { name: 'hansa.zip', bytes: zipOf([{ name: 'DATANORM.001', bytes: catalogue }]) },
    ])

    first = read.id
    expect(read).toMatchObject({
      status: 'ready',
      validFrom: '2026-10-01',
      problem: null,
      progress: null,
    })
    expect(read.summary).toMatchObject({
      articles: 4,
      created: 2,
      linked: 1,
      updated: 1,
      unchanged: 0,
      removed: 0,
      renumbered: 1,
      shortCode: 'ELE',
      sellingPrices: 2,
      markup: 2500,
      fileDate: '2026-10-01',
      files: [{ name: 'DATANORM.001', charset: 'cp850', lines: 9 }],
      longTextFiles: [],
    })
    expect(read.summary?.samples.map((sample) => [sample.kind, sample.number])).toEqual([
      ['updated', '1042'],
      ['created', '5709912-ELE'],
      ['linked', '2101'],
      ['created', '6200002'],
    ])
    expect(await count('select count(*) from articles where tenant_id = $1', [north.id])).toBe(
      articlesBefore,
    )
  })

  it('takes the preview over in one piece, with one record in the log', async () => {
    const entriesBefore = await articleEntries()
    const { rows: counter } = await admin.query<{ next_value: string }>(
      'select next_value from sync_sequences where tenant_id = $1',
      [north.id],
    )
    const cursor = Number(counter[0]?.next_value)

    const applied = await takeOver(first)

    expect(applied).toMatchObject({ status: 'applied', problem: null, progress: null })
    expect(applied.appliedAt).not.toBeNull()
    expect(applied.summary).toMatchObject({ created: 2, linked: 1, updated: 1 })

    const { rows: created } = await admin.query<{
      number: string
      unit: string
      import_id: string
    }>('select number, unit, import_id from articles where import_id is not null order by number')
    expect(created).toEqual([
      { number: '5709912-ELE', unit: 'piece', import_id: first },
      { number: '6200002', unit: 'piece', import_id: first },
    ])

    const { rows: links } = await admin.query<{
      supplier_number: string
      number: string
      discount_group: string
      copper: string | null
    }>(
      `select s.supplier_number, a.number, s.discount_group,
              m.base_euros || '/' || m.grams_per_thousand as copper
         from supplier_articles s join articles a on a.id = s.article_id
         left join supplier_article_metals m on m.supplier_article_id = s.id and m.metal = 'copper'
        where s.supplier_id = $1 order by s.supplier_number`,
      [hansa],
    )
    expect(links).toEqual([
      { supplier_number: '5700123', number: '1042', discount_group: 'RG12', copper: '150/43200' },
      { supplier_number: '5709912', number: '5709912-ELE', discount_group: 'RG30', copper: null },
      { supplier_number: '6100001', number: '2101', discount_group: 'RG20', copper: null },
      { supplier_number: '6200002', number: '6200002', discount_group: 'RG30', copper: '0/500' },
    ])

    const { rows: lists } = await admin.query<{
      supplier_number: string
      cents: number
      base: number
    }>(
      `select s.supplier_number, l.unit_price_cents as cents, l.price_base as base
         from list_prices l join supplier_articles s on s.id = l.supplier_article_id
        where l.valid_from = '2026-10-01' order by s.supplier_number`,
    )
    expect(lists).toEqual([
      { supplier_number: '5700123', cents: 98000, base: 1000 },
      { supplier_number: '5709912', cents: 350, base: 100 },
      { supplier_number: '6100001', cents: 1290, base: 1 },
    ])

    const { rows: selling } = await admin.query<{ number: string; cents: number; base: number }>(
      `select a.number, p.unit_price_cents as cents, p.price_base as base
         from article_prices p join articles a on a.id = p.article_id
        where p.valid_from = '2026-10-01' and p.deleted_at is null order by a.number`,
    )
    // From the purchase price with the business's 25 % (#463): the list price
    // of the cable ties, the net price of the box. The cable and the breaker
    // keep the prices entered by hand.
    expect(selling).toEqual([
      { number: '5709912-ELE', cents: 438, base: 100 },
      { number: '6200002', cents: 181, base: 1 },
    ])

    // Each with what it came from, for the office.
    expect(
      await count(
        `select count(*) from article_price_origins o
           join article_prices p on p.id = o.article_price_id
          where p.import_id = $1 and o.basis_points = 2500`,
        [first],
      ),
    ).toBe(2)

    // The list price is the purchase price where no net price comes (Feature-Gliederung v2.37).
    const { rows: purchase } = await admin.query<{ supplier_number: string; cents: number }>(
      `select s.supplier_number, p.unit_price_cents as cents
         from purchase_prices p join supplier_articles s on s.id = p.supplier_article_id
        where p.valid_from = '2026-10-01' order by s.supplier_number`,
    )
    expect(purchase).toEqual([
      { supplier_number: '5700123', cents: 98000 },
      { supplier_number: '5709912', cents: 350 },
      { supplier_number: '6100001', cents: 1290 },
      { supplier_number: '6200002', cents: 145 },
    ])

    // The first supplier of each article is its main one, the breaker's included.
    expect(
      await count('select count(*) from supplier_articles where supplier_id = $1 and main', [
        hansa,
      ]),
    ).toBe(4)

    expect(
      await count(
        `select count(*) from purchase_prices p join supplier_articles s on s.id = p.supplier_article_id
          where s.supplier_number = '6200002' and p.unit_price_cents = 145`,
      ),
    ).toBe(1)

    // The short code the renumbered article got is the supplier's now.
    const { rows: supplier } = await admin.query<{ short_code: string }>(
      'select short_code from suppliers where id = $1',
      [hansa],
    )
    expect(supplier[0]?.short_code).toBe('ELE')

    // Not one entry per field: the rows of the import are its record.
    expect(await articleEntries()).toBe(entriesBefore)
    expect(
      await count(
        `select count(*) from audit_entries
          where table_name = 'article_imports' and record_id = $1 and field = 'status'`,
        [first],
      ),
    ).toBeGreaterThanOrEqual(3)

    // No device holds an article of this import, so its synced rows carry 1,
    // below every cursor, and take no number of the counter (#297): with the
    // catalogue of a wholesaler that run held every device for two minutes.
    const { rows: numbers } = await admin.query<{ change_sequence: string }>(
      `select change_sequence from articles where import_id = $1
        union all
       select change_sequence from article_prices where import_id = $1`,
      [first],
    )

    expect(numbers.map((row) => Number(row.change_sequence))).toEqual([1, 1, 1, 1])
    expect(
      await count(
        `select count(*) from (select id from articles where change_sequence > $1
          union all select id from article_prices where change_sequence > $1) as numbered`,
        [cursor],
      ),
    ).toBe(0)
    expect(await count('select count(*) from articles where change_sequence < 0')).toBe(0)
    expect(await count('select count(*) from article_prices where change_sequence < 0')).toBe(0)

    // A device on the cable, a frequent article, gets no price of the import.
    const pulled = await http()
      .get(`/sync?since=${String(cursor)}`)
      .set('x-test-identity', office)
      .expect(200)
    const prices =
      (
        pulled.body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
      ).changes.find((change) => change.entity === 'article_prices')?.rows ?? []
    expect(prices.filter((price) => price['articleId'] === cable)).toEqual([])
  })

  it('finds nothing to do in the same files a second time', async () => {
    const again = await preview([{ name: 'DATANORM.001', bytes: catalogue }])

    expect(again.summary).toMatchObject({ created: 0, linked: 0, updated: 0, unchanged: 4 })

    const refused = await send('post', `/suppliers/${hansa}/imports/${again.id}/apply`, {}, 409)

    expect(refused.message).toBe('In diesem Import gibt es nichts zu übernehmen.')
    await send('post', `/suppliers/${hansa}/imports/${again.id}/discard`, {}, 200)
  })

  it("follows the supplier's own markup before the business's (#463)", async () => {
    await admin.query(
      `insert into supplier_markups (tenant_id, supplier_id, basis_points) values ($1, $2, 1000)`,
      [north.id, hansa],
    )

    const again = await preview([{ name: 'DATANORM.001', bytes: catalogue }])

    expect(again.summary).toMatchObject({
      updated: 2,
      unchanged: 2,
      sellingPrices: 2,
      markup: 1000,
    })
    // 3,50 € and 1,45 € with 10 %: 3,85 € and 1,595 €, half a cent up.
    expect(
      again.summary?.samples.map((sample) => [sample.number, sample.sellingPrice?.cents]),
    ).toEqual([
      ['5709912-ELE', 385],
      ['6200002', 160],
    ])

    await send('post', `/suppliers/${hansa}/imports/${again.id}/discard`, {}, 200)
    await admin.query('delete from supplier_markups where supplier_id = $1', [hansa])
  })

  it('leaves the selling price of an article found by its EAN to the supplier that brought it first', async () => {
    const socket = (
      await send(
        'post',
        '/articles',
        { number: '3001', designation: 'Steckdose', ean: '4006381333955', unit: 'piece' },
        201,
      )
    ).id
    const rhein = (await send('post', '/suppliers', { name: 'Elektro Rhein KG' }, 201)).id

    await send(
      'post',
      `/articles/${socket}/suppliers`,
      { supplierId: rhein, price: { unitPriceCents: 400, validFrom: '2026-03-01' } },
      201,
    )

    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('011026'),
          'A;N;6300003;00;Steckdose;;1;0;Stck;500;RG30;051;;',
          'B;N;6300003; ; ; ;;;;4006381333955; ;0510;0;0; ; ;',
        ]),
      },
    ])

    expect(read.summary).toMatchObject({ linked: 1, sellingPrices: 0 })
    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })

  it('takes the prices of a price file, and a list price of its own day gives way', async () => {
    const prices = await preview([
      { name: 'DATPREIS.001', bytes: cp850([header('011026'), 'P;A;5700123;1;99500;0;RG12;;;;;']) },
    ])

    expect(prices.summary).toMatchObject({ articles: 1, updated: 1 })

    await takeOver(prices.id)

    const { rows: lists } = await admin.query<{ cents: number; base: number }>(
      `select l.unit_price_cents as cents, l.price_base as base
         from list_prices l join supplier_articles s on s.id = l.supplier_article_id
        where s.supplier_number = '5700123' and l.valid_from = '2026-10-01'`,
    )
    expect(lists).toEqual([{ cents: 99500, base: 1000 }])

    // Nor does a price file write a selling price.
    expect(
      await count(
        `select count(*) from article_prices where article_id = $1 and valid_from = '2026-10-01'`,
        [cable],
      ),
    ).toBe(0)
  })

  it('numbers the rows of an article the devices hold, and leaves the others below every cursor (#297)', async () => {
    const idOf = async (number: string) =>
      String(
        (await admin.query<{ id: string }>('select id from articles where number = $1', [number]))
          .rows[0]?.id,
      )
    const held = await idOf('6200002')
    const unheld = await idOf('5709912-ELE')
    const pricesOf = async (article: string) =>
      (
        await admin.query<{ id: string; sequence: string; deleted: boolean }>(
          `select id, change_sequence as sequence, deleted_at is not null as deleted
             from article_prices where article_id = $1
            order by valid_from, deleted_at is null`,
          [article],
        )
      ).rows.map((row) => ({ ...row, sequence: Number(row.sequence) }))

    // A device holds a frequent article; the other one only the office's routes.
    await send('patch', `/articles/${held}`, { frequent: true }, 200)

    const cursor = await count(
      'select next_value as count from sync_sequences where tenant_id = $1',
      [north.id],
    )
    const prices = await preview([
      {
        name: 'DATPREIS.001',
        bytes: cp850([
          header('011026'),
          'P;A;6200002;1;200;0;RG30;;;;;',
          'P;A;5709912;1;400;0;RG30;;;;;',
        ]),
      },
    ])

    await takeOver(prices.id)

    // The held article's new selling price and the one it marked as replaced
    // took numbers of the counter, above every cursor, so that a device that
    // holds the article fetches both.
    const ofHeld = await pricesOf(held)

    expect(ofHeld.map((price) => price.deleted)).toEqual([true, false])
    for (const price of ofHeld) {
      expect(price.sequence).toBeGreaterThan(cursor)
    }

    const pulled = (
      await http()
        .get(`/sync?since=${String(cursor)}`)
        .set('x-test-identity', technician)
        .expect(200)
    ).body as { changes: { entity: string; rows: Record<string, unknown>[] }[] }
    const sent = pulled.changes.find((change) => change.entity === 'article_prices')?.rows ?? []

    expect(sent.map((row) => row['id']).sort()).toEqual(ofHeld.map((price) => price.id).sort())

    // The other one's carry 1, and a device that later holds the article finds
    // them when it fetches the set anew from 0.
    const ofUnheld = await pricesOf(unheld)

    expect(ofUnheld.map((price) => [price.deleted, price.sequence])).toEqual([
      [true, 1],
      [false, 1],
    ])

    const fromStart = async () =>
      (
        (await http().get('/sync?since=0').set('x-test-identity', technician).expect(200)).body as {
          changes: { entity: string; rows: Record<string, unknown>[] }[]
        }
      ).changes.find((change) => change.entity === 'article_prices')?.rows ?? []

    expect((await fromStart()).filter((row) => row['articleId'] === unheld)).toEqual([])

    await send('patch', `/articles/${unheld}`, { frequent: true }, 200)

    expect(
      (await fromStart())
        .filter((row) => row['articleId'] === unheld)
        .map((row) => row['id'])
        .sort(),
    ).toEqual(ofUnheld.map((price) => price.id).sort())
  })

  it('writes the copper anew where the catalogue changes it, and leaves a metal entered by hand (#462)', async () => {
    const { rows: held } = await admin.query<{ id: string }>(
      `select id from supplier_articles where supplier_number = '5700123' and supplier_id = $1`,
      [hansa],
    )
    const link = held[0]?.id ?? ''

    // Aluminium by hand beside the copper of the catalogue.
    await send(
      'put',
      `/articles/${cable}/suppliers/${link}/metals`,
      {
        metals: [
          { metal: 'copper', baseEuros: 150, gramsPerThousand: 43_200 },
          { metal: 'aluminium', baseEuros: 0, gramsPerThousand: 1_000 },
        ],
      },
      200,
    )

    const changed = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('011026'),
          'A;N;5700123;00;Mantelleitung NYM-J;3 × 1,5 mm²;1;3;m;98000;RG12;042;;',
          // Another base and weight.
          'B;N;5700123; ; ; ;1;128;400; ; ;0420;0;0; ; ;',
          'A;N;6200002;00;Abzweigdose;AP 80x80 grau;2;0;Stck;145;RG30;042;;',
          // No copper any more.
          'B;N;6200002; ; ; ;0;;; ; ;0420;0;0; ; ;',
        ]),
      },
    ])

    expect(changed.summary).toMatchObject({ updated: 2 })
    await takeOver(changed.id)

    const { rows: metals } = await admin.query<{ number: string; metal: string; figures: string }>(
      `select s.supplier_number as number, m.metal, m.base_euros || '/' || m.grams_per_thousand as figures
         from supplier_article_metals m join supplier_articles s on s.id = m.supplier_article_id
        where s.supplier_id = $1 order by s.supplier_number, m.metal`,
      [hansa],
    )
    expect(metals).toEqual([
      { number: '5700123', metal: 'copper', figures: '128/40000' },
      { number: '5700123', metal: 'aluminium', figures: '0/1000' },
    ])
  })

  it('writes the metals of Z records, keeps one the delivery says nothing about, and counts a table (#782)', async () => {
    const changed = await preview([
      {
        name: 'Datanorm.075',
        bytes: cp850([
          header('011026'),
          'A;N;5700123;00;Mantelleitung NYM-J;3 × 1,5 mm²;1;3;m;98000;RG12;042;;',
          'B;N;5700123; ; ; ;1;128;400; ; ;0420;0;0; ; ;',
          // The copper to the hundredth, before the second record, and silver.
          'Z;N;5700123;1;4;CU;000128;000010;004012;000100;',
          'Z;N;5700123;2;4;AG;000001;000010;000038;000100;',
          'A;N;6200002;00;Abzweigdose;AP 80x80 grau;2;0;Stck;145;RG30;042;;',
          'B;N;6200002; ; ; ;0;;; ; ;0420;0;0; ; ;',
          // A surcharge table for brass in percent, which is not taken over.
          'Z;N;6200002;1;3;MS;1;500;150;163;10;',
          'Z;N;6200002;2;3;MS;1;1000;163;176;10;',
          // One for silver in cents, which is (#798).
          'A;N;6200003;00;Schütz;38 A;1;0;Stck;45000;RG30;042;;',
          'Z;N;6200003;1;3;AG;3;1327;1500;1550;1000;',
          'Z;N;6200003;2;3;AG;3;1373;1550;1600;1000;',
        ]),
      },
    ])

    expect(changed.summary).toMatchObject({
      metals: [
        { metal: 'copper', articles: 1 },
        { metal: 'silver', articles: 2 },
      ],
      metalTables: [{ metal: 'brass', articles: 1 }],
    })
    await takeOver(changed.id)

    const lines = () =>
      admin.query<{ number: string; metal: string; line: string }>(
        `select s.supplier_number as number, c.metal,
                concat_ws('/', c.kilograms, c.per, c.from_euros, c.to_euros, c.cents) as line
           from supplier_article_metal_scales c join supplier_articles s on s.id = c.supplier_article_id
          where s.supplier_id = $1 order by s.supplier_number, c.metal, c.from_euros`,
        [hansa],
      )

    expect((await lines()).rows).toEqual([
      { number: '6200003', metal: 'silver', line: '1/1/1500/1550/1327' },
      { number: '6200003', metal: 'silver', line: '1/1/1550/1600/1373' },
    ])

    const { rows: metals } = await admin.query<{ number: string; metal: string; figures: string }>(
      `select s.supplier_number as number, m.metal, m.base_euros || '/' || m.grams_per_thousand as figures
         from supplier_article_metals m join supplier_articles s on s.id = m.supplier_article_id
        where s.supplier_id = $1 order by s.supplier_number, m.metal`,
      [hansa],
    )
    // The aluminium entered by hand stays: the delivery says nothing about it.
    expect(metals).toEqual([
      { number: '5700123', metal: 'copper', figures: '128/40120' },
      { number: '5700123', metal: 'aluminium', figures: '0/1000' },
      { number: '5700123', metal: 'silver', figures: '1/380' },
    ])
  })

  describe('a table of a metal (#798)', () => {
    const contactor = (day: string, ...lines: readonly string[]) =>
      preview([
        {
          name: 'Datanorm.075',
          bytes: cp850([
            header(day),
            'A;N;6200003;00;Schütz;38 A;1;0;Stck;45000;RG30;042;;',
            ...lines,
          ]),
        },
      ])
    const delivered = async (day: string, ...lines: readonly string[]) => {
      await takeOver((await contactor(day, ...lines)).id)
    }
    const held = async () =>
      (
        await admin.query<{ kind: string; figures: string }>(
          `select 'table' as kind, concat_ws('/', c.from_euros, c.to_euros, c.cents) as figures
             from supplier_article_metal_scales c join supplier_articles s on s.id = c.supplier_article_id
            where s.supplier_id = $1 and s.supplier_number = '6200003' and c.metal = 'silver'
           union all
           select 'weight', m.base_euros || '/' || m.grams_per_thousand
             from supplier_article_metals m join supplier_articles s on s.id = m.supplier_article_id
            where s.supplier_id = $1 and s.supplier_number = '6200003' and m.metal = 'silver'
            order by 1, 2`,
          [hansa],
        )
      ).rows

    it('changes nothing where it is the same, and gives way to base and weight', async () => {
      await delivered('021026', 'Z;N;6200003;1;3;AG;3;1400;1500;1600;1000;')
      expect(await held()).toEqual([{ kind: 'table', figures: '1500/1600/1400' }])
      // The same table again changes nothing.
      const again = await contactor('031026', 'Z;N;6200003;1;3;AG;3;1400;1500;1600;1000;')

      expect(again.summary).toMatchObject({ updated: 0 })
      await send('post', `/suppliers/${hansa}/imports/${again.id}/discard`, {}, 200)
      await delivered('041026', 'Z;N;6200003;1;4;AG;000001;000010;000256;000001;')
      expect(await held()).toEqual([{ kind: 'weight', figures: '1/2560' }])
    })

    it('comes in the place of base and weight, by a delivery as by hand', async () => {
      await delivered('051026', 'Z;N;6200003;1;3;AG;3;1400;1500;1600;1000;')
      expect(await held()).toEqual([{ kind: 'table', figures: '1500/1600/1400' }])
      // Entered by hand, base and weight stand before the table, until the next one comes.
      await admin.query(
        `insert into supplier_article_metals
           (tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand)
           select tenant_id, id, 'silver', 1, 2560
             from supplier_articles where supplier_id = $1 and supplier_number = '6200003'`,
        [hansa],
      )
      await delivered('061026', 'Z;N;6200003;1;3;AG;3;1400;1500;1600;1000;')
      expect(await held()).toEqual([{ kind: 'table', figures: '1500/1600/1400' }])
    })

    it('keeps its mass and price unit, and is written anew where the price unit changes', async () => {
      // Copper for 100 kg, and an amount for the article's price unit: 2 stands for 100, 0 for one.
      const terminal = (day: string, priceUnit: 0 | 2) =>
        preview([
          {
            name: 'Datanorm.075',
            bytes: cp850([
              header(day),
              `A;N;6200004;00;Klemme;35 mm²;1;${String(priceUnit)};Stck;950;RG30;042;;`,
              'Z;N;6200004;1;3;CU;3;317;525;575;10;',
            ]),
          },
        ])
      const kept = async () =>
        (
          await admin.query<{ line: string }>(
            `select concat_ws('/', c.kilograms, c.per, c.from_euros, c.to_euros, c.cents) as line
               from supplier_article_metal_scales c join supplier_articles s on s.id = c.supplier_article_id
              where s.supplier_id = $1 and s.supplier_number = '6200004'`,
            [hansa],
          )
        ).rows.map(({ line }) => line)

      await takeOver((await terminal('071026', 2)).id)
      expect(await kept()).toEqual(['100/100/525/575/317'])

      const again = await terminal('081026', 2)

      expect(again.summary).toMatchObject({ updated: 0 })
      await send('post', `/suppliers/${hansa}/imports/${again.id}/discard`, {}, 200)
      await takeOver((await terminal('091026', 0)).id)
      expect(await kept()).toEqual(['100/1/525/575/317'])
    })
  })

  it('leaves the texts of the articles of the business as they are', async () => {
    const { rows } = await admin.query<{ id: string; designation: string }>(
      'select id, designation from articles where id = any($1) order by number',
      [[cable, breaker, other]],
    )

    expect(rows).toEqual([
      { id: cable, designation: 'Mantelleitung NYM-J 3 × 1,5 mm²' },
      { id: breaker, designation: 'Leitungsschutzschalter B16, 1-polig' },
      { id: other, designation: 'Anderes' },
    ])
  })

  it('loads for files with prices and deletions only what hangs off the numbers they name', async () => {
    const files = async (lines: readonly string[]) => {
      const session = await startPlanning(
        [{ name: 'DATPREIS.001', bytes: cp850([header('011026'), ...lines]) }],
        undefined,
      )

      await session.close()

      return session.numbers
    }

    // A catalogue brings articles, whose number and EAN the plan holds
    // against every article of the business; prices and deletions do not.
    expect(await files(['A;N;5800001;00;Kabelschuh;M6;1;0;Stck;30;RG30;042;;'])).toBeNull()
    expect(
      await files([
        'P;A;5700123;1;99000;0;RG12;;;;;',
        'A;L;6200002;00;Abzweigdose;AP 80x80 grau;2;0;Stck;145;;;;',
        'P;A;5700123;1;99100;0;RG12;;;;;',
      ]),
    ).toEqual(['5700123', '6200002'])

    const held = (numbers: readonly string[] | null) =>
      database.forTenant({ tenantId: north.id }, (tx) =>
        holdingsOf(tx, hansa as SupplierId, today, numbers),
      )
    const whole = await held(null)
    const narrowed = await held(['5700123', '9999999'])
    const link = whole.links.get('5700123')

    expect([...narrowed.links.keys()]).toEqual(['5700123'])
    expect([...narrowed.articles.keys()]).toEqual([cable])
    expect([...narrowed.listPrices.keys()]).toEqual(
      [...whole.listPrices.keys()].filter((id) => id === link?.id),
    )
    expect([...narrowed.purchasePrices.keys()]).toEqual(
      [...whole.purchasePrices.keys()].filter((id) => id === link?.id),
    )
    expect([...narrowed.sellingPrices.keys()]).toEqual([cable])
    expect(whole.articles.size).toBeGreaterThan(narrowed.articles.size)
    expect(whole.links.size).toBeGreaterThan(narrowed.links.size)
  })

  it('takes the supplier from an article the files delete, and keeps the article', async () => {
    const deleted = await preview([
      {
        name: 'DATANORM.002',
        bytes: cp850([
          header('011026'),
          'A;L;6200002;00;Abzweigdose;AP 80x80 grau;2;0;Stck;145;;;;',
        ]),
      },
    ])

    expect(deleted.summary).toMatchObject({ removed: 1 })
    await takeOver(deleted.id)

    expect(
      await count(`select count(*) from supplier_articles where supplier_number = '6200002'`),
    ).toBe(0)
    expect(await count(`select count(*) from articles where number = '6200002'`)).toBe(1)
    expect(await count('select count(*) from purchase_prices where unit_price_cents = 145')).toBe(0)
  })

  it('leaves everything as it was when the takeover breaks off halfway', async () => {
    // Stands in for a disk that is full or a connection that drops: the list
    // price of the second article is refused after the first is written.
    await admin.query(`
      create function test_refuse_price() returns trigger language plpgsql as $$
      begin
        raise exception 'Die Platte ist voll.';
      end
      $$`)
    await admin.query(`
      create trigger test_refuse_price before insert on list_prices
        for each row when (new.unit_price_cents = 777) execute function test_refuse_price()`)

    try {
      const broken = await preview([
        {
          name: 'DATANORM.003',
          bytes: cp850([
            header('011026'),
            'A;N;8100001;00;Schukosteckdose;reinweiß;1;0;Stck;420;RG40;061;;',
            'A;N;8100002;00;Wippschalter;reinweiß;1;0;Stck;777;RG40;061;;',
          ]),
        },
      ])
      const { rows: counter } = await admin.query<{ next_value: string }>(
        'select next_value from sync_sequences where tenant_id = $1',
        [north.id],
      )
      const entriesBefore = await articleEntries()

      const failed = await takeOver(broken.id)

      expect(failed).toMatchObject({
        status: 'failed',
        problem:
          'Die Übernahme ist abgebrochen. Übernommen wurde nichts, die Artikel sind, wie sie waren.',
      })
      expect(await count('select count(*) from articles where import_id = $1', [broken.id])).toBe(0)
      expect(
        await count(`select count(*) from supplier_articles where supplier_number like '81%'`),
      ).toBe(0)
      expect(await articleEntries()).toBe(entriesBefore)

      const { rows: after } = await admin.query<{ next_value: string }>(
        'select next_value from sync_sequences where tenant_id = $1',
        [north.id],
      )
      expect(after[0]?.next_value).toBe(counter[0]?.next_value)
    } finally {
      await admin.query('drop trigger test_refuse_price on list_prices')
      await admin.query('drop function test_refuse_price()')
    }
  })
})

describe('the options of a preview', () => {
  it('read the files again, and a day in the past is refused', async () => {
    const read = await preview([
      {
        name: 'DATANORM.004',
        bytes: cp850([header('011026'), 'A;N;9100001;00;Klemme;;1;0;Stck;50;;;;']),
      },
    ])

    const past = await send(
      'patch',
      `/suppliers/${hansa}/imports/${read.id}`,
      { validFrom: '2026-09-01' },
      422,
    )
    expect(past.message).toBe('Ein Preis gilt nicht rückwirkend, frühestens ab heute.')

    const changed = (await send(
      'patch',
      `/suppliers/${hansa}/imports/${read.id}`,
      { validFrom: '2026-11-01', charset: 'windows-1252' },
      202,
    )) as unknown as ArticleImport

    expect(changed).toMatchObject({ status: 'reading', validFrom: '2026-11-01', summary: null })
    await imports.settled()

    const again = (await get(`/suppliers/${hansa}/imports/${read.id}`)) as ArticleImport

    expect(again).toMatchObject({
      status: 'ready',
      validFrom: '2026-11-01',
      charset: 'windows-1252',
    })
    expect(again.summary?.files).toEqual([
      { name: 'DATANORM.004', charset: 'windows-1252', lines: 2 },
    ])

    // A preview of yesterday cannot be taken over with the day it proposed.
    imports.today = () => '2026-11-02' as IsoDate

    try {
      const late = await send('post', `/suppliers/${hansa}/imports/${read.id}/apply`, {}, 422)

      expect(late.message).toBe('Ein Preis gilt nicht rückwirkend, frühestens ab heute.')
    } finally {
      imports.today = () => today
    }

    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })

  it('read nothing of files larger together than a delivery may unpack to', async () => {
    const bytes = cp850([header('011026'), 'A;N;9100002;00;Klemme;;1;0;Stck;50;;;;'])
    const read = await preview([{ name: 'DATANORM.004', bytes }])
    const hashes = read.files.map((file) => file.sha256)

    // As the files of an import from before its start asked their sizes.
    await admin.query(
      'update files set size_bytes = $1 where tenant_id = $2 and sha256 = any($3)',
      [largestUnpackedBytes + 1, north.id, hashes],
    )

    try {
      await send(
        'patch',
        `/suppliers/${hansa}/imports/${read.id}`,
        { charset: 'windows-1252' },
        202,
      )
      await imports.settled()

      expect(await get(`/suppliers/${hansa}/imports/${read.id}`)).toMatchObject({
        status: 'failed',
        problem: deliveryTooLarge,
      })
    } finally {
      await admin.query(
        'update files set size_bytes = $1 where tenant_id = $2 and sha256 = any($3)',
        [bytes.length, north.id, hashes],
      )
    }

    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })

  it('read nothing of a file whose stored row is gone', async () => {
    const bytes = cp850([header('011026'), 'A;N;9100004;00;Klemme;;1;0;Stck;50;;;;'])
    const read = await preview([{ name: 'DATANORM.004', bytes }])
    const sha256 = read.files[0]?.sha256 ?? ''
    const held = await admin.connect()

    // As the removal of an attachment with the same bytes takes the row, the
    // way its trigger does; the bytes stay in the store until the sweep.
    try {
      await held.query('begin')
      await held.query("select set_config('app.taking_file', $1, true)", [`${north.id}/${sha256}`])
      await held.query('delete from files where tenant_id = $1 and sha256 = $2', [north.id, sha256])
      await held.query('commit')
    } finally {
      await held.query('rollback').catch(() => undefined)
      held.release()
    }

    await send('patch', `/suppliers/${hansa}/imports/${read.id}`, { charset: 'windows-1252' }, 202)
    await imports.settled()

    expect(await get(`/suppliers/${hansa}/imports/${read.id}`)).toMatchObject({
      status: 'failed',
      problem: 'Die Datei DATANORM.004 ist nicht mehr gespeichert.',
    })

    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })

  it('count a file an import from before named twice for every name', async () => {
    const bytes = cp850([header('011026'), 'A;N;9100003;00;Klemme;;1;0;Stck;50;;;;'])
    const read = await preview([{ name: 'DATANORM.004', bytes }])
    const sha256 = read.files[0]?.sha256 ?? ''

    // As an import from before the start refused a file named twice: the
    // same file under a second name, each under the limit, together above.
    await admin.query(
      `update article_imports set files = files || jsonb_build_array(
         jsonb_build_object('name', 'KOPIE.004', 'sha256', $1::text, 'bytes', $2::bigint))
       where id = $3`,
      [sha256, largestUnpackedBytes / 2 + 1, read.id],
    )
    await admin.query('update files set size_bytes = $1 where tenant_id = $2 and sha256 = $3', [
      largestUnpackedBytes / 2 + 1,
      north.id,
      sha256,
    ])

    try {
      await send(
        'patch',
        `/suppliers/${hansa}/imports/${read.id}`,
        { charset: 'windows-1252' },
        202,
      )
      await imports.settled()

      expect(await get(`/suppliers/${hansa}/imports/${read.id}`)).toMatchObject({
        status: 'failed',
        problem: deliveryTooLarge,
      })
    } finally {
      await admin.query('update files set size_bytes = $1 where tenant_id = $2 and sha256 = $3', [
        bytes.length,
        north.id,
        sha256,
      ])
    }

    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })
})

describe('an import that cannot start or run', () => {
  it('waits while a file it names goes for good, and finds it gone then', async () => {
    const sha256 = await upload(new TextEncoder().encode('Lieferung, die eben geht\n'))
    // As the deletion of a document takes a file (opengewerk#911): the lock
    // of the file exclusively, then the row of the file goes.
    const taking = await admin.connect()

    try {
      await taking.query('begin')
      await taking.query('select public.file_named_by_a_value($1, $2)', [north.id, sha256])
      await taking.query('set local session_replication_role = replica')
      // The key would take the uploads of the file with it; not so as the replica.
      await taking.query('delete from file_uploads where tenant_id = $1 and sha256 = $2', [
        north.id,
        sha256,
      ])
      await taking.query('delete from files where tenant_id = $1 and sha256 = $2', [
        north.id,
        sha256,
      ])

      const starting = http()
        .post(`/suppliers/${hansa}/imports`)
        .set('x-test-identity', office)
        .send({ files: [{ name: 'DATANORM.001', sha256 }] })
        .then((answer) => answer)

      await waitingFor(admin, taking, starting)
      await taking.query('commit')

      const answer = await starting

      expect([answer.status, (answer.body as { message?: string }).message]).toEqual([
        422,
        'Die Datei DATANORM.001 ist nicht hochgeladen worden.',
      ])
    } finally {
      await taking.query('rollback').catch(() => undefined)
      taking.release()
    }
  })

  it('is refused for files that were not uploaded, and for a charset it does not know', async () => {
    const missing = await send(
      'post',
      `/suppliers/${hansa}/imports`,
      { files: [{ name: 'DATANORM.001', sha256: 'a'.repeat(64) }] },
      422,
    )
    expect(missing.message).toBe('Die Datei DATANORM.001 ist nicht hochgeladen worden.')

    await send(
      'post',
      `/suppliers/${hansa}/imports`,
      { files: [{ name: 'DATANORM.001', sha256: await upload(catalogue) }], charset: 'latin-9' },
      400,
    )
    await send('post', `/suppliers/${hansa}/imports`, { files: [] }, 400)
  })

  /**
   * Each file named was read and held on its own, so one upload of the
   * largest size named twenty times was twenty copies in memory.
   */
  it('is refused when it names the same file twice', async () => {
    const sha256 = await upload(catalogue)
    const twice = await send(
      'post',
      `/suppliers/${hansa}/imports`,
      {
        files: [
          { name: 'DATANORM.001', sha256 },
          { name: 'DATANORM.002', sha256 },
        ],
      },
      400,
    )

    expect(twice.message).toBe('Jede Datei lässt sich in einem Import nur einmal nennen.')
  })

  it('is refused for a file somebody else stored, until an import in reach names it or the person stores it too', async () => {
    const colleague = JSON.stringify({ userId: 'kollegin', tenantId: north.id, roles: ['office'] })
    const start = (sha256: string, who: string, status: number) =>
      send(
        'post',
        `/suppliers/${hansa}/imports`,
        { files: [{ name: 'DATANORM.001', sha256 }] },
        status,
        who,
      )

    // Stored by somebody else and named by no import: as if never stored.
    const named = await upload(new TextEncoder().encode('Lieferung aus dem Büro\n'))
    const refused = await start(named, colleague, 422)

    expect(refused.message).toBe('Die Datei DATANORM.001 ist nicht hochgeladen worden.')

    // Once an import names it, whoever sees that import may read it again.
    await start(named, office, 202)
    await imports.settled()
    await start(named, colleague, 202)
    await imports.settled()

    // Stored by somebody else, and then by the person as well.
    const twice = new TextEncoder().encode('Zweite Lieferung aus dem Büro\n')
    const sha256 = await upload(twice)

    await start(sha256, colleague, 422)
    await upload(twice, colleague)
    await start(sha256, colleague, 202)
    await imports.settled()
  })

  it('fails with a sentence for files that are no DATANORM', async () => {
    const letter = await preview([{ name: 'liesmich.txt', bytes: cp850(['Viel Erfolg!']) }])

    expect(letter).toMatchObject({ status: 'failed', summary: null })
    expect(letter.problem).toMatch(/keine DATANORM-Datei/)
  })

  it('waits while another import runs, and a restart ends one it cut off', async () => {
    const { rows } = await admin.query<{ id: string }>(
      `insert into article_imports (tenant_id, supplier_id, status, files, valid_from)
       values ($1, $2, 'applying', '[]', '2026-10-01') returning id`,
      [north.id, hansa],
    )
    const cutOff = rows[0]?.id ?? ''

    const waiting = await send(
      'post',
      `/suppliers/${hansa}/imports`,
      { files: [{ name: 'DATANORM.001', sha256: await upload(catalogue) }] },
      409,
    )
    expect(waiting.message).toBe(
      'Es läuft schon ein Import. Erst wenn er gelesen oder übernommen ist, lässt sich ein weiterer starten.',
    )

    await endInterruptedImports(database)

    const ended = (await get(`/suppliers/${hansa}/imports/${cutOff}`)) as ArticleImport

    expect(ended).toMatchObject({
      status: 'failed',
      problem:
        'Der Server wurde während der Übernahme neu gestartet. Übernommen wurde nichts, ' +
        'die Artikel sind, wie sie waren.',
    })
  })

  it('belongs to the owner and the office of its business', async () => {
    await get(`/suppliers/${hansa}/imports`, technician, 403)
    await send('post', `/suppliers/${hansa}/imports`, { files: [] }, 403, technician)
    await get(`/suppliers/${hansa}/imports/${newId<'article-import'>()}`, office, 404)

    const listed = (await get(`/suppliers/${hansa}/imports`)) as ArticleImport[]

    expect(listed.length).toBeGreaterThan(3)
    await get(`/suppliers/${hansa}/imports/${listed[0]?.id ?? ''}`, elsewhere, 404)
    expect(await get(`/suppliers/${hansa}/imports`, elsewhere)).toEqual([])
  })
})

describe('a large delivery', () => {
  it('is read beside the server, which keeps answering meanwhile', async () => {
    // 200,000 articles, about 12 MB: read in the thread of the server, this
    // held every other request for more than a second.
    const lines = ['V 011026' + 'Elektro-Großhandel Hansa'.padEnd(115) + '04EUR']

    for (let index = 0; index < 200_000; index += 1) {
      const number = String(8_000_000 + index)

      lines.push(
        `A;N;${number};00;Artikel ${number};lang genug;1;0;Stck;${String(100 + (index % 900))};RG30;042;;`,
      )
    }

    const bytes = new Uint8Array(Buffer.from(lines.join('\r\n') + '\r\n', 'latin1'))
    const delay = monitorEventLoopDelay({ resolution: 10 })

    delay.enable()

    const read = await preview([{ name: 'DATANORM.001', bytes }])

    delay.disable()

    expect(read.status).toBe('ready')
    expect(read.summary?.articles).toBe(200_000)
    // The longest the server stood still, in milliseconds.
    expect(delay.max / 1_000_000).toBeLessThan(750)

    await send('post', `/suppliers/${hansa}/imports/${read.id}/discard`, {}, 200)
  })

  it('is compared in time with one just taken over, of which the database has no figures yet (#1372)', async () => {
    // Written and read at once, as with a second delivery right after the
    // first: nothing has counted the rows yet, and the plan the database takes
    // for a handful of them went through every metal anew for every link, and
    // through every link for every article a file with prices names.
    const wholesaler = newId()
    const count = 20_000
    const writing = await admin.connect()

    try {
      // Without the change log and the other triggers, which take most of the time.
      await writing.query('begin')
      await writing.query('set local session_replication_role = replica')
      await writing.query('insert into suppliers (id, tenant_id, name) values ($1, $2, $3)', [
        wholesaler,
        north.id,
        'Elektro-Großhandel Weser',
      ])
      await writing.query(
        `insert into articles (tenant_id, number, designation, unit)
           select $1, 'weser-' || n, 'Artikel ' || n, 'piece' from generate_series(1, $2::int) n`,
        [north.id, count],
      )
      await writing.query(
        `insert into supplier_articles (tenant_id, article_id, supplier_id, supplier_number)
           select tenant_id, id, $2, number from articles
            where tenant_id = $1 and number like 'weser-%'`,
        [north.id, wholesaler],
      )
      await writing.query(
        `insert into supplier_article_metals
           (tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand)
           select tenant_id, id, 'copper', 150, 9600 from supplier_articles where supplier_id = $1`,
        [wholesaler],
      )
      await writing.query(
        `insert into supplier_article_metal_scales
           (tenant_id, supplier_article_id, metal, kilograms, per, from_euros, to_euros, cents)
           select tenant_id, id, 'silver', 1, 1, 100 * n, 100 * n + 100, n
             from supplier_articles, generate_series(2, 1, -1) n where supplier_id = $1`,
        [wholesaler],
      )
      await writing.query(
        `insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents)
           select tenant_id, id, $2, 1500 from articles where tenant_id = $1 and number like 'weser-%'`,
        [north.id, today],
      )

      for (const prices of ['list_prices', 'purchase_prices']) {
        await writing.query(
          `insert into ${prices} (tenant_id, supplier_article_id, valid_from, unit_price_cents)
             select tenant_id, id, $2, 900 from supplier_articles where supplier_id = $1`,
          [wholesaler, today],
        )
      }

      await writing.query('commit')
    } finally {
      // Closed and not kept: one that failed has its transaction open still.
      writing.release(true)
    }

    // A whole catalogue, and a file with prices alone, which names its numbers.
    const read = (numbers: readonly string[] | null) =>
      database.forTenant({ tenantId: north.id }, async (tx) => {
        await tx.execute(sql`set local statement_timeout = '5s'`)

        return holdingsOf(tx, wholesaler as SupplierId, today, numbers)
      })
    const named = Array.from({ length: count }, (_, at) => `weser-${String(at + 1)}`)

    // Each statement takes a few tenths of a second, and those before took minutes.
    const { links } = await read(null)
    const priced = await read(named)

    expect(links.size).toBe(count)
    expect(priced.links).toEqual(links)
    expect(priced.articles.size).toBe(count)
    expect(priced.sellingPrices.size).toBe(count)
    expect(priced.listPrices.size).toBe(count)
    expect(priced.purchasePrices.size).toBe(count)
    expect([...(links.get('weser-1')?.metals ?? [])]).toEqual([
      ['copper', { baseEuros: 150, gramsPerThousand: 9600 }],
      [
        'silver',
        {
          kilograms: 1,
          per: 1,
          steps: [
            { fromEuros: 100, toEuros: 200, cents: 1 },
            { fromEuros: 200, toEuros: 300, cents: 2 },
          ],
        },
      ],
    ])
  })

  /** A cable with a table for its copper, a list and a purchase price, at a supplier of its own. */
  async function cableWithTable(number: string) {
    const wholesaler = newId()
    const article = newId()
    const link = newId()

    await admin.query('insert into suppliers (id, tenant_id, name) values ($1, $2, $3)', [
      wholesaler,
      north.id,
      `Großhandel ${number}`,
    ])
    await admin.query(
      `insert into articles (id, tenant_id, number, designation, unit)
         values ($1, $2, $3, 'Mantelleitung', 'metre')`,
      [article, north.id, number],
    )
    await admin.query(
      `insert into supplier_articles (id, tenant_id, article_id, supplier_id, supplier_number)
         values ($1, $2, $3, $4, $5)`,
      [link, north.id, article, wholesaler, number],
    )
    await admin.query(
      `insert into supplier_article_metal_scales
         (tenant_id, supplier_article_id, metal, kilograms, per, from_euros, to_euros, cents)
         values ($1, $2, 'copper', 100, 100, 0, 1000, 5)`,
      [north.id, link],
    )
    await admin.query(
      `insert into list_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents)
         values ($1, $2, $3, 900)`,
      [north.id, link, today],
    )
    await admin.query(
      `insert into purchase_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents)
         values ($1, $2, $3, 700)`,
      [north.id, link, today],
    )

    return { wholesaler: wholesaler as SupplierId, link }
  }

  it('keeps metals and prices of a link that somebody gives another number meanwhile (#1372)', async () => {
    const { wholesaler, link } = await cableWithTable('ems-2')
    const metals = holdQuery((text) => text.includes('from supplier_article_metals m'))
    const reading = database.forTenant({ tenantId: north.id }, (tx) =>
      holdingsOf(tx, wholesaler, today, ['ems-2']),
    )

    await metals.reached
    await admin.query(`update supplier_articles set supplier_number = 'ems-3' where id = $1`, [
      link,
    ])
    metals.release()

    const { links, listPrices, purchasePrices } = await reading

    expect([...(links.get('ems-2')?.metals.keys() ?? [])]).toEqual(['copper'])
    expect(listPrices.get(link)?.cents).toBe(900)
    expect(purchasePrices.get(link)?.cents).toBe(700)
  })

  it('compares the numbers of more links than a statement takes parameters (#1372)', async () => {
    // None of these links is there, so that all of them count as removed; what
    // matters is that the statement gets as far as that answer.
    const links = Array.from({ length: 70_000 }, (_, at) => ({
      id: newId(),
      articleId: newId(),
      supplierNumber: `viele-${String(at)}`,
      discountGroup: null,
      metals: new Map(),
      main: true,
    }))
    const plan = {
      articles: [],
      links: [],
      discountGroups: [],
      metals: [],
      removedLinks: links.map((link) => link.id),
      listPrices: [],
      purchasePrices: [],
      sellingPrices: [],
    } as unknown as ImportPlan

    await expect(
      database.forTenant({ tenantId: north.id }, (tx) =>
        holdLinks(tx, plan, {
          articles: new Map(),
          links: new Map(links.map((link) => [link.supplierNumber, link])),
          articleMarkups: new Map(),
          listPrices: new Map(),
          purchasePrices: new Map(),
          sellingPrices: new Map(),
        }),
      ),
    ).rejects.toThrow('Während der Übernahme hat jemand den Artikel mit der Nummer viele-0')
  })

  it.each([
    ['the main supplier of an article is taken from it', '7800001'],
    ['the main supplier of an article is deleted', '7800002'],
    ['an article is deleted', '7800003'],
  ] as const)('is taken over while %s, which waits for it (#1372)', async (what, number) => {
    const article = (
      await send(
        'post',
        '/articles',
        { number: `leine-${number}`, designation: 'Mantelleitung', unit: 'metre' },
        201,
      )
    ).id
    const wholesaler = (await send('post', '/suppliers', { name: `Großhandel ${number}` }, 201)).id
    // The first supplier is the main one; the import's takes its place when it goes.
    const main = (
      await send('post', `/articles/${article}/suppliers`, { supplierId: wholesaler }, 201)
    ).id
    const link = (
      await send(
        'post',
        `/articles/${article}/suppliers`,
        { supplierId: hansa, supplierNumber: number },
        201,
      )
    ).id
    const prices = await preview([
      { name: 'DATPREIS.001', bytes: cp850([header('011026'), `P;A;${number};1;99500;0;;;;;;`]) },
    ])
    const path = {
      'the main supplier of an article is taken from it': `/articles/${article}/suppliers/${main}`,
      'the main supplier of an article is deleted': `/suppliers/${wholesaler}`,
      'an article is deleted': `/articles/${article}`,
    }[what]

    await keepListening()

    // All is written, and the entry in the change log is what is left.
    const last = holdQuery(
      (text, values) => text.startsWith('update "article_imports"') && values.includes('applied'),
    )
    const taking = takeOver(prices.id)

    await last.reached

    const removing = http()
      .delete(path)
      .set('x-test-identity', office)
      .then((answer) => answer.status)

    await waitingForProcess(admin, last.holder(), removing)
    last.release()

    expect(await taking).toMatchObject({ status: 'applied', problem: null })
    expect(await removing).toBe(200)
    expect(
      await count('select count(*) from supplier_articles where article_id = $1 and main', [
        article,
      ]),
    ).toBe(what === 'an article is deleted' ? 0 : 1)
    expect(
      await count('select count(*) from list_prices where supplier_article_id = $1', [link]),
    ).toBe(what === 'an article is deleted' ? 0 : 1)
  })

  it('takes the main supplier from an article while somebody takes the other one (#1372)', async () => {
    const article = (
      await send(
        'post',
        '/articles',
        { number: 'leine-7800004', designation: 'Mantelleitung', unit: 'metre' },
        201,
      )
    ).id
    const wholesaler = (await send('post', '/suppliers', { name: 'Großhandel 7800004' }, 201)).id
    // The other link is the older one, which a route holds first.
    const second = (
      await send('post', `/articles/${article}/suppliers`, { supplierId: wholesaler }, 201)
    ).id
    const main = (
      await send(
        'post',
        `/articles/${article}/suppliers`,
        { supplierId: hansa, supplierNumber: '7800004' },
        201,
      )
    ).id

    await send('put', `/articles/${article}/suppliers/${main}/main`, {}, 200)

    const deleted = await preview([
      {
        name: 'DATANORM.002',
        bytes: cp850([header('011026'), 'A;L;7800004;00;Mantelleitung;;1;0;m;145;;;;']),
      },
    ])

    expect(deleted.summary).toMatchObject({ removed: 1 })

    await keepListening()

    const removal = holdQuery((text) => text.startsWith('delete from "supplier_articles"'))
    const taking = takeOver(deleted.id)

    await removal.reached

    const removing = http()
      .delete(`/articles/${article}/suppliers/${second}`)
      .set('x-test-identity', office)
      .then((answer) => answer.status)

    await waitingForProcess(admin, removal.holder(), removing)
    removal.release()

    expect(await taking).toMatchObject({ status: 'applied', problem: null })
    expect(await removing).toBe(200)
    expect(
      await count('select count(*) from supplier_articles where article_id = $1', [article]),
    ).toBe(0)
  })

  it.each([
    ['meanwhile', 'from supplier_article_metals m'],
    ['before it is asked for', `set_config('app.article_import'`],
  ])('leaves nothing at a supplier that somebody deletes %s (#1443)', async (_, statement) => {
    const closing = (await send('post', '/suppliers', { name: 'Schließt gerade' }, 201)).id
    const file = cp850([header('011026'), 'A;N;7800043;00;Mantelleitung;;1;0;m;500;RG30;051;;'])
    const sha256 = createHash('sha256').update(file).digest('hex')

    await put(file, office, sha256, closing).expect(200)

    const path = `/suppliers/${closing}/imports`
    const read = await send('post', path, { files: [{ name: 'DATANORM.001', sha256 }] }, 202)

    await imports.settled()
    await keepListening()

    const reading = holdQuery((text) => text.includes(statement))

    await send('post', `${path}/${read.id}/apply`, {}, 202)
    await reading.reached
    await http().delete(`/suppliers/${closing}`).set('x-test-identity', office).expect(200)
    reading.release()
    await imports.settled()

    const { rows } = await admin.query(
      'select status, problem from article_imports where id = $1',
      [read.id],
    )

    expect(rows).toEqual([
      {
        status: 'failed',
        problem: expect.stringContaining('hat jemand diesen Lieferanten gelöscht') as string,
      },
    ])
    expect(
      await count('select count(*) from supplier_articles where supplier_id = $1', [closing]),
    ).toBe(0)
  })

  it('gives no supplier to an article that somebody deletes meanwhile (#1372)', async () => {
    const article = (
      await send(
        'post',
        '/articles',
        {
          number: 'leine-7800005',
          designation: 'Mantelleitung',
          unit: 'metre',
          ean: '4006381334006',
        },
        201,
      )
    ).id
    // Found by its EAN, so that the import adds the supplier to it.
    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('011026'),
          'A;N;7800005;00;Mantelleitung;;1;0;m;500;RG30;051;;',
          'B;N;7800005; ; ; ;;;;4006381334006; ;0510;0;0; ; ;',
        ]),
      },
    ])

    expect(read.summary).toMatchObject({ linked: 1 })
    await keepListening()

    const metals = holdQuery((text) => text.includes('from supplier_article_metals m'))
    const taking = takeOver(read.id)

    await metals.reached
    await http().delete(`/articles/${article}`).set('x-test-identity', office).expect(200)
    metals.release()

    expect(await taking).toMatchObject({
      status: 'failed',
      problem: expect.stringContaining('den Artikel mit der Nummer 7800005') as string,
    })
    expect(
      await count('select count(*) from supplier_articles where article_id = $1', [article]),
    ).toBe(0)
  })

  it('gives no supplier to an article that loses its EAN meanwhile (#1444)', async () => {
    const article = (
      await send(
        'post',
        '/articles',
        {
          number: 'leine-7800006',
          designation: 'Mantelleitung',
          unit: 'metre',
          ean: '4006381334013',
        },
        201,
      )
    ).id
    // Found by its EAN, so that the import adds the supplier to it.
    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('011026'),
          'A;N;7800006;00;Mantelleitung;;1;0;m;500;RG30;051;;',
          'B;N;7800006; ; ; ;;;;4006381334013; ;0510;0;0; ; ;',
        ]),
      },
    ])

    expect(read.summary).toMatchObject({ linked: 1 })
    await keepListening()

    const metals = holdQuery((text) => text.includes('from supplier_article_metals m'))
    const taking = takeOver(read.id)

    await metals.reached
    await send('patch', `/articles/${article}`, { ean: null }, 200)
    metals.release()

    expect(await taking).toMatchObject({
      status: 'failed',
      problem: expect.stringContaining('den Artikel mit der Nummer 7800006') as string,
    })
    expect(
      await count('select count(*) from supplier_articles where article_id = $1', [article]),
    ).toBe(0)
  })

  /** An article of the business that the import finds by its EAN and gives a selling price. */
  async function pricedByEan(number: string, ean: string) {
    const { id } = await send(
      'post',
      '/articles',
      { number: `eigene-${number}`, designation: 'Mantelleitung', unit: 'metre', ean },
      201,
    )
    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('011026'),
          `A;N;${number};00;Mantelleitung;;1;0;m;500;RG30;051;;`,
          `B;N;${number}; ; ; ;;;;${ean}; ;0510;0;0; ; ;`,
        ]),
      },
    ])

    expect(read.summary).toMatchObject({ linked: 1, sellingPrices: 1 })

    return { article: id, read }
  }

  it.each([
    ['before it writes', '7800011', '4006381334044', true],
    ['while it writes', '7800012', '4006381334051', false],
  ])(
    'gives no supplier to an article whose main one goes %s (#1446)',
    async (_, number, ean, atOnce) => {
      const { article, read: first } = await pricedByEan(number, ean)
      const main = (await send('post', '/suppliers', { name: `Geht bald ${number}` }, 201)).id

      await send('post', `/articles/${article}/suppliers`, { supplierId: main }, 201)
      await keepListening()

      const metals = holdQuery((text) => text.includes('from supplier_article_metals m'))
      const taking = takeOver(first.id)

      await metals.reached

      const deleting = await admin.connect()

      try {
        await deleting.query('begin')
        await deleting.query(`select set_config('app.tenant_id', $1, true)`, [north.id])
        await deleting.query('update suppliers set deleted_at = now() where id = $1', [main])

        if (atOnce) {
          await deleting.query('commit')
          metals.release()
        } else {
          metals.release()
          await waitingFor(admin, deleting, taking)
          await deleting.query('commit')
        }

        expect(await taking).toMatchObject({
          status: 'failed',
          problem: expect.stringContaining(
            `der Hauptlieferant des Artikels eigene-${number} geändert`,
          ) as string,
        })
      } finally {
        await deleting.query('rollback')
        deleting.release()
      }

      expect(
        await count('select count(*) from supplier_articles where article_id = $1', [article]),
      ).toBe(0)
    },
  )

  it('takes a supplier from an article that had no main one before (#1446)', async () => {
    const { id: article } = await send(
      'post',
      '/articles',
      { number: 'eigene-7800014', designation: 'Mantelleitung', unit: 'metre' },
      201,
    )
    const second = (await send('post', '/suppliers', { name: 'Bleibt übrig' }, 201)).id

    await send(
      'post',
      `/articles/${article}/suppliers`,
      { supplierId: hansa, supplierNumber: '7800014' },
      201,
    )
    await send('post', `/articles/${article}/suppliers`, { supplierId: second }, 201)
    // As two at once left it before 0210.
    await admin.query('update supplier_articles set main = false where article_id = $1', [article])

    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([header('011026'), 'A;L;7800014;00;Mantelleitung;;1;0;m;145;;;;']),
      },
    ])

    expect(await takeOver(read.id)).toMatchObject({ status: 'applied', problem: null })
    expect(
      await count('select count(*) from supplier_articles where article_id = $1', [article]),
    ).toBe(1)
  })

  it('leaves an article a main supplier that somebody gives another one meanwhile (#1446)', async () => {
    const { id: article } = await send(
      'post',
      '/articles',
      { number: 'eigene-7800013', designation: 'Mantelleitung', unit: 'metre' },
      201,
    )
    const second = (await send('post', '/suppliers', { name: 'Kommt dazu' }, 201)).id

    await send(
      'post',
      `/articles/${article}/suppliers`,
      { supplierId: hansa, supplierNumber: '7800013' },
      201,
    )

    const read = await preview([
      {
        name: 'DATANORM.001',
        bytes: cp850([header('011026'), 'A;L;7800013;00;Mantelleitung;;1;0;m;145;;;;']),
      },
    ])

    expect(read.summary).toMatchObject({ removed: 1 })
    await keepListening()

    const last = holdQuery(
      (text, values) => text.startsWith('update "article_imports"') && values.includes('applied'),
    )
    const taking = takeOver(read.id)

    await last.reached
    // The one the import removes is still there for it.
    await send('post', `/articles/${article}/suppliers`, { supplierId: second }, 201)
    last.release()

    expect(await taking).toMatchObject({
      status: 'failed',
      problem: expect.stringContaining('der Hauptlieferant des Artikels eigene-7800013') as string,
    })
    expect(
      await count('select count(*) from supplier_articles where article_id = $1 and main', [
        article,
      ]),
    ).toBe(1)
  })

  it('says so when somebody enters a price for the very day (#1444)', async () => {
    const { article, read } = await pricedByEan('7800007', '4006381334020')

    await keepListening()

    const writing = holdQuery((text) => text.includes('insert into "article_prices"'))
    const taking = takeOver(read.id)

    await writing.reached
    await admin.query(`select set_config('app.tenant_id', $1, false)`, [north.id])
    await admin.query(
      `insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents)
 values ($1, $2, $3, 777)`,
      [north.id, article, read.validFrom],
    )
    writing.release()

    expect(await taking).toMatchObject({
      status: 'failed',
      problem: expect.stringContaining('Preise, Aufschläge oder Lieferanten') as string,
    })
  })

  it('says so when it and a price entered by hand wait for each other (#1444)', async () => {
    const { article, read } = await pricedByEan('7800008', '4006381334037')

    const last = holdQuery(
      (text, values) => text.startsWith('update "article_imports"') && values.includes('applied'),
    )
    const taking = takeOver(read.id)

    await last.reached

    // The price takes the counter of the sync and waits for the day, which the
    // import has written; the import then waits for the counter.
    const entering = await admin.connect()

    try {
      await entering.query('begin')
      await entering.query(`select set_config('app.tenant_id', $1, true)`, [north.id])

      const entered = entering.query(
        `insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents)
 values ($1, $2, $3, 777)`,
        [north.id, article, read.validFrom],
      )

      await waitingForProcess(admin, last.holder(), entered)
      // PostgreSQL looks for a circle once, a second after a wait began: the
      // price has looked by then, so that the import is the one broken off.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      last.release()
      await entered
      await entering.query('commit')

      expect(await taking).toMatchObject({
        status: 'failed',
        problem: expect.stringContaining('Preise, Aufschläge oder Lieferanten') as string,
      })
    } finally {
      await entering.query('rollback').catch(() => undefined)
      entering.release()
    }
  })

  it.each([
    ['gives another number', '7700001', `supplier_number = '7700002'`],
    ['takes the main supplier from', '7700003', 'main = false'],
  ])(
    'writes no price to an article that somebody %s meanwhile (#1372)',
    async (_, number, change) => {
      const article = (
        await send(
          'post',
          '/articles',
          { number: `ems-${number}`, designation: 'Mantelleitung', unit: 'metre' },
          201,
        )
      ).id
      const link = (
        await send(
          'post',
          `/articles/${article}/suppliers`,
          { supplierId: hansa, supplierNumber: number },
          201,
        )
      ).id
      const prices = await preview([
        { name: 'DATPREIS.001', bytes: cp850([header('011026'), `P;A;${number};1;99500;0;;;;;;`]) },
      ])

      expect(prices.summary).toMatchObject({ articles: 1, updated: 1 })
      await admin.query(
        `insert into list_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents)
         values ($1, $2, $3, 900)`,
        [north.id, link, prices.validFrom],
      )

      const editing = await admin.connect()

      try {
        // Not committed yet when the takeover reads the link, which is as it was
        // for it, and has to wait for what comes of it before it writes.
        // Without the change log, at which the start of the takeover would wait.
        await editing.query('begin')
        await editing.query('set local session_replication_role = replica')
        await editing.query(`update supplier_articles set ${change} where id = $1`, [link])

        const taking = takeOver(prices.id)

        await waitingFor(admin, editing, taking)
        await editing.query('commit')

        expect(await taking).toMatchObject({
          status: 'failed',
          problem:
            `Während der Übernahme hat jemand den Artikel mit der Nummer ${number} bei diesem ` +
            'Lieferanten geändert oder entfernt. Übernommen wurde nichts; wird der Import neu ' +
            'eingelesen, gilt der neue Stand.',
        })
      } finally {
        await editing.query('rollback').catch(() => undefined)
        editing.release()
      }

      expect(
        await count(
          'select unit_price_cents as count from list_prices where supplier_article_id = $1',
          [link],
        ),
      ).toBe(900)
    },
  )

  it('sees a metal that somebody turns from a table into a base and a weight meanwhile (#1372)', async () => {
    const { wholesaler, link } = await cableWithTable('ems-1')
    const editing = await admin.connect()

    try {
      // The lock stops the reader at the tables; the base and the weight are
      // there once it goes on, and whatever it read before that was too early.
      await editing.query('begin')
      await editing.query('lock table supplier_article_metal_scales in access exclusive mode')

      const reading = database.forTenant({ tenantId: north.id }, (tx) =>
        holdingsOf(tx, wholesaler, today),
      )

      await waitingFor(admin, editing, reading)
      await editing.query(
        'delete from supplier_article_metal_scales where supplier_article_id = $1',
        [link],
      )
      await editing.query(
        `insert into supplier_article_metals
           (tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand)
           values ($1, $2, 'copper', 150, 43000)`,
        [north.id, link],
      )
      await editing.query('commit')

      expect([...((await reading).links.get('ems-1')?.metals ?? [])]).toEqual([
        ['copper', { baseEuros: 150, gramsPerThousand: 43000 }],
      ])
    } finally {
      await editing.query('rollback').catch(() => undefined)
      editing.release()
    }
  })
})
