import type { INestApplication } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import { changeGivenUp, changeHeader, givenUpHeader } from '@opengewerk/domain'
import { Database, newId, readJsonBodiesOnly } from '@opengewerk/platform-server'
import { request as open } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Pool, PoolClient } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { waitingFor } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * A change whose answer got lost, at a route of the application (#1532): it
 * must not write after a newer one was answered, whether it is already
 * waiting on the server or still on its way there.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const office = as(north.id, 'office')

let admin: Pool
let database: Database
let app: INestApplication
let customer: string

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  // The outbox is read by its route, as on an instance.
  const application = built.createNestApplication<NestExpressApplication>({ bodyParser: false })

  readJsonBodiesOnly(application)
  app = application
  await app.listen(0, '127.0.0.1')
})

beforeEach(async () => {
  const made = await request(app.getHttpServer())
    .post('/customers')
    .set('x-test-identity', office)
    .send({ kind: 'private', name: 'Familie Berg' })
    .expect(201)

  customer = (made.body as { id: string }).id
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

/** Saves a name, as a page does that gave `lost` up before. */
function save(name: string, change: string, lost?: string) {
  return request(app.getHttpServer())
    .patch(`/customers/${customer}`)
    .set('x-test-identity', office)
    .set(changeHeader, change)
    .set(lost === undefined ? {} : { [givenUpHeader]: lost })
    .send({ name })
}

async function stored(): Promise<string | undefined> {
  const { rows } = await admin.query<{ name: string }>('select name from customers where id = $1', [
    customer,
  ])

  return rows[0]?.name
}

/** Holds the row of the customer, as a change does that is not through yet. */
async function holdRow(): Promise<PoolClient> {
  const holder = await admin.connect()

  await holder.query('begin')
  await holder.query('select id from customers where id = $1 for update', [customer])

  return holder
}

describe('a change whose answer got lost', () => {
  it('is through before the next one of the page begins, when it waits on the server', async () => {
    const lost = newId<'change'>()
    const holder = await holdRow()

    try {
      const first = save('Familie Tal', lost).then((answer) => answer)

      await waitingFor(admin, holder, first)

      // Set back to what stood there before: on its own it changes nothing.
      const second = save('Familie Berg', newId<'change'>(), lost).then((answer) => answer)
      const overtaken = await Promise.race([
        second.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
      ])

      expect(overtaken).toBe(false)
      await holder.query('commit')

      expect((await first).status).toBe(200)

      const answer = await second

      expect(answer.status).toBe(200)
      expect(answer.headers[givenUpHeader]).toBe(lost)
    } finally {
      holder.release()
    }

    expect(await stored()).toBe('Familie Berg')
  })

  it('writes nothing any more when it arrives after the next one', async () => {
    const lost = newId<'change'>()

    await save('Familie Berg', newId<'change'>(), lost).expect(200)

    const late = await save('Familie Tal', lost).expect(409)

    expect((late.body as { code: string }).code).toBe(changeGivenUp)
    expect(await stored()).toBe('Familie Berg')
  })

  it('has come to an end before the page reads anew', async () => {
    const lost = newId<'change'>()
    const holder = await holdRow()

    try {
      const first = save('Familie Tal', lost).then((answer) => answer)

      await waitingFor(admin, holder, first)

      const read = request(app.getHttpServer())
        .get('/customers')
        .set('x-test-identity', office)
        .set(givenUpHeader, lost)
        .then((answer) => answer)

      await new Promise((resolve) => setTimeout(resolve, 300))
      await holder.query('commit')
      await first

      const customers = (await read).body as { id: string; name: string }[]

      expect(customers.find(({ id }) => id === customer)?.name).toBe('Familie Tal')
    } finally {
      holder.release()
    }
  })

  it('holds up no outbox while it is still on its way, and is refused should the rest arrive', async () => {
    const lost = newId<'change'>()
    const outbox = JSON.stringify({ deviceId: newId<'device'>(), operations: [] })
    const headers = {
      'x-test-identity': office,
      'Content-Type': 'application/json',
    }
    let first: { status: number | undefined; body: string } | undefined
    const sending = open({
      port: (app.getHttpServer().address() as AddressInfo).port,
      host: '127.0.0.1',
      path: '/sync',
      method: 'POST',
      headers: { ...headers, 'Content-Length': outbox.length, [changeHeader]: lost },
    })
    const answered = new Promise<void>((resolve, reject) => {
      sending.on('error', reject)
      sending.on('response', (response) => {
        let body = ''

        response.setEncoding('utf8')
        response.on('data', (part: string) => (body += part))
        response.on('end', () => {
          first = { status: response.statusCode, body }
          resolve()
        })
      })
    })

    sending.write(outbox.slice(0, 10))
    // Long enough for its route to begin reading.
    await new Promise((resolve) => setTimeout(resolve, 300))

    const asked = performance.now()

    await request(app.getHttpServer())
      .post('/sync')
      .set(headers)
      .set(changeHeader, newId<'change'>())
      .set(givenUpHeader, lost)
      .send(outbox)
      .expect(({ status, headers }) => {
        expect(status).toBeLessThan(300)
        expect(headers[givenUpHeader]).toBe(lost)
      })
    expect(performance.now() - asked).toBeLessThan(5000)

    sending.end(outbox.slice(10))
    await answered
    expect(first?.status).toBe(409)
    expect((JSON.parse(first?.body ?? '{}') as { code: string }).code).toBe(changeGivenUp)
  })

  it('of another account is nobody else’s to give up', async () => {
    const change = newId<'change'>()

    await request(app.getHttpServer())
      .get('/customers')
      .set(
        'x-test-identity',
        JSON.stringify({ userId: 'somebody-else', tenantId: north.id, roles: ['office'] }),
      )
      .set(givenUpHeader, change)
      .expect(200)
    await save('Familie Tal', change).expect(200)
  })

  it('leaves a request that names nothing as it was', async () => {
    const answer = await request(app.getHttpServer())
      .patch(`/customers/${customer}`)
      .set('x-test-identity', office)
      .send({ name: 'Familie Tal' })
      .expect(200)

    expect(answer.headers[givenUpHeader]).toBeUndefined()
  })
})
