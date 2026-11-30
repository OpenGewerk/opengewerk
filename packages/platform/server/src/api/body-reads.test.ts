import { request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { HttpException } from '@nestjs/common'
import express, { type Request } from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bodiesWait, bodyReads } from './body-reads.js'

/**
 * A route nobody signs in to that names the holder of its body from its path,
 * under a prefix of its own, and one that leaves it to the account signed in
 * (here: nobody).
 */
const app = express()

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
  const holder = { tenant: `route:${req.params.tenant}`, account: `route:${req.params.account}` }

  void answer(() => bodyReads.read(req, 1_000_000, holder), response)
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

/** What uploading a hundred bytes to `path` answers, tried until it is `wanted` or a second has passed. */
async function until(wanted: number, path: string): Promise<{ status: number; message?: string }> {
  let said = { status: 0 } as { status: number; message?: string }

  for (let attempt = 0; attempt < 50 && said.status !== wanted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    said = await request(server)
      .put(path)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(100, 0x49))
      .then(
        (reply) => ({
          status: reply.status,
          message: (reply.body as { message?: string }).message,
        }),
        () => ({ status: 0 }),
      )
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
    await within({ accountBytes: 1_000, tenantBytes: 10_000, instanceBytes: 100_000 }, async () => {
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
})
