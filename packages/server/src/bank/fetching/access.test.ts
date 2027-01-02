import type { TenantId } from '@opengewerk/domain'
import { Database, newId, SecretKey, type TenantTransaction } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../../database/test-database.js'
import { bankAccesses } from '../../database/schema/index.js'
import { readSecret } from '../../secrets/store.js'
import {
  claimRun,
  finishRun,
  isLocked,
  keepBankPin,
  keepRun,
  closeLogin,
  lockAccess,
  openLogin,
  isLastTry,
  readAccess,
  type Run,
  type Tries,
} from './access.js'

/** The access of a business to its bank, with its place for one fetch and its lock. */

const key = SecretKey.from('a key for the tests of the access')
const tenant = newId<'tenant'>()
const other = newId<'tenant'>()
const pin = 'geheim-0815'
const now = new Date('2026-12-29T13:32:00.000Z')
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000)

let admin: Pool
let database: Database

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    tenant,
    'Elektro Nord GmbH',
    other,
    'Elektro Süd GmbH',
  ])
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

const inside = <Result>(
  work: (tx: TenantTransaction) => Promise<Result>,
  tenantId: TenantId = tenant,
  on = database,
) => on.forTenant({ tenantId, userId: 'u-1', reason: 'test' }, work)

beforeEach(async () => {
  await admin.query('delete from secrets')
  await admin.query('delete from bank_accesses')

  for (const id of [tenant, other]) {
    await inside(async (tx) => {
      await tx.insert(bankAccesses).values({
        tenantId: id,
        bankName: 'Übungsbank',
        iban: 'DE02120300000000202051',
        url: 'https://fints.bank.example/',
        bankCode: '12030000',
        login: 'probe',
        startDay: '2026-12-15',
      })
      await keepBankPin(tx, key, id, pin)
    }, id)
  }
})

const claimed = async (at = now, until = later(3)): Promise<Run> => {
  const run = await inside((tx) => claimRun(tx, at, until))

  if (run === null) {
    throw new Error('The place was taken.')
  }

  return run
}
const opened = async (run: Run, sent = pin) => {
  expect(await inside((tx) => openLogin(tx, key, run, sent))).toBe(true)

  return run
}
const row = async () => {
  const access = await inside(readAccess)

  if (access === null) {
    throw new Error('There is no access.')
  }

  return access
}
const done = {
  failure: null,
  added: 5,
  balanceDiffers: false,
  missing: null,
  systemId: 'S-1',
} as const

describe('the place for a fetch', () => {
  it('goes to one of several that ask at once', async () => {
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => inside((tx) => claimRun(tx, now, later(3)))),
    )

    expect(runs.filter((run) => run !== null)).toHaveLength(1)
  })

  it('is free again once its time is over and the bank had answered, and lost for whoever had it', async () => {
    const first = await claimed(now, later(1))
    const kept = await inside((tx) => keepRun(tx, first, later(3)))

    expect(kept).not.toBeNull()
    expect(await inside((tx) => claimRun(tx, later(2), later(5)))).toBeNull()

    const second = await claimed(later(3), later(6))

    expect(await inside((tx) => keepRun(tx, first, later(9)))).toBeNull()
    expect(await inside((tx) => finishRun(tx, first, done, 'cleared', later(4)))).toBe(false)
    expect(await row()).toMatchObject({ runningUntil: later(6), lastEndedAt: null })
    expect(await inside((tx) => finishRun(tx, second, done, 'cleared', later(5)))).toBe(true)
  })

  it('is not free where nobody knows what became of the login, until there is another PIN', async () => {
    const run = await claimed()

    await opened(run)
    expect(isLocked(await row(), later(2))).toBe(false)
    expect(isLocked(await row(), later(3))).toBe(true)
    expect(await inside((tx) => claimRun(tx, later(60), later(63)))).toBeNull()
    // Whoever had it may still say so: nobody else can have had the place.
    expect(
      await inside((tx) => finishRun(tx, run, { failure: 'unreachable' }, 'kept', later(4))),
    ).toBe(true)
    expect(isLocked(await row(), later(60))).toBe(false)

    await opened(await claimed(later(60), later(63)))
    await inside((tx) => keepBankPin(tx, key, tenant, 'neu-1234'))
    expect(isLocked(await row(), later(64))).toBe(false)
    expect(await inside((tx) => claimRun(tx, later(64), later(67)))).not.toBeNull()
  })

  it('is kept for longer by whoever has it', async () => {
    const run = await claimed()
    const kept = await inside((tx) => keepRun(tx, run, later(9)))

    expect(kept?.until).toEqual(later(9))
    expect(await inside((tx) => claimRun(tx, later(8), later(20)))).toBeNull()
  })

  it('is given back with what the fetch came to', async () => {
    await inside(async (tx) => {
      const run = await claimRun(tx, now, later(3))

      return run && finishRun(tx, run, done, 'cleared', later(1))
    })
    expect(await row()).toMatchObject({
      runningUntil: null,
      lastEndedAt: later(1),
      lastFailure: null,
      lastSucceededAt: later(1),
      lastAdded: 5,
      systemId: 'S-1',
    })

    const failed = await claimed(later(2), later(5))

    await inside((tx) => finishRun(tx, failed, { failure: 'unreachable' }, 'kept', later(3)))
    // The last success stays what it was.
    expect(await row()).toMatchObject({
      lastEndedAt: later(3),
      lastFailure: 'unreachable',
      lastSucceededAt: later(1),
      lastAdded: 5,
    })
  })

  it('leaves a warning about the balance where the bank says nothing to tell it by', async () => {
    const fetched = async (balanceDiffers: boolean | null) => {
      const run = await claimed()

      await inside((tx) => finishRun(tx, run, { ...done, balanceDiffers }, 'kept', now))

      return (await row()).lastBalanceDiffers
    }

    expect(await fetched(true)).toBe(true)
    expect(await fetched(null)).toBe(true)
    expect(await fetched(false)).toBe(false)
  })
})

