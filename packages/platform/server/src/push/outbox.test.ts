import type { TenantId } from '@opengewerk/platform-domain'
import { eq, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type ProbeFoundation, probeFoundation } from '../authentication/probe-application.js'
import { Database, type TenantTransaction } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { asSomebodyElse } from '../database/one-connection.js'
import { probePush } from '../database/probe-schema.js'
import { standingInLine } from '../database/test-database.js'
import { holdToTimeLeft, TimeUp } from '../database/time-left.js'
import { holdTenantWrites } from '../database/write-order.js'
import { type PushDraft, pushMaximumAttempts, type PushRow, pushStore } from './outbox.js'
import { aBrowser } from './test-browser.js'

/**
 * The devices and the outbox of push as the foundation keeps them, on the
 * push of an application that is nobody's: the probe application has a front
 * desk and a back office, and tells about parcels and visits. Whom a message
 * reaches, once per cause and device, and when it is tried again or given up
 * on is the same for every application.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Mandant Nord' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Mandant Süd' }

const people = {
  lena: { tenant: north.id, roles: ['lead'] },
  mia: { tenant: north.id, roles: ['member'] },
  sven: { tenant: south.id, roles: ['lead'] },
} as const

type Person = keyof typeof people

const store = pushStore(probePush)
const { pushOptOuts, pushOutbox, pushSubscriptions } = probePush

let foundation: ProbeFoundation
let admin: Pool
let database: Database

const minutes = (count: number) => count * 60_000

/** A session that is signed in until next year, or one that has run out. */
async function aSession(person: Person, over: { readonly ended?: boolean } = {}): Promise<string> {
  const id = `session-${person}-${newId()}`

  await admin.query(
    `insert into auth_sessions (credential_generation, id, token, user_id, expires_at, active_tenant_id, created_at, updated_at)
       values (0, $1, $1, $2, $3, $4, now(), now())`,
    [id, person, over.ended ? '2001-01-01' : '2038-01-01', people[person].tenant],
  )

  return id
}

/** A device of this person that switched push on. */
async function aDevice(
  person: Person,
  over: { readonly entry?: 'front' | 'back'; readonly session?: string | null } = {},
) {
  const tenantId = people[person].tenant
  const sessionId = over.session === undefined ? await aSession(person) : over.session
  const [device] = await database.forTenant({ tenantId }, (tx) =>
    tx
      .insert(pushSubscriptions)
      .values({
        tenantId,
        userId: person,
        sessionId,
        entry: over.entry ?? 'front',
        label: 'Chrome auf Windows',
        endpoint: `https://push.example.com/${person}/${newId()}`,
        ...aBrowser().keys,
      })
      .returning(),
  )

  if (!device) {
    throw new Error('No device was written.')
  }

  return device
}

/** A message about a parcel for Lena, useful for an hour. */
function aDraft(
  over: Partial<PushDraft<'front' | 'back', 'parcel_waiting' | 'visit_announced'>> = {},
): PushDraft<'front' | 'back', 'parcel_waiting' | 'visit_announced'> {
  return {
    kind: 'parcel_waiting',
    cause: `parcel:${newId()}`,
    userId: 'lena',
    text: { title: 'Ein Paket wartet', body: 'Am Empfang wartet ein Paket.' },
    urls: { front: '/empfang', back: '/buero' },
    expiresAt: new Date(Date.now() + minutes(60)),
    ...over,
  }
}

async function messages(tenantId: TenantId = north.id) {
  return database.forTenant({ tenantId }, (tx) => tx.select().from(pushOutbox))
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
}, 60_000)

beforeEach(async () => {
  await admin.query('delete from push_outbox')
  await admin.query('delete from push_subscriptions')
  await admin.query('delete from push_opt_outs')
  await admin.query('delete from auth_sessions')
})

afterAll(async () => {
  await database.close()
  await admin.end()
  foundation.remove()
})

