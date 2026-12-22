import type { TenantId } from '@opengewerk/platform-domain'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { type ProbeFoundation, probeFoundation } from '../authentication/probe-application.js'
import { Database, type TenantTransaction } from './database.js'
import { newId } from './identifier.js'
import { asSomebodyElse, secondConnection } from './one-connection.js'

/**
 * A second connection inside a transaction, refused by the setup file of the
 * tests: ten requests that ask for one at once hold every connection of the
 * process and wait for each other.
 */

const north = { tenantId: newId<'tenant'>() as TenantId }

let foundation: ProbeFoundation
let database: Database
let other: Database

beforeAll(async () => {
  foundation = await probeFoundation()
  await foundation.empty()
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
  other = Database.connect(foundation.kit.applicationDatabaseUrl())
}, 60_000)

afterAll(async () => {
  await database.close()
  await other.close()
  foundation.remove()
})

/** Told when a client sends this statement, before the database can answer it. */
function whenSent(statement: 'commit' | 'rollback') {
  const query = Client.prototype.query as (...given: unknown[]) => unknown
  let tell = (): void => undefined
  const sent = new Promise<void>((resolve) => {
    tell = resolve
  })
  const watching = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    ...given: unknown[]
  ) {
    if (given[0] === statement) {
      tell()
    }

    return query.apply(this, given)
  } as never)

  return { sent, stop: () => watching.mockRestore() }
}

const one = async (tx: Pick<TenantTransaction, 'execute'>) =>
  (await tx.execute<{ one: number }>(sql`select 1 as one`)).rows[0]?.one

const ways: readonly (readonly [string, (work: () => Promise<unknown>) => Promise<unknown>])[] = [
  ['a tenant', (work) => database.forTenant(north, work)],
  ['a tenant it reads', (work) => database.readingTenant(north, work)],
  ['the instance', (work) => database.forInstance(work)],
  ['the instance and a tenant', (work) => database.forInstanceAndTenant('probe', work)],
]

describe('a second connection', () => {
  it.each(
    ways.flatMap(([outer, into]) =>
      ways.map(([inner, again]) => [outer, inner, into, again] as const),
    ),
  )('is refused inside a transaction of %s for one of %s', async (_outer, _inner, into, again) => {
    await expect(into(() => again(() => Promise.resolve('read')))).rejects.toThrow(secondConnection)
  })

  it('is refused for another pool of the same process as well', async () => {
    await expect(
      database.forTenant(north, () => other.forTenant(north, (tx) => one(tx))),
    ).rejects.toThrow(secondConnection)
  })

  it('is there once the first transaction is over, and when it failed', async () => {
    expect(await database.forTenant(north, (tx) => one(tx))).toBe(1)
    await expect(
      database.forTenant(north, () => Promise.reject(new Error('refused'))),
    ).rejects.toThrow('refused')
    expect(await database.forTenant(north, (tx) => one(tx))).toBe(1)
  })

  it('is there for two who ask at the same moment', async () => {
    expect(
      await Promise.all([
        database.forTenant(north, (tx) => one(tx)),
        database.forTenant(north, (tx) => one(tx)),
      ]),
    ).toEqual([1, 1])
  })

  it('is there for what a transaction left running, once it is over', async () => {
    let over = (): void => undefined
    const ended = new Promise<void>((resolve) => {
      over = resolve
    })
    let later: Promise<unknown> = Promise.resolve()

    await database.forTenant(north, () => {
      later = ended.then(() => database.forTenant(north, (tx) => one(tx)))

      return Promise.resolve()
    })
    over()
    expect(await later).toBe(1)
  })

  it.each(
    ways.flatMap(([name, into]) =>
      (['commit', 'rollback'] as const).map((ending) => [name, ending, into] as const),
    ),
  )(
    'is refused to what a transaction of %s left running, until its %s is through',
    async (_, ending, into) => {
      const { sent, stop } = whenSent(ending)
      let later: Promise<unknown> = Promise.resolve()

      try {
        await into(() => {
          // Asks once the statement is on its way: its answer cannot be read before.
          later = sent
            .then(() => database.forTenant(north, (tx) => one(tx)))
            .catch((error: unknown) => error)

          return ending === 'commit' ? Promise.resolve() : Promise.reject(new Error('refused'))
        }).catch((error: unknown) => {
          expect(error).toEqual(new Error('refused'))
        })
        expect(await later).toEqual(new Error(secondConnection))
      } finally {
        stop()
      }
    },
  )

  it('is there for somebody else, whom a test lets in between', async () => {
    expect(
      await database.forTenant(north, () =>
        asSomebodyElse(() => database.forTenant(north, (tx) => one(tx))),
      ),
    ).toBe(1)
  })
})