describe('the count of unclear tries', () => {
  const tries = async () => (await row()).unclearTries
  /** One fetch, from its place to its end, by a server that may have been away in between. */
  const fetched = async (how: Tries, closed = false) => {
    const run = await opened(await claimed())

    if (closed) {
      await inside((tx) => closeLogin(tx, run))
    }

    await inside((tx) => finishRun(tx, run, { failure: 'no_answer' }, how, now))

    return tries()
  }

  it('goes up once with each fetch, whether or not the last login was taken', async () => {
    expect(await fetched('one_more')).toBe(1)
    expect(isLastTry(await row(), now)).toBe(true)
    expect(isLocked(await row(), now)).toBe(false)
    expect(await fetched('one_more', true)).toBe(2)
    expect(isLastTry(await row(), now)).toBe(false)
    expect(isLocked(await row(), now)).toBe(true)
    expect(await inside((tx) => claimRun(tx, later(60), later(63)))).toBeNull()
  })

  it('stays what it was or is over, as the fetch says', async () => {
    await fetched('one_more')
    expect(await fetched('kept')).toBe(1)
    expect(await fetched('kept', true)).toBe(1)
    expect(await fetched('cleared', true)).toBe(0)
    expect(await fetched('kept', true)).toBe(0)
  })

  it('is told to whoever takes the place, as it is then', async () => {
    expect((await claimed()).tries).toBe(0)
    await admin.query('update bank_accesses set running_until = null, unclear_tries = 1')
    expect((await claimed()).tries).toBe(1)
  })

  it('locks nobody out while the second one is still under way', async () => {
    await fetched('one_more')

    const run = await opened(await claimed())

    await inside((tx) => closeLogin(tx, run))
    expect(await tries()).toBe(2)
    expect(isLocked(await row(), later(2))).toBe(false)
    expect(isLocked(await row(), later(3))).toBe(true)
    await inside((tx) => keepRun(tx, run, later(9)))
    expect(await tries()).toBe(0)
    expect(isLocked(await row(), later(60))).toBe(false)
  })

  it('begins anew with another PIN, which a fetch with the one before cannot count for', async () => {
    for (const how of ['one_more', 'kept'] as const) {
      for (const closed of [false, true]) {
        await fetched('one_more')

        const run = await opened(await claimed())

        if (closed) {
          await inside((tx) => closeLogin(tx, run))
        }

        await inside((tx) => keepBankPin(tx, key, tenant, pin))
        expect(await row()).toMatchObject({ unclearTries: 0, lastFailure: null })
        await inside((tx) => closeLogin(tx, run))
        await inside((tx) => finishRun(tx, run, { failure: 'no_answer' }, how, now))
        expect([how, closed, await tries()]).toEqual([how, closed, 0])
      }
    }
  })
})