describe('writing a message', () => {
  it('writes one per signed in device of the person, with the link of its entry', async () => {
    const desk = await aDevice('lena', { entry: 'front' })
    const office = await aDevice('lena', { entry: 'back' })
    await aDevice('mia')

    const written = await store.write(database, north.id, aDraft(), new Date())
    const rows = await messages()

    expect(written).toHaveLength(2)
    expect(rows.map((row) => [row.subscriptionId, row.url])).toEqual(
      expect.arrayContaining([
        [desk.id, '/empfang'],
        [office.id, '/buero'],
      ]),
    )
    expect(rows).toHaveLength(2)
  })

  it('writes nothing for a person who switched the occasion off, but the test all the same', async () => {
    await aDevice('lena')
    await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .insert(pushOptOuts)
        .values({ tenantId: north.id, userId: 'lena', occasion: 'parcel_waiting' }),
    )

    expect(await store.write(database, north.id, aDraft(), new Date())).toEqual([])
    expect(
      await store.write(database, north.id, aDraft({ kind: 'visit_announced' }), new Date()),
    ).toHaveLength(1)
    expect(
      await store.write(database, north.id, aDraft({ kind: 'test' }), new Date()),
    ).toHaveLength(1)
  })

  it('writes a message that always comes whatever its person switched off, to a signed in device only', async () => {
    await aDevice('lena')
    await aDevice('mia', { session: await aSession('mia', { ended: true }) })
    await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.insert(pushOptOuts).values([
        { tenantId: north.id, userId: 'lena', occasion: 'parcel_waiting' },
        { tenantId: north.id, userId: 'mia', occasion: 'parcel_waiting' },
      ]),
    )

    expect(await store.write(database, north.id, aDraft(), new Date())).toEqual([])
    expect(
      await store.write(database, north.id, aDraft({ always: true }), new Date()),
    ).toHaveLength(1)
    // Nobody is signed in on the other device: what nobody may miss is still for nobody else.
    expect(
      await store.write(database, north.id, aDraft({ userId: 'mia', always: true }), new Date()),
    ).toEqual([])
  })

  it('writes the test message even where a row says it was switched off', async () => {
    // No route takes the test as an occasion; a row that names it anyway, from
    // a hand in the database or an older version, does not keep a person from
    // seeing that push works.
    await aDevice('lena')
    await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.insert(pushOptOuts).values({ tenantId: north.id, userId: 'lena', occasion: 'test' }),
    )

    expect(
      await store.write(database, north.id, aDraft({ kind: 'test' }), new Date()),
    ).toHaveLength(1)
  })

  it('writes nothing for a device whose session has ended, and to one without a session', async () => {
    await aDevice('lena', { session: await aSession('lena', { ended: true }) })

    expect(await store.write(database, north.id, aDraft(), new Date())).toEqual([])

    await aDevice('lena', { session: null })

    expect(await store.write(database, north.id, aDraft(), new Date())).toHaveLength(1)
  })

  it('asks the application in the writing transaction, and writes nothing when it says no', async () => {
    await aDevice('lena')
    const asked: string[] = []

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          within: (tx) => {
            asked.push(typeof tx.execute)

            return Promise.resolve(false)
          },
        }),
        new Date(),
      ),
    ).toEqual([])
    expect(asked).toHaveLength(1)
    expect(await messages()).toEqual([])

    expect(
      await store.write(
        database,
        north.id,
        aDraft({ within: () => Promise.resolve(true) }),
        new Date(),
      ),
    ).toHaveLength(1)
  })

  it('writes nothing past its until, not even the first read of the devices', async () => {
    // A person with no device: without the first read held to the time, the
    // writing would answer with no messages rather than give up.
    await expect(
      store.write(database, north.id, aDraft({ until: new Date(Date.now() - 1) }), new Date()),
    ).rejects.toBeInstanceOf(TimeUp)
  })

  it('holds a statement to its until, never above the limit of the pool', async () => {
    const [soon, late] = await Promise.all(
      [5_000, 600_000].map((ms) =>
        database.forTenant({ tenantId: north.id }, async (tx) => {
          await holdToTimeLeft(tx, new Date(Date.now() + ms))

          return (await tx.execute(sql`select current_setting('statement_timeout') as limit`))
            .rows[0]
        }),
      ),
    )

    expect(soon?.limit).toMatch(/^(5s|4\d{3}ms)$/)
    expect(late).toEqual({ limit: '2min' })
  })

  it('gives up past its until before it reads the opt-outs', async () => {
    // The occasion switched off: read past the time, it would answer with no
    // messages rather than give up.
    await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .insert(pushOptOuts)
        .values({ tenantId: north.id, userId: 'lena', occasion: 'parcel_waiting' }),
    )

    await expect(
      store.write(database, north.id, aDraft({ until: new Date(Date.now() - 1) }), new Date()),
    ).rejects.toBeInstanceOf(TimeUp)
  })

  it('gives up by its until where two waits, each shorter, add up past it', async () => {
    await aDevice('lena')

    // The opt-outs held, then the devices: each wait shorter than the time
    // the message has, both together longer. Asked before each statement,
    // the second wait gets only what is left.
    // The second one says `always`, which asks no opt-out before it writes.
    for (const [first, second, always] of [
      ['push_opt_outs', 'push_subscriptions', false],
      ['push_subscriptions', 'push_outbox', true],
    ] as const) {
      const one = await admin.connect()
      const two = await admin.connect()

      try {
        await one.query('begin')
        await one.query(`lock table ${first} in access exclusive mode`)
        await two.query('begin')
        await two.query(`lock table ${second} in access exclusive mode`)

        const started = performance.now()
        const writing = store
          .write(
            database,
            north.id,
            aDraft({
              until: new Date(Date.now() + 1_000),
              always,
              // Time spent in the hook: the insert after it gets only what is left.
              ...(always
                ? {
                    within: async () => {
                      await new Promise((resolve) => setTimeout(resolve, 500))

                      return true
                    },
                  }
                : {}),
            }),
            new Date(),
          )
          .then(
            () => 'written',
            (error: unknown) =>
              // Its time, as the database or the check before a statement says it.
              error instanceof TimeUp ||
              /lock timeout|statement timeout/.test(String((error as { cause?: unknown }).cause))
                ? 'given up'
                : `failed: ${String(error)}`,
          )

        // It does wait behind the first lock before that one is let go.
        const pid = Number((await one.query('select pg_backend_pid() as pid')).rows[0]?.pid)
        let behind = false

        for (let tries = 0; tries < 50 && !behind; tries += 1) {
          const waiting = await admin.query(
            `select 1 from pg_stat_activity
              where wait_event_type = 'Lock' and $1 = any(pg_blocking_pids(pid))`,
            [pid],
          )
          behind = (waiting.rowCount ?? 0) > 0

          if (!behind) {
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
        }

        expect(behind, first).toBe(true)
        await new Promise((resolve) => setTimeout(resolve, 700 - (performance.now() - started)))
        await one.query('rollback')

        expect(await writing, first).toBe('given up')
        expect(performance.now() - started, first).toBeLessThan(1_400)
      } finally {
        await one.query('rollback').catch(() => undefined)
        await two.query('rollback').catch(() => undefined)
        one.release()
        two.release()
      }
    }
  })

  it('takes back what the application wrote when it says no', async () => {
    await aDevice('lena')
    let wrote = 0

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          within: async (tx) => {
            await tx
              .insert(pushOptOuts)
              .values({ tenantId: north.id, userId: 'lena', occasion: 'visit_announced' })
            // Written indeed, before the answer takes it back.
            wrote = (await tx.select().from(pushOptOuts)).length

            return false
          },
        }),
        new Date(),
      ),
    ).toEqual([])

    const kept = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.select().from(pushOptOuts),
    )

    expect(wrote).toBe(1)
    expect(kept).toEqual([])
  })

  it('asks the application before the write locks of the tenant, and writes nothing when it says no', async () => {
    await aDevice('lena')
    const order: string[] = []

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          before: () => {
            order.push('before')

            return Promise.resolve(false)
          },
          within: () => {
            order.push('within')

            return Promise.resolve(true)
          },
        }),
        new Date(),
      ),
    ).toEqual([])
    expect(order).toEqual(['before'])
    expect(await messages()).toEqual([])

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          before: () => {
            order.push('before')

            return Promise.resolve(true)
          },
          within: () => {
            order.push('within')

            return Promise.resolve(true)
          },
        }),
        new Date(),
      ),
    ).toHaveLength(1)
    expect(order).toEqual(['before', 'before', 'within'])
  })

  it('takes the write locks of the tenant only once the application was asked first', async () => {
    await aDevice('lena')

    // Another transaction takes the write locks of the tenant while `before`
    // runs, with a short wait: held by the writer already, they would make it
    // fail rather than pass.
    const written = await store.write(
      database,
      north.id,
      aDraft({
        before: async () => {
          await asSomebodyElse(() =>
            database.forTenant({ tenantId: north.id }, async (other) => {
              await other.execute(sql`select set_config('lock_timeout', '2000', true)`)
              await holdTenantWrites(other)
            }),
          )

          return true
        },
      }),
      new Date(),
    )

    expect(written).toHaveLength(1)
  })

  it('asks the application nothing where the device is taken off while it is written', async () => {
    const device = await aDevice('lena')
    let asked = 0

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          // Taken off after the first read, before the write locks.
          before: async () => {
            await admin.query('delete from push_subscriptions where id = $1', [device.id])

            return true
          },
          within: () => {
            asked += 1

            return Promise.resolve(true)
          },
        }),
        new Date(),
      ),
    ).toEqual([])
    expect(asked).toBe(0)
    expect(await messages()).toEqual([])
  })

  it('takes back what the application wrote where every device had the message already', async () => {
    await aDevice('lena')
    const draft = aDraft()
    let wrote = 0

    expect(await store.write(database, north.id, draft, new Date())).toHaveLength(1)
    expect(
      await store.write(
        database,
        north.id,
        {
          ...draft,
          within: async (tx) => {
            await tx
              .insert(pushOptOuts)
              .values({ tenantId: north.id, userId: 'lena', occasion: 'visit_announced' })
            wrote = (await tx.select().from(pushOptOuts)).length

            return true
          },
        },
        new Date(),
      ),
    ).toEqual([])

    const kept = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.select().from(pushOptOuts),
    )

    expect(wrote).toBe(1)
    expect(kept).toEqual([])
  })

  it('writes nothing for an occasion switched off after the first read, and asks nothing', async () => {
    await aDevice('lena')
    let asked = 0

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          before: async () => {
            await admin.query(
              `insert into push_opt_outs (tenant_id, user_id, occasion) values ($1, 'lena', 'parcel_waiting')`,
              [north.id],
            )

            return true
          },
          within: () => {
            asked += 1

            return Promise.resolve(true)
          },
        }),
        new Date(),
      ),
    ).toEqual([])
    expect(asked).toBe(0)
    expect(await messages()).toEqual([])
  })

  it('asks the application nothing where no device is reached', async () => {
    let asked = 0

    expect(
      await store.write(
        database,
        north.id,
        aDraft({
          within: () => {
            asked += 1

            return Promise.resolve(true)
          },
        }),
        new Date(),
      ),
    ).toEqual([])
    expect(asked).toBe(0)
  })

  it('takes back what the application wrote when the messages cannot be written', async () => {
    await aDevice('lena')

    await expect(
      store.write(
        database,
        north.id,
        aDraft({
          expiresAt: new Date(Number.NaN),
          within: async (tx) => {
            await tx
              .insert(pushOptOuts)
              .values({ tenantId: north.id, userId: 'lena', occasion: 'visit_announced' })

            return true
          },
        }),
        new Date(),
      ),
    ).rejects.toThrow()

    const kept = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.select().from(pushOptOuts),
    )

    expect(kept).toEqual([])
    expect(await messages()).toEqual([])
  })

  it('writes once per cause and device, however often it is asked', async () => {
    await aDevice('lena')
    const draft = aDraft()

    expect(await store.write(database, north.id, draft, new Date())).toHaveLength(1)
    expect(await store.write(database, north.id, draft, new Date())).toEqual([])
  })
})

