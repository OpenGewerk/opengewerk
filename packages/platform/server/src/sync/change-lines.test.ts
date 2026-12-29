import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { HttpException } from '@nestjs/common'
import type { TenantId } from '@opengewerk/platform-domain'
import { unattendedHeader } from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FoundIdentity } from '../api/identity.js'
import { type ProbeFoundation, probeFoundation } from '../authentication/probe-application.js'
import { Database } from '../database/database.js'
import { ChangeLines, type LineKeeping } from './change-lines.js'
import { probeSyncMade } from './probe-sync.js'

/**
 * The line a page holds to hear at once that something changed
 * (opengewerk#1460), over real connections: what a proxy and a browser get is
 * the bytes, and when.
 */

const north = { id: '01920000-0000-7000-8000-00000000e001' as TenantId, name: 'Nord' }
const south = { id: '01920000-0000-7000-8000-00000000e002' as TenantId, name: 'Süd' }

let foundation: ProbeFoundation
let admin: Pool
let database: Database
let server: Server
let lines: ChangeLines
/** Who the session of an account stands for by now; null once it has ended. */
let sessions: Map<string, TenantId | null>
let asked: Record<string, unknown>[]

/** Quick enough for a test, and with the same proportions as the real ones. */
const quick: LineKeeping = { looksEvery: 20, speaksEvery: 200, mostPerAccount: 3 }

const identityOf = (userId: string, tenantId: TenantId) =>
  ({ userId, tenantId, rights: [], reason: 'probe' }) as unknown as FoundIdentity

async function serve(keeping: LineKeeping = quick) {
  lines = new ChangeLines(
    database,
    {
      identify: (request: unknown) => {
        const { headers } = request as { headers: Record<string, string> }
        const userId = headers['x-user'] ?? ''
        const tenantId = sessions.get(userId)

        asked.push(headers)

        return Promise.resolve(tenantId ? identityOf(userId, tenantId) : null)
      },
      authenticate: () => Promise.resolve(null),
    },
    keeping,
  )
  server = createServer((incoming, response) => {
    const userId = String(incoming.headers['x-user'])
    const tenantId = sessions.get(userId) ?? north.id

    lines.listen(identityOf(userId, tenantId), incoming, response).catch((error: unknown) => {
      response.writeHead(error instanceof HttpException ? error.getStatus() : 500).end()
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
}

/** Opens a line and gathers what comes over it. */
async function open(userId: string) {
  const { port } = server.address() as AddressInfo
  const hangUp = new AbortController()
  const answer = await fetch(`http://127.0.0.1:${String(port)}/`, {
    headers: { 'x-user': userId },
    signal: hangUp.signal,
  })
  const heard: string[] = []
  const line = { answer, heard, ended: false, hangUp }

  void (async () => {
    const reader = answer.body?.pipeThrough(new TextDecoderStream()).getReader()
    // A word ends with an empty line, wherever the connection cuts it.
    let rest = ''

    try {
      for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
        const words = (rest + read.value).split('\n\n')

        rest = words.pop() ?? ''
        heard.push(...words)
      }
    } catch {
      // Hung up here.
    }

    line.ended = true
  })()

  return line
}

/** Something of the tenant changes, as any process of the instance would do it. */
let members = 0
async function change(tenantId: TenantId) {
  members += 1
  await admin.query('insert into auth_users (id, name, email) values ($1, $1, $2)', [
    `neu-${String(members)}`,
    `neu-${String(members)}@example.de`,
  ])
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{member}')",
    [tenantId, `neu-${String(members)}`],
  )
}

const settled = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 5 * quick.looksEvery)
  })

beforeAll(async () => {
  foundation = await probeFoundation(probeSyncMade)
  admin = await foundation.kit.connect()
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
}, 60_000)

beforeEach(async () => {
  await foundation.empty()
  await foundation.tenants(admin, [north, south])
  sessions = new Map([
    ['gustav', north.id],
    ['olga', north.id],
    ['sven', south.id],
  ])
  asked = []
  await serve()
})

