import { request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { HttpException } from '@nestjs/common'
import express, { type Request } from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { bodiesWait, bodyReadLimits, bodyReads } from './body-reads.js'
import { identityProperty, type RequestIdentity, type RequestWithIdentity } from './identity.js'

/**
 * A route nobody signs in to that names the holder of its body, and one that
 * leaves it to the account signed in. The keys come from the path here; they
 * stand in for a set a real route checked before (a tenant that exists, the
 * address a request came from), and a real route never takes them as a
 * request writes them.
 */
const app = express()

// Signed in as whoever the header names, as the guard would put it.
app.use((req, _response, next) => {
  const who = req.header('x-signed-in')

  if (who !== undefined) {
    ;(req as RequestWithIdentity)[identityProperty] = {
      tenantId: `tenant-${who}`,
      userId: who,
    } as unknown as RequestIdentity
  }

  next()
})

async function answer(work: () => Promise<Buffer | null>, response: express.Response) {
  try {
    const body = await work()

    response.status(200).json({ bytes: body?.byteLength ?? null })
  } catch (error) {
    if (error instanceof HttpException) {
      response.status(error.getStatus()).json(error.getResponse())
    } else {
      response.status(500).end()
    }
  }
}

app.put('/held/:tenant/:account', (req: Request<{ tenant: string; account: string }>, response) => {
  const holder = { tenant: req.params.tenant, account: req.params.account }

  // As much as a holder may send, the most a route may let it.
  void answer(() => bodyReads.read(req, bodyReads.limits.namedAccountBytes, holder), response)
})

app.put('/signed', (req, response) => {
  void answer(() => bodyReads.read(req, 1_000_000), response)
})

let server: Server

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => {
      resolve(listening)
    })
  })
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

/** A request to `path` that announces `length` bytes, sends ten of them and holds the rest. */
function held(path: string, length: number) {
  const { port } = server.address() as AddressInfo
  const sent = httpRequest({
    host: '127.0.0.1',
    port,
    method: 'PUT',
    path,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(length) },
  })

  sent.on('error', () => undefined)
  sent.write(Buffer.alloc(10, 0x48))

  return sent
}

interface Said {
  status: number
  message?: string
}

/** What uploading `bytes` bytes to `path` answers, once. */
async function once(path: string, bytes = 100, who?: string): Promise<Said> {
  const sending = request(server).put(path).set('Content-Type', 'application/octet-stream')

  if (who !== undefined) {
    sending.set('x-signed-in', who)
  }

  return sending.send(Buffer.alloc(bytes, 0x49)).then(
    (reply) => ({ status: reply.status, message: (reply.body as { message?: string }).message }),
    () => ({ status: 0 }),
  )
}