describe('a message waiting', () => {
  it('is claimed with its device when it is due, and not once it would come too late', async () => {
    const device = await aDevice('lena')
    const now = new Date(Date.now() + 1_000)
    const [due] = await store.write(database, north.id, aDraft(), now)
    await store.write(database, north.id, aDraft({ expiresAt: new Date(now.getTime() - 1) }), now)

    const claimed = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.claimDue(tx, now),
    )

    expect(claimed.map((entry) => [entry.message.id, entry.subscription.id])).toEqual([
      [due, device.id],
    ])
    expect(claimed[0]?.message.attempts).toBe(1)
  })

  it('is not put back by the failure of an attempt a later one overtook', async () => {
    await aDevice('lena')
    const [id] = await store.write(
      database,
      north.id,
      aDraft({ expiresAt: new Date(Date.now() + minutes(60)) }),
      new Date(),
    )
    const [first] = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.claimDue(tx, new Date(Date.now() + 1_000)),
    )
    // Its claim runs out, and the next pass claims and sends it.
    const [second] = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.claimDue(tx, new Date(Date.now() + minutes(15))),
    )

    if (!first || !second) {
      throw new Error('Nothing was claimed.')
    }

    expect(second.message.id).toBe(id)
    await database.forTenant({ tenantId: north.id }, (tx) =>
      store.markSent(tx, second.message.id, new Date()),
    )

    expect(
      await database.forTenant({ tenantId: north.id }, (tx) =>
        store.markFailed(
          tx,
          first.message,
          { reason: 'Der Push-Dienst antwortete mit 503.', permanent: false, afterSeconds: null },
          new Date(),
        ),
      ),
    ).toBe('overtaken')
    expect((await messages()).find((row) => row.id === id)?.status).toBe('sent')
  })

  it('is not claimed by its name once a pass claimed it', async () => {
    await aDevice('lena')
    const [id] = await store.write(database, north.id, aDraft(), new Date())
    // A pass took it a moment before the route that wrote it asks.
    const passed = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.claimDue(tx, new Date(Date.now() + 1_000)),
    )

    expect(passed.map((entry) => entry.message.id)).toEqual([id])
    expect(
      await database.forTenant({ tenantId: north.id }, (tx) =>
        store.claimDue(tx, new Date(), id ? [id] : []),
      ),
    ).toEqual([])
  })

  it('goes to the entry its device has as it is written, not as it was read', async () => {
    const device = await aDevice('lena', { entry: 'front' })
    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A logged change that holds the write locks of the tenant, and signs the
    // browser up again for the office before it ends.
    const changing = database.forTenant({ tenantId: north.id }, async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
      await tx
        .update(pushSubscriptions)
        .set({ entry: 'back' })
        .where(eq(pushSubscriptions.id, device.id))
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    const writing = store.write(database, north.id, aDraft(), new Date())

    try {
      await standingInLine(admin, 1)
    } finally {
      release()
      await Promise.allSettled([changing, writing])
    }

    expect(await writing).toHaveLength(1)
    expect((await messages()).map((row) => row.url)).toEqual(['/buero'])
  })

  it('is claimed at once when it is named, whatever the clock says', async () => {
    await aDevice('lena')
    const [first] = await store.write(database, north.id, aDraft(), new Date())
    await store.write(database, north.id, aDraft(), new Date())
    const long = new Date(Date.now() - minutes(60))

    const claimed = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.claimDue(tx, long, first ? [first] : []),
    )

    expect(claimed.map((entry) => entry.message.id)).toEqual([first])
  })

  it('taken off a second time waits for no logged change of the tenant', async () => {
    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change: it holds the write locks of the tenant until it ends.
    const changing = database.forTenant({ tenantId: north.id }, async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    // A device another pass took off before.
    const forgetting = database.forTenant({ tenantId: north.id }, (tx) =>
      store.forget(tx, newId() as PushRow['subscriptionId']),
    )
    let waited: 'done' | 'waiting'

    try {
      waited = await Promise.race([
        forgetting.then(() => 'done' as const),
        new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
      ])
    } finally {
      // Both transactions end, whatever the other did.
      release()
      await Promise.allSettled([changing, forgetting])
    }

    expect(waited).toBe('done')
  })

  it('is looked for without waiting for a logged change of the tenant while none is due', async () => {
    await aDevice('lena')
    // Due from now on, and the claim asks as things stood a minute ago.
    expect(await store.write(database, north.id, aDraft(), new Date())).toHaveLength(1)
    const now = new Date(Date.now() - minutes(1))

    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change: it holds the write locks of the tenant until it ends.
    const changing = database.forTenant({ tenantId: north.id }, async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    const claim = database.forTenant({ tenantId: north.id }, (tx) => store.claimDue(tx, now))
    let waited: readonly string[] | 'waiting'

    try {
      waited = await Promise.race([
        claim.then((rows) => rows.map((row) => row.message.id)),
        new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
      ])
    } finally {
      // Both transactions end, whatever the claim did.
      release()
      await Promise.allSettled([changing, claim])
    }

    expect(waited).toEqual([])
  })

  it('counts its claim from after it waited for the write locks of the tenant', async () => {
    await aDevice('lena')
    const start = new Date(Date.now() + 1_000)
    const [id] = await store.write(
      database,
      north.id,
      aDraft({ expiresAt: new Date(start.getTime() + minutes(60)) }),
      start,
    )
    let time = start

    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change: it holds the write locks of the tenant until it ends.
    const changing = database.forTenant({ tenantId: north.id }, async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    const claim = database.forTenant({ tenantId: north.id }, (tx) => store.claimDue(tx, () => time))

    try {
      await standingInLine(admin, 1)
      // The claim waited longer than a claim lasts.
      time = new Date(start.getTime() + minutes(15))
    } finally {
      // Both transactions end, whatever the claim did.
      release()
      await Promise.allSettled([changing, claim])
    }

    const claimed = await claim

    expect(claimed.map((entry) => entry.message.id)).toEqual([id])
    expect(claimed[0]?.message.nextAttemptAt.getTime()).toBeGreaterThan(time.getTime())
  })

  it('is not given up on as too late without waiting for a logged change while none is', async () => {
    await aDevice('lena')
    // Good for an hour: there, and not late.
    expect(await store.write(database, north.id, aDraft(), new Date())).toHaveLength(1)

    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change: it holds the write locks of the tenant until it ends.
    const changing = database.forTenant({ tenantId: north.id }, async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    // The message is good for an hour: nothing is late now.
    const giving = database.forTenant({ tenantId: north.id }, (tx) =>
      store.giveUpLate(tx, new Date()),
    )
    let waited: number | 'waiting'

    try {
      waited = await Promise.race([
        giving,
        new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
      ])
    } finally {
      // Both transactions end, whatever giving up did.
      release()
      await Promise.allSettled([changing, giving])
    }

    expect(waited).toBe(0)
  })

  it('is given up on once it would come too late, and stays with why', async () => {
    await aDevice('lena')
    const now = new Date()
    await store.write(database, north.id, aDraft({ expiresAt: new Date(now.getTime() + 1) }), now)

    const given = await database.forTenant({ tenantId: north.id }, (tx) =>
      store.giveUpLate(tx, new Date(now.getTime() + minutes(1))),
    )

    expect(given).toBe(1)
    expect((await messages())[0]).toMatchObject({
      status: 'failed',
      lastError: 'Nicht rechtzeitig zugestellt, die Nachricht wäre zu spät gekommen.',
    })
  })

  it('is sent once marked so', async () => {
    await aDevice('lena')
    const [id] = await store.write(database, north.id, aDraft(), new Date())
    const now = new Date()

    await database.forTenant({ tenantId: north.id }, (tx) =>
      store.markSent(tx, id as PushRow['id'], now),
    )

    expect((await messages())[0]).toMatchObject({ status: 'sent', sentAt: now, lastError: null })
  })
})

describe('a message that did not go out', () => {
  async function aMessage(expiresInMinutes = 600) {
    await aDevice('lena')
    const [id] = await store.write(
      database,
      north.id,
      aDraft({ expiresAt: new Date(Date.now() + minutes(expiresInMinutes)) }),
      new Date(),
    )
    const row = (await messages()).find((message) => message.id === id)

    if (!row) {
      throw new Error('No message was written.')
    }

    return row
  }

  async function failed(
    row: Awaited<ReturnType<typeof aMessage>>,
    attempts: number,
    failure: {
      readonly reason: string
      readonly permanent: boolean
      readonly afterSeconds?: number | null
    },
    now: Date,
  ) {
    // The message as this attempt claimed it: the mark is for that one only.
    await admin.query("update push_outbox set attempts = $2, status = 'pending' where id = $1", [
      row.id,
      attempts,
    ])

    return database.forTenant({ tenantId: north.id }, (tx) =>
      store.markFailed(tx, { ...row, attempts }, failure, now),
    )
  }

  it('waits longer after every attempt, or as long as the push service asked', async () => {
    const row = await aMessage()
    const now = new Date()

    const next = async () =>
      (await messages()).find((message) => message.id === row.id)?.nextAttemptAt

    expect(await failed(row, 3, { reason: 'Dienst weg', permanent: false }, now)).toBe('retry')
    expect(await next()).toEqual(new Date(now.getTime() + minutes(15)))

    expect(
      await failed(row, 1, { reason: 'Zu viel', permanent: false, afterSeconds: 1_200 }, now),
    ).toBe('retry')
    expect(await next()).toEqual(new Date(now.getTime() + minutes(20)))
  })

  it('is given up on for an answer that will not change, after the last attempt, or when it would come too late', async () => {
    const row = await aMessage()
    const now = new Date()

    expect(await failed(row, 1, { reason: 'Abgelehnt', permanent: true }, now)).toBe('failed')
    expect(
      await failed(row, pushMaximumAttempts, { reason: 'Dienst weg', permanent: false }, now),
    ).toBe('failed')

    const soon = await aMessage(2)

    expect(await failed(soon, 2, { reason: 'Dienst weg', permanent: false }, now)).toBe('failed')
  })

  // Each condition by itself: a row no longer waiting, and one claimed again.
  it.each([
    ['no longer waiting', "update push_outbox set status = 'sent' where id = $1"],
    ['claimed again', 'update push_outbox set attempts = attempts + 1 where id = $1'],
  ])('is not marked failed by an attempt once it is %s', async (_, change) => {
    const row = await aMessage()

    await admin.query(change, [row.id])

    expect(
      await database.forTenant({ tenantId: north.id }, (tx) =>
        store.markFailed(
          tx,
          row,
          { reason: 'Der Push-Dienst antwortete mit 503.', permanent: false, afterSeconds: null },
          new Date(),
        ),
      ),
    ).toBe('overtaken')
  })

  it('is given up on when the push service names a wait past any date, not breaking the pass', async () => {
    const row = await aMessage()

    expect(
      await database.forTenant({ tenantId: north.id }, (tx) =>
        store.markFailed(
          tx,
          row,
          {
            reason: 'Der Push-Dienst antwortete mit 503.',
            permanent: false,
            afterSeconds: Number.MAX_SAFE_INTEGER,
          },
          new Date(),
        ),
      ),
    ).toBe('failed')
    expect((await messages()).find((message) => message.id === row.id)?.status).toBe('failed')
  })
})

describe('a device', () => {
  it('signed out is taken off, with its messages, and one without a session stays', async () => {
    const session = await aSession('lena')
    await aDevice('lena', { session })
    await aDevice('lena', { session: null })
    await store.write(database, north.id, aDraft(), new Date())
    await admin.query('delete from auth_sessions where id = $1', [session])

    expect(await store.forgetSignedOut(database, north.id, new Date())).toBe(1)
    expect(
      await database.forTenant({ tenantId: north.id }, (tx) => tx.select().from(pushSubscriptions)),
    ).toHaveLength(1)
    expect(await messages()).toHaveLength(1)
  })

  it('is what tells whether anybody in a tenant takes push', async () => {
    const anybody = () => database.forTenant({ tenantId: south.id }, (tx) => store.anyDevice(tx))

    expect(await anybody()).toBe(false)

    await aDevice('sven')

    expect(await anybody()).toBe(true)
  })
})

describe('a device taken off while the pass is at its messages (opengewerk#1176)', () => {
  /** A device of Lena and a message waiting for it. */
  async function aWaitingMessage() {
    const device = await aDevice('lena')
    const [id] = await store.write(database, north.id, aDraft(), new Date())
    const row = (await messages()).find((message) => message.id === id)

    if (!row) {
      throw new Error('No message was written.')
    }

    return { device, row }
  }

  /** A transaction of the tenant on a connection of its own, as a logged change runs it. */
  async function aChange() {
    const change = await admin.connect()

    try {
      await change.query('begin')
      await change.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
                set_config('app.reason', 'Gerät abgemeldet', true)`,
        [north.id],
      )
    } catch (error) {
      // Handed on only once it is ready; else the connection goes back here.
      await change.query('rollback').catch(() => undefined)
      change.release()
      throw error
    }

    return change
  }

  const later = new Date(Date.now() + minutes(24 * 60))
  const passes: readonly (readonly [
    string,
    (tx: TenantTransaction, row: PushRow) => Promise<unknown>,
  ])[] = [
    ['claimed', (tx: TenantTransaction) => store.claimDue(tx, new Date(Date.now() + 1_000))],
    [
      'marked sent',
      (tx: TenantTransaction, row: PushRow) => store.markSent(tx, row.id, new Date()),
    ],
    [
      'marked failed',
      (tx: TenantTransaction, row: PushRow) =>
        store.markFailed(tx, row, { reason: 'Dienst weg', permanent: false }, new Date()),
    ],
    ['given up as too late', (tx: TenantTransaction) => store.giveUpLate(tx, later)],
  ]

  // Taking a device off holds the write locks of the tenant from its first
  // logged change, and its messages go with it after: the pass comes between.
  for (const [name, pass] of passes) {
    it(`is ${name} beside it, without the two waiting for each other`, async () => {
      const { device, row } = await aWaitingMessage()
      const change = await aChange()
      let passing: Promise<{ error: unknown } | null> | null = null

      try {
        await change.query('select public.file_naming_lock($1)', [north.id])

        passing = database
          .forTenant({ tenantId: north.id, reason: 'push' }, async (tx) => {
            await pass(tx, row)
          })
          .then(
            () => null,
            (error: unknown) => ({ error }),
          )

        await standingInLine(admin, 1)
        await change.query('delete from push_subscriptions where id = $1', [device.id])
        await change.query('commit')

        const failed = await passing

        if (failed) {
          throw failed.error
        }
      } finally {
        // Ends the transaction and gives the connection back whatever went
        // wrong above, and lets the pass end before the test does.
        await change.query('rollback').catch(() => undefined)
        change.release()
        await passing
      }

      expect(await messages()).toEqual([])
    })
  }

  // Written while the device is taken off: the key of the message would wait
  // for the device, and taking it off holds the write locks first.
  it('gets no message written meanwhile, without the two waiting for each other', async () => {
    const device = await aDevice('lena')
    const change = await aChange()
    let writing: Promise<readonly string[] | { readonly failed: unknown }> | null = null

    try {
      await change.query('select public.file_naming_lock($1)', [north.id])

      writing = store.write(database, north.id, aDraft(), new Date()).then(
        (ids) => ids,
        (error: unknown) => ({ failed: error }),
      )

      await standingInLine(admin, 1)
      await change.query('delete from push_subscriptions where id = $1', [device.id])
      await change.query('commit')

      const written = await writing

      if ('failed' in written) {
        throw written.failed
      }

      expect(written).toEqual([])
    } finally {
      await change.query('rollback').catch(() => undefined)
      change.release()
      await writing
    }

    expect(await messages()).toEqual([])
  })

  // Deleting a person holds the devices of the person before its first
  // logged change (`holdPerson`), and takes the write locks of the tenant after.
  it('is taken off beside the deletion of its person that holds it first, without the two waiting for each other', async () => {
    const { device } = await aWaitingMessage()
    const change = await aChange()
    let taking: Promise<{ error: unknown } | null> | null = null

    try {
      await change.query('select 1 from push_subscriptions where id = $1 for no key update', [
        device.id,
      ])

      taking = database
        .forTenant({ tenantId: north.id, reason: 'push' }, (tx) => store.forget(tx, device.id))
        .then(
          () => null,
          (error: unknown) => ({ error }),
        )

      await standingInLine(admin, 1)
      await change.query('select public.file_naming_lock($1)', [north.id])
      await change.query('commit')

      const failed = await taking

      if (failed) {
        throw failed.error
      }
    } finally {
      await change.query('rollback').catch(() => undefined)
      change.release()
      await taking
    }

    expect(await messages()).toEqual([])
  })

  // The pass the other way round: it holds the write locks first, as every
  // pass does now, and comes to the row after the device is being taken off.
  it('goes after a mark that holds the write locks, without the two waiting for each other', async () => {
    const { device, row } = await aWaitingMessage()
    const change = await aChange()
    let taking: Promise<{ error: unknown } | null> | null = null

    try {
      await change.query('select public.file_naming_lock($1)', [north.id])

      taking = database
        .forTenant({ tenantId: north.id, reason: 'push' }, (tx) => store.forget(tx, device.id))
        .then(
          () => null,
          (error: unknown) => ({ error }),
        )

      await standingInLine(admin, 1)
      await change.query(`update push_outbox set status = 'sent', sent_at = now() where id = $1`, [
        row.id,
      ])
      await change.query('commit')

      const failed = await taking

      if (failed) {
        throw failed.error
      }
    } finally {
      await change.query('rollback').catch(() => undefined)
      change.release()
      await taking
    }

    expect(await messages()).toEqual([])
  })
})