describe('a login that is about to go out', () => {
  it('is open from there on, and not with the place already', async () => {
    const run = await claimed()

    expect(await row()).toMatchObject({ loginOpen: false })
    // A server that goes away before leaves nothing to wonder about.
    expect(isLocked(await row(), later(3))).toBe(false)
    await opened(run)
    expect(await row()).toMatchObject({ loginOpen: true })
  })

  it('does not go out with a PIN that is no longer the one kept, or without its place', async () => {
    const run = await claimed()

    await inside((tx) => keepBankPin(tx, key, tenant, 'neu-1234'))
    expect(await inside((tx) => openLogin(tx, key, run, pin))).toBe(false)
    expect(await row()).toMatchObject({ loginOpen: false })
    await inside((tx) => keepBankPin(tx, key, tenant, pin))
    await claimed(later(3), later(6))
    expect(await inside((tx) => openLogin(tx, key, run, pin))).toBe(false)
    expect(await row()).toMatchObject({ loginOpen: false })
  })
})

describe('the lock of an access', () => {
  it('holds the PIN back from a fetch that had its place before the lock was written', async () => {
    // Refused with the question, by when the login is closed, and the end not written in time.
    const refused = await opened(await claimed())

    await inside((tx) => closeLogin(tx, refused))

    const next = await claimed(later(3), later(6))

    expect(await inside((tx) => lockAccess(tx, key, refused, pin, later(4)))).toBe(true)
    expect(await inside((tx) => openLogin(tx, key, next, pin))).toBe(false)
    expect(await row()).toMatchObject({ loginOpen: false, lockedAt: later(4) })

    // With another PIN the lock is gone, and with it what held this one back.
    await inside((tx) => keepBankPin(tx, key, tenant, 'neu-1234'))
    expect(await inside((tx) => openLogin(tx, key, next, 'neu-1234'))).toBe(true)
  })

  it('is written late and without a place, too', async () => {
    const run = await claimed()

    await inside((tx) => keepBankPin(tx, key, tenant, pin))
    await claimed(later(3), later(6))

    expect(await inside((tx) => lockAccess(tx, key, run, pin, later(4)))).toBe(true)
    expect((await row()).lockedAt).toEqual(later(4))
    expect(await inside((tx) => claimRun(tx, later(60), later(63)))).toBeNull()
  })

  it('is not written for a PIN that is no longer the one kept', async () => {
    const run = await claimed()

    await inside((tx) => keepBankPin(tx, key, tenant, 'neu-1234'))

    expect(await inside((tx) => lockAccess(tx, key, run, pin, now))).toBe(false)
    expect((await row()).lockedAt).toBeNull()
  })

  it('is still there for another connection, and goes with a new PIN alone', async () => {
    const run = await claimed()

    await inside((tx) => lockAccess(tx, key, run, pin, now))
    await inside((tx) => finishRun(tx, run, { failure: 'refused' }, 'kept', now))

    const again = Database.connect(applicationDatabaseUrl())

    try {
      expect(await inside((tx) => claimRun(tx, later(60), later(63)), tenant, again)).toBeNull()
    } finally {
      await again.close()
    }

    await inside((tx) => keepBankPin(tx, key, tenant, 'neu-1234'))

    expect((await row()).lockedAt).toBeNull()
    expect(await inside((tx) => claimRun(tx, later(60), later(63)))).not.toBeNull()
  })

  it('and the place stay those of one business', async () => {
    const run = await claimed()

    await inside((tx) => lockAccess(tx, key, run, pin, now))

    const elsewhere = await inside(readAccess, other)

    expect(elsewhere).toMatchObject({ tenantId: other, lockedAt: null, runningUntil: null })
    expect(await inside((tx) => finishRun(tx, run, done, 'cleared', now), other)).toBe(false)
  })
})

describe('the PIN of an access', () => {
  it('opens for its business, and is written down nowhere as it is', async () => {
    expect(await inside((tx) => readSecret(tx, key, tenant, 'bank_pin'))).toEqual({
      state: 'readable',
      value: pin,
    })

    const { rows: tables } = await admin.query<{ name: string }>(
      "select tablename as name from pg_tables where schemaname = 'public'",
    )
    const holding = async (text: string) => {
      const found: string[] = []

      for (const { name } of tables) {
        const { rows } = await admin.query<{ there: boolean }>(
          `select exists (select 1 from "${name}" t where strpos(t::text, $1) > 0) as there`,
          [text],
        )

        if (rows[0]?.there) {
          found.push(name)
        }
      }

      return found
    }

    expect(await holding(pin)).toEqual([])
    // The same search finds what is there: the login, in the access and in the change log.
    expect(await holding('probe')).toEqual(
      expect.arrayContaining(['bank_accesses', 'audit_entries']),
    )
  })
})