/** What uploading `bytes` bytes to `path` answers, tried until it is `wanted` or a second has passed. */
async function until(wanted: number, path: string, bytes = 100, who?: string): Promise<Said> {
  let said: Said = { status: 0 }

  for (let attempt = 0; attempt < 50 && said.status !== wanted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    said = await once(path, bytes, who)
  }

  return said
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

describe('a body read for the holder its route names', () => {
  it('counts against that holder, not against everybody nobody signed in', async () => {
    await within({ namedAccountBytes: 1_000, namedTenantBytes: 10_000 }, async () => {
      const first = held('/held/north/anna', 1_000)

      try {
        // Anna holds all her account may.
        expect((await until(429, '/held/north/anna')).status).toBe(429)
        // Another sender of the same route is read meanwhile, and so is a
        // request nobody signed in to that names no holder.
        expect((await until(200, '/held/north/ben')).status).toBe(200)
        expect((await until(200, '/signed')).status).toBe(200)
      } finally {
        first.destroy()
      }
    })
  })

  it('counts against the tenant the route names', async () => {
    await within({ namedAccountBytes: 1_000, namedTenantBytes: 1_500 }, async () => {
      const first = held('/held/north/anna', 1_000)

      try {
        // Ben's 600 bytes fit his account, not beside Anna's in their tenant.
        expect((await until(429, '/held/north/ben', 600)).status).toBe(429)
        expect((await until(200, '/held/south/ben', 600)).status).toBe(200)
        expect((await until(200, '/signed', 600)).status).toBe(200)
      } finally {
        first.destroy()
      }
    })
  })

  it('holds no more for all holders routes name than their own share, while the accounts signed in are read', async () => {
    await within(
      { namedAccountBytes: 1_000, namedTenantBytes: 10_000, namedBytes: 1_500 },
      async () => {
        const first = held('/held/north/anna', 1_000)

        try {
          // Another tenant and another account, but no room left in the share.
          expect((await until(429, '/held/south/carl', 600)).status).toBe(429)
          expect((await until(200, '/signed', 600, 'erik')).status).toBe(200)
          expect((await until(200, '/signed', 600)).status).toBe(200)
        } finally {
          first.destroy()
        }
      },
    )
  })

  it('keeps room beside a holder that holds all it may, with the limits it ships with', async () => {
    // The limits as shipped, only without the wait after a cut.
    await within({}, async () => {
      const first = held('/held/north/ida', bodyReadLimits.namedAccountBytes)

      try {
        expect((await until(429, '/held/north/ida')).status).toBe(429)
        // Another holder of the same tenant, and one of another.
        expect((await until(200, '/held/north/jan')).status).toBe(200)
        expect((await until(200, '/held/south/kai')).status).toBe(200)
      } finally {
        first.destroy()
      }
    })
  })

  it('leaves each of its limits room for a largest body beside the one below it', () => {
    const { namedAccountBytes, namedTenantBytes, namedBytes } = bodyReadLimits

    expect(namedTenantBytes).toBeGreaterThanOrEqual(2 * namedAccountBytes)
    expect(namedBytes).toBeGreaterThanOrEqual(namedTenantBytes + namedAccountBytes)
  })

  it('refuses a route that lets a holder send more than one may hold', async () => {
    const holder = { tenant: 'north', account: 'lena' }

    await expect(
      bodyReads.read({} as Request, bodyReadLimits.namedAccountBytes + 1, holder),
    ).rejects.toThrow(/at most/)
  })

  it('never counts a holder of a route against the tenant signed in that bears its name', async () => {
    await within(
      { accountBytes: 1_000, tenantBytes: 1_500, namedAccountBytes: 1_000 },
      async () => {
        const first = held('/held/tenant-x/203.0.113.7', 1_000)

        try {
          expect((await until(429, '/held/tenant-x/203.0.113.7')).status).toBe(429)
          // X signed in, of the tenant "tenant-x", has the room of that tenant.
          expect((await until(200, '/signed', 600, 'x')).status).toBe(200)
        } finally {
          first.destroy()
        }
      },
    )
  })

  it('makes only the holder wait whose body was cut off', async () => {
    await within({ quietMs: 300, waitAfterCutMs: 60_000 }, async () => {
      const stalled = held('/held/north/carla', 1_000)

      try {
        // Ten bytes and then silence: cut off after 300 ms, and Carla waits.
        const told = await until(429, '/held/north/carla')

        expect(told).toEqual({ status: 429, message: bodiesWait })
        expect((await until(200, '/held/north/dana')).status).toBe(200)
        expect((await until(200, '/signed')).status).toBe(200)
      } finally {
        stalled.destroy()
        bodyReads.limits = { ...bodyReads.limits, waitAfterCutMs: 0 }
      }
    })
  })

  it('never makes an account signed in wait whose name a holder of a route bears', async () => {
    await within({ quietMs: 300, waitAfterCutMs: 60_000 }, async () => {
      const stalled = held('/held/north/frida', 1_000)

      try {
        expect(await until(429, '/held/north/frida')).toEqual({ status: 429, message: bodiesWait })
        // Frida signed in is not the holder the route named "frida".
        expect((await until(200, '/signed', 100, 'frida')).status).toBe(200)
      } finally {
        stalled.destroy()
        bodyReads.limits = { ...bodyReads.limits, waitAfterCutMs: 0 }
      }
    })
  })

  it('lets a holder go once its wait is over, though another was cut off twice meanwhile', async () => {
    await within({ quietMs: 300, waitAfterCutMs: 2_000 }, async () => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      // Two reads of Greta's: the first stalls and is cut off at once, the
      // second keeps coming for a while and is cut off after Hanna's.
      const first = held('/held/north/greta', 1_000)
      const second = held('/held/north/greta', 1_000)
      const drip = setInterval(() => {
        second.write(Buffer.alloc(1, 0x47))
      }, 100)

      await pause(100)

      const hanna = held('/held/north/hanna', 1_000)

      try {
        await pause(1_200)
        clearInterval(drip)
        // Greta's second cut comes at about 1.6 s, Hanna's came at about 0.4 s:
        // at 2.8 s Hanna's wait is over and Greta's is not.
        await pause(1_500)
        expect((await once('/held/north/hanna')).status).toBe(200)
        expect(await once('/held/north/greta')).toEqual({ status: 429, message: bodiesWait })
      } finally {
        clearInterval(drip)
        first.destroy()
        second.destroy()
        hanna.destroy()
        bodyReads.limits = { ...bodyReads.limits, waitAfterCutMs: 0 }
      }
    })
  })
})

describe('a body read while the clock of the system jumps (#1162)', () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it('is kept when it comes at its pace and the clock is set forward meanwhile', async () => {
    await within({ quietMs: 300, wholeMs: 3_000 }, async () => {
      vi.useFakeTimers({ toFake: ['Date'] })

      try {
        const { port } = server.address() as AddressInfo
        const bytes = Buffer.alloc(2_000, 0x4a)
        const sent = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PUT',
          path: '/signed',
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(bytes.length),
          },
        })
        const answered = new Promise<number>((resolve) => {
          sent.on('response', (reply) => {
            reply.resume()
            resolve(reply.statusCode ?? 0)
          })
          sent.on('error', () => {
            resolve(0)
          })
        })

        // Two hundred bytes every 100 ms, well ahead of the pace; halfway the
        // clock of the system jumps a minute ahead.
        for (let at = 0; at < bytes.length; at += 200) {
          sent.write(bytes.subarray(at, at + 200))

          if (at === 1_000) {
            vi.setSystemTime(Date.now() + 60_000)
          }

          await pause(100)
        }

        sent.end()
        expect(await answered).toBe(200)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('ends the wait after a cut on time when the clock is set back meanwhile', async () => {
    await within({ quietMs: 300, waitAfterCutMs: 800 }, async () => {
      vi.useFakeTimers({ toFake: ['Date'] })

      const stalled = held('/held/north/mila', 1_000)

      try {
        expect(await until(429, '/held/north/mila')).toEqual({ status: 429, message: bodiesWait })
        vi.setSystemTime(Date.now() - 600_000)
        await pause(1_000)
        expect((await once('/held/north/mila')).status).toBe(200)
      } finally {
        vi.useRealTimers()
        stalled.destroy()
        bodyReads.limits = { ...bodyReads.limits, waitAfterCutMs: 0 }
      }
    })
  })
})