afterEach(async () => {
  lines.onModuleDestroy()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

afterAll(async () => {
  await database.close()
  await admin.end()
  foundation.remove()
})

describe('a line on which a page hears of changes', () => {
  it('says the mark at once, and again as soon as something changed', async () => {
    const line = await open('gustav')

    expect(line.answer.headers.get('content-type')).toContain('text/event-stream')
    expect(line.answer.headers.get('x-accel-buffering')).toBe('no')
    expect(line.answer.headers.get('cache-control')).toBe('no-store, no-transform')
    await vi.waitFor(() => {
      expect(line.heard).toHaveLength(1)
    })
    expect(line.heard[0]).toMatch(/^data: \d+\.\d+$/)

    await change(north.id)
    await vi.waitFor(() => {
      expect(new Set(line.heard).size).toBe(2)
    })
  })

  it('tells everybody of the tenant, and nobody of another', async () => {
    const [gustav, olga, sven] = [await open('gustav'), await open('olga'), await open('sven')]

    await change(north.id)
    await vi.waitFor(() => {
      expect([new Set(gustav.heard).size, new Set(olga.heard).size]).toEqual([2, 2])
    })
    await settled()
    expect(new Set(sven.heard).size).toBe(1)
  })

  it('speaks now and then without a change, so that no proxy takes it for dead', async () => {
    const line = await open('gustav')

    await vi.waitFor(() => {
      expect(line.heard.length).toBeGreaterThan(2)
    })
    expect(new Set(line.heard).size).toBe(1)
  })

  it('asks who listens again before each word, and not as a use of the session', async () => {
    const line = await open('gustav')

    await vi.waitFor(() => {
      expect(line.heard.length).toBeGreaterThan(1)
    })
    expect(asked[0]).toMatchObject({ 'x-user': 'gustav', [unattendedHeader]: '1' })
  })

  it.each([
    { name: 'whose session has ended', now: null },
    { name: 'whose session works in another tenant by now', now: south.id },
  ])('ends for somebody $name, without another word', async ({ now }) => {
    const line = await open('gustav')
    const other = await open('olga')

    // Good so far when asked again, which must not stand for the next time.
    await vi.waitFor(() => {
      expect(line.heard.length).toBeGreaterThan(1)
    })
    sessions.set('gustav', now)
    await change(north.id)
    await vi.waitFor(() => {
      expect(line.ended).toBe(true)
    })
    expect(new Set(line.heard).size).toBe(1)
    expect(other.ended).toBe(false)
    expect(lines.open).toBe(1)
  })

  it('is taken off once the page hangs up', async () => {
    const line = await open('gustav')

    expect(lines.open).toBe(1)
    line.hangUp.abort()
    await vi.waitFor(() => {
      expect(lines.open).toBe(0)
    })
  })

  it('is refused to an account that holds too many, and to nobody else', async () => {
    for (let held = 0; held < quick.mostPerAccount; held += 1) {
      expect((await open('gustav')).answer.status).toBe(200)
    }

    expect((await open('gustav')).answer.status).toBe(429)
    expect((await open('olga')).answer.status).toBe(200)
  })

  it('ends when the server closes, and none opens after that', async () => {
    const line = await open('gustav')

    lines.onModuleDestroy()
    await vi.waitFor(() => {
      expect(line.ended).toBe(true)
    })
    expect(lines.open).toBe(0)
    expect((await open('gustav')).answer.status).toBe(503)
  })

  it('ends where the database does not answer, so that the page asks by itself', async () => {
    const line = await open('gustav')

    vi.spyOn(database, 'forTenant').mockRejectedValueOnce(new Error('gone'))
    await vi.waitFor(() => {
      expect(line.ended).toBe(true)
    })
    expect(lines.open).toBe(0)
  })
})
