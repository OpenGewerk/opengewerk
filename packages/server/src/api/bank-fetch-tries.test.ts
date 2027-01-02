import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { Database, FileStore, newId, SecretKey } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { keepBankPin } from '../bank/fetching/access.js'
import { BankFetches, type FetchingView } from '../bank/fetching/fetch.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { practiceBankCode } from '../preview/practice-bank/messages.js'
import {
  type Moment,
  plainPlay,
  type Play,
  type PracticeBank,
  practiceIban,
  practiceLogin,
  startPracticeBank,
} from '../preview/practice-bank/practice-bank.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities } from './test-identity.js'

/**
 * How often one PIN goes to a bank that does not say what became of it
 * (#1461): twice at the most, whatever happens to the bank, the database and
 * this server in between, and never to a bank that is not there.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const key = SecretKey.from('a key for the tests of the tries')
const pin = 'geheim-0815'
const documents: Play['documents'] = [[{ on: '2026-12-20', cents: 100, purpose: 'Danke' }]]
const limits = { messageMs: 5_000, bankMs: 20_000, scanMs: 60_000 }

let admin: Pool
let database: Database
let bank: PracticeBank
let app: INestApplication
let fetches: BankFetches
let storageRoot: string
let clock = new Date('2026-12-29T13:32:00Z')

const started = async () => {
  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, testIdentities, {
        files: new FileStore(storageRoot),
        secrets: key,
        bankFetching: { productId: 'UEBUNG', addressProblem: () => null, limits },
      }),
    ],
  }).compile()
  const application = built.createNestApplication()

  await application.listen(0, '127.0.0.1')
  application.get(BankFetches).now = () => clock

  return application
}

const click = async (tenant = north, on = app) =>
  (
    await request(on.getHttpServer())
      .post('/bank/fetch')
      .set('x-test-identity', as(tenant, 'owner'))
  ).status

const state = async (tenant = north, on = app): Promise<FetchingView> => {
  const { body } = await request(on.getHttpServer())
    .get('/bank')
    .set('x-test-identity', as(tenant, 'owner'))
    .expect(200)

  return (body as { fetching: FetchingView }).fetching
}

async function fetched(play: Partial<Play> = {}, status = 202): Promise<FetchingView> {
  bank.play({ ...plainPlay, documents, ...play })
  expect(await click()).toBe(status)
  await fetches.settled()

  return state()
}

const keepPin = (value: string, tenantId = north) =>
  database.forTenant({ tenantId, userId: 'test', reason: 'test' }, (tx) =>
    keepBankPin(tx, key, tenantId, value),
  )

const row = async (tenant = north) => {
  const { rows } = await admin.query<{ tries: number; open: boolean; locked: boolean }>(
    `select unclear_tries as tries, login_open as open, locked_at is not null as locked
       from bank_accesses where tenant_id = $1`,
    [tenant],
  )

  return rows[0]
}

const change = (set: string) =>
  admin.query(`update bank_accesses set ${set} where tenant_id = $1`, [north])

/** Which writes to an access the database refuses: one before the login, one behind it, the last. */
type Outage = 'opening' | 'closing' | 'ending'

const out = (...outages: readonly Outage[]) =>
  admin.query('update outages set now = $1::text[]', [outages])

/** The place of a fetch is over, whoever had it. */
const later = (minutes = 10) => {
  clock = new Date(clock.getTime() + minutes * 60_000)
}

/** What a server takes with it that goes away. */
const forget = () => {
  ;(fetches as unknown as { unwritten: Map<unknown, unknown> }).unwritten.clear()
}

/** The server goes away while the bank has a message of this moment. */
async function crashed(at: Moment, play: Partial<Play> = {}): Promise<number> {
  const { reached, release } = bank.hold(at)

  bank.play({ ...plainPlay, documents, ...play })

  const status = await click()

  if (status === 202) {
    // It may end before it comes to that moment.
    await Promise.race([reached, fetches.settled()])
    // Nothing is written from here on, and nothing more is sent.
    await out('opening', 'closing', 'ending')
    bank.play({ emptyAt: at })
    release()
    await fetches.settled()
    forget()
    await out()
  }

  release()

  return status
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'bank-fetch-tries-'))
  database = Database.connect(applicationDatabaseUrl())
  bank = await startPracticeBank({ pin })
  app = await started()
  fetches = app.get(BankFetches)

  for (const id of [north, south]) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [id, 'Elektro Nord GmbH'])
  }

  // Gone for some writes and not for others, as it may be: each is a transaction of its own.
  await admin.query(
    `create table outages (now text[] not null);
     insert into outages values ('{}');
     create function gone() returns trigger language plpgsql security definer as $$
     declare
       what text := case
         when new.login_open and not old.login_open then 'opening'
         when new.last_ended_at is distinct from old.last_ended_at then 'ending'
         when old.login_open and not new.login_open then 'closing'
       end;
     begin
       if what = any(select unnest(now) from outages) then
         raise exception 'gone for a moment';
       end if;
       return new;
     end $$;
     create trigger gone before update on bank_accesses for each row execute function gone()`,
  )
})

afterAll(async () => {
  await app.close()
  await bank.stop()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

async function anew(value = pin): Promise<void> {
  await fetches.settled()
  forget()
  await out()
  await admin.query('delete from bank_accesses')

  for (const id of [north, south]) {
    await admin.query(
      `insert into bank_accesses (tenant_id, bank_name, iban, url, bank_code, login, start_day)
         values ($1, 'Übungsbank', $2, $3, $4, $5, '2026-12-15')`,
      [id, practiceIban, bank.address, practiceBankCode, practiceLogin],
    )
    await keepPin(value, id)
  }
}

beforeEach(async () => {
  Object.assign(limits, { messageMs: 5_000, bankMs: 20_000 })
  await anew()
})

const count = () => {
  const { logins, anonymous, messages, wrongPins } = bank
  const before = { logins, anonymous, messages, wrongPins }

  return {
    get logins() {
      return bank.logins - before.logins
    },
    get anonymous() {
      return bank.anonymous - before.anonymous
    },
    get messages() {
      return bank.messages - before.messages
    },
    get wrongPins() {
      return bank.wrongPins - before.wrongPins
    },
  }
}

const moments = ['first', 'accounts', 'second', 'order'] as const
/** How many messages with the PIN a fetch comes to where this one is the last. */
const messagesUntil = { first: 1, accounts: 2, second: 4, order: 5 } as const
const nonsense = [{ id: 'HIBPA', version: 3, content: 'x' }]

describe('a bank that does not say what became of the PIN', () => {
  const ways: readonly [string, (at: Moment) => Partial<Play>][] = [
    ['says nothing', (at) => ({ silentAt: at })],
    ['is down', (at) => ({ instead: { at, status: 502, segments: [] } })],
    ['knows no such page', (at) => ({ instead: { at, status: 404, segments: [] } })],
    ['sends somewhere else', (at) => ({ instead: { at, status: 307, segments: [] } })],
    ['shows a page of the web', (at) => ({ maintenanceAt: at })],
    ['sends nothing', (at) => ({ emptyAt: at })],
  ]

  it.each(ways)('is asked twice where it %s, and then no more', async (_, play) => {
    limits.messageMs = 300

    for (const at of moments) {
      await anew()

      const sent = count()

      expect([at, await fetched(play(at))]).toEqual([
        at,
        expect.objectContaining({ failure: 'no_answer', locked: false, lastTry: true }),
      ])
      expect([at, await fetched(play(at))]).toEqual([
        at,
        expect.objectContaining({ failure: 'no_answer', locked: true, lastTry: false }),
      ])
      const logins = at === 'first' || at === 'accounts' ? 2 : 4

      // Behind the one left open nothing more had the PIN, in either of them.
      expect([at, sent.messages]).toEqual([at, 2 * messagesUntil[at]])
      expect(sent.logins).toBe(logins)
      expect(sent.anonymous).toBe(1)

      for (let again = 0; again < 3; again += 1) {
        const answer = await request(app.getHttpServer())
          .post('/bank/fetch')
          .set('x-test-identity', as(north, 'owner'))

        expect([answer.status, answer.body]).toEqual([
          409,
          expect.objectContaining({ message: expect.stringMatching(/^Es ist unklar, /) as string }),
        ])
      }

      expect(sent.logins).toBe(logins)
      await keepPin('neu-4711')
      expect(await state()).toMatchObject({ locked: false, failure: null, lastTry: false })
      await keepPin(pin)
      expect(await fetched()).toMatchObject({ failure: null, last: { added: 1 } })
      // Another one after it is known, and has not to be asked for.
      expect(sent.anonymous).toBe(1)
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from bank_transactions; delete from bank_statements; delete from bank_accounts;
         commit;`,
      )
    }
  })

  it('begins to count anew with an answer to the question, and with nothing less', async () => {
    for (const [play, tries] of [
      [{}, 0],
      [{ refuses: { at: 'order', codes: [9210] } }, 0],
      [{ silentAt: 'end' }, 0],
      [{ accountIban: 'DE89370400440532013000' }, 1],
      [{ accountIban: 'DE89370400440532013000', silentAt: 'end' }, 1],
      [{ camt: false }, 1],
      [{ refuses: { at: 'first', codes: [9075] } }, 1],
      [{ wantsApproval: { at: 'first', named: true } }, 1],
      [{ wantsApproval: { at: 'second', named: true, code: 3955 } }, 1],
      [{ silentAt: 'anonymous' }, 1],
      [{ silentAt: 'accounts' }, 2],
      [{ refuses: { at: 'order', codes: [9010] } }, 2],
      [{ silentAt: 'second' }, 2],
      [{ silentAt: 'order' }, 2],
      [{ instead: { at: 'order', status: 200, segments: nonsense } }, 2],
      [
        {
          instead: {
            at: 'first',
            status: 200,
            segments: [{ id: 'HIRMG', version: 2, content: '3999::Hinweis' }],
          },
        },
        2,
      ],
    ] as const satisfies readonly (readonly [Partial<Play>, number])[]) {
      await anew()
      await change('unclear_tries = 1')
      limits.messageMs = 300

      const view = await fetched(play)

      expect([play, await row()]).toEqual([play, { tries, open: false, locked: false }])
      expect(view).toMatchObject({ lastTry: tries === 1, locked: tries === 2 })
    }
  })

  it('counts for each business alone', async () => {
    const { reached, release } = bank.hold('order')

    bank.play({ ...plainPlay, documents })
    expect(await click(north)).toBe(202)
    await reached
    bank.play({ emptyAt: 'first' })
    expect(await click(south)).toBe(202)
    await expect.poll(async () => (await row(south))?.tries).toBe(1)
    bank.play({ emptyAt: null })
    release()
    await fetches.settled()
    expect([(await row(north))?.tries, (await row(south))?.tries]).toEqual([0, 1])
  })
})

describe('a bank that is not there', () => {
  it('is sent no PIN, however often somebody clicks, and whatever was before', async () => {
    const gone = await startPracticeBank({ pin })

    await gone.stop()

    for (const url of [gone.address, 'https://127.0.0.1:9/']) {
      for (const tries of [0, 1]) {
        await anew()
        await change(`url = '${url}', unclear_tries = ${String(tries)}`)

        for (let again = 0; again < 5; again += 1) {
          expect(await fetched()).toMatchObject({
            failure: 'unreachable',
            locked: false,
            lastTry: tries === 1,
          })
        }

        expect(await row()).toEqual({ tries, open: false, locked: false })
      }
    }
  })

  it('gets the PIN once while it is down for hours, and brings all of it once it is back', async () => {
    const sent = count()

    expect(await fetched({ maintenanceAt: 'every' })).toMatchObject({ failure: 'no_answer' })

    for (let again = 0; again < 5; again += 1) {
      expect(await fetched({ maintenanceAt: 'every' })).toMatchObject({
        failure: 'unreachable',
        locked: false,
        lastTry: true,
      })
    }

    expect([sent.logins, sent.anonymous]).toEqual([1, 5])
    expect(await fetched()).toMatchObject({ failure: null, lastTry: false })
    expect(await row()).toMatchObject({ tries: 0 })
  })

  it('may refuse the question whether it is there, which says that it is', async () => {
    await change('unclear_tries = 1')
    expect(await fetched({ refuses: { at: 'anonymous', codes: [9800, 9942] } })).toMatchObject({
      failure: null,
      locked: false,
    })
  })

  it('leaves too little time for the PIN where that question took it', async () => {
    await change('unclear_tries = 1')
    limits.bankMs = 1_000
    bank.play({ ...plainPlay, documents })

    const sent = count()
    const { reached, release } = bank.hold('anonymous')

    expect(await click()).toBe(202)
    await reached
    await new Promise((resolve) => setTimeout(resolve, 1_050))
    release()
    await fetches.settled()
    expect(sent.logins).toBe(0)
    expect(await state()).toMatchObject({ failure: 'unreachable', lastTry: true })
  })

  it('is asked nothing where the database kept the click waiting for all of its time', async () => {
    limits.bankMs = 300
    bank.play({ ...plainPlay, documents })

    const sent = count()
    const holding = await admin.connect()

    try {
      await holding.query('begin; select 1 from bank_accesses for update')

      const clicked = Promise.allSettled([click()])

      // Its time runs by the moment it waits for the row, however long the way there was.
      await expect
        .poll(
          async () => {
            const { rows } = await admin.query<{ n: number }>(
              "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
            )

            return rows[0]?.n
          },
          { timeout: 10_000 },
        )
        .toBe(1)
      await new Promise((resolve) => setTimeout(resolve, limits.bankMs + 50))
      await holding.query('rollback')
      expect(await clicked).toEqual([{ status: 'fulfilled', value: 202 }])
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    await fetches.settled()
    expect([sent.anonymous, sent.messages]).toEqual([0, 0])
    expect(await state()).toMatchObject({ running: false, failure: 'unreachable', lastTry: false })
    limits.bankMs = 20_000
    expect(await fetched()).toMatchObject({ failure: null })
  })

  it('is asked that by whoever takes the place, whatever stood there when the click came', async () => {
    // Another fetch ends without an answer between the two looks a click takes.
    await admin.query(
      `create function meanwhile() returns trigger language plpgsql as $$
       begin
         if new.running_until is not null and old.running_until is null then
           new.unclear_tries := 1;
         end if;
         return new;
       end $$;
       create trigger meanwhile before update on bank_accesses for each row execute function meanwhile()`,
    )

    try {
      const sent = count()

      expect(await fetched({ silentAt: 'anonymous' })).toMatchObject({ running: false })
      expect(sent.logins).toBe(0)
    } finally {
      await admin.query('drop trigger meanwhile on bank_accesses; drop function meanwhile()')
    }
  }, 15_000)

  it('is asked once more by one of three clicks at once', async () => {
    await change('unclear_tries = 1')
    bank.play({ ...plainPlay, documents, emptyAt: 'first' })

    const sent = count()

    expect((await Promise.all([click(), click(), click()])).sort()).toEqual([202, 409, 409])
    await fetches.settled()
    expect(sent.logins).toBe(1)
    expect((await state()).locked).toBe(true)
  })
})

describe('a server that goes away', () => {
  it('locks while a login is under way, and nowhere else at once', async () => {
    for (const [at, before, tries, locked] of [
      ['anonymous', 1, 1, false],
      ['first', 0, 0, true],
      ['second', 0, 0, true],
      ['order', 0, 1, false],
      ['order', 1, 2, true],
    ] as const) {
      await anew()
      await change(`unclear_tries = ${String(before)}`)
      expect(await crashed(at)).toBe(202)
      expect(await state()).toMatchObject({ running: true, locked: false, lastTry: false })
      later()
      expect([at, before, await state()]).toEqual([
        at,
        before,
        expect.objectContaining({ failure: 'failed', locked, lastTry: !locked && tries === 1 }),
      ])
      expect([at, before, (await row())?.tries]).toEqual([at, before, tries])
      expect(await click()).toBe(locked ? 409 : 202)
      await fetches.settled()
    }
  })

  it('sends a PIN once more at the most that was refused with the question while the database was gone', async () => {
    await keepPin('falsch')

    const sent = count()
    const play = { looksAtPinFrom: 'order' } as const

    bank.play({ ...plainPlay, ...play })

    const already = bank.segments.length

    await out('ending')
    expect(await click()).toBe(202)
    await fetches.settled()
    expect(bank.segments.slice(already)).toContain('HKCAZ')
    await out()
    forget()

    for (let again = 0; again < 4; again += 1) {
      later()
      bank.play({ ...plainPlay, ...play })
      await click()
      await fetches.settled()
    }

    expect(sent.wrongPins).toBeLessThanOrEqual(2)
    expect((await state()).locked).toBe(true)
  })

  it('writes what the database did not take before it ends, also while another fetch runs', async () => {
    const other = await started()

    try {
      const ending = other.get(BankFetches)

      await keepPin('falsch')
      bank.play({ ...plainPlay, documents, looksAtPinFrom: 'order' })
      await out('ending')
      expect(await click(north, other)).toBe(202)
      await ending.settled()
      await out()
      expect(await row()).toMatchObject({ locked: false, tries: 1 })

      const { reached, release } = bank.hold('first')

      expect(await click(south, other)).toBe(202)
      await reached

      const end = ending.beforeApplicationShutdown()

      // Written although the other one still waits for its bank.
      await expect.poll(async () => (await row())?.locked).toBe(true)
      release()
      await end
    } finally {
      await other.close()
    }
  })
})

describe('a database that is gone', () => {
  it('lets nothing out where it does not take that a login is about to', async () => {
    for (const tries of [0, 1]) {
      await anew()
      await change(`unclear_tries = ${String(tries)}`)

      const sent = count()

      await out('opening')
      expect(await fetched()).toMatchObject({ failure: 'failed', locked: false })
      expect(sent.logins).toBe(0)
      later()
      await out('opening', 'ending')
      expect(await fetched()).toMatchObject({ running: true })
      await out()
      expect(await state()).toMatchObject({ running: false, failure: 'failed', locked: false })
      expect(sent.logins).toBe(0)
      expect(await row()).toEqual({ tries, open: false, locked: false })
    }
  })

  it('does not keep a fetch from coming to its end where it is gone behind the login', async () => {
    await out('closing')
    expect(await fetched({ emptyAt: 'order' })).toMatchObject({ failure: 'no_answer' })
    expect(await row()).toEqual({ tries: 1, open: false, locked: false })
  })

  it('is told the end of a fetch later, as it was', async () => {
    const gone = await startPracticeBank({ pin })

    await gone.stop()

    for (const [play, url, failure, tries] of [
      [{ emptyAt: 'first' }, bank.address, 'no_answer', 1],
      [{ emptyAt: 'order' }, bank.address, 'no_answer', 1],
      [{}, gone.address, 'unreachable', 0],
      [{ refuses: { at: 'order', codes: [9210] } }, bank.address, 'refused', 0],
    ] as const satisfies readonly (readonly [Partial<Play>, string, string, number])[]) {
      await anew()
      await change(`url = '${url}'`)
      await out('ending')
      bank.play({ ...plainPlay, documents, ...play })
      expect(await click()).toBe(202)
      await fetches.settled()
      later()
      await out()
      expect(await state()).toMatchObject({ failure, locked: false, lastTry: tries === 1 })
      expect(await row()).toEqual({ tries, open: false, locked: false })
    }
  })
})

describe('another PIN', () => {
  it('is not charged with a fetch that began with the one before', async () => {
    for (const at of moments) {
      await anew()

      const { reached, release } = bank.hold(at)

      bank.play({ ...plainPlay, documents, emptyAt: at })
      expect(await click()).toBe(202)
      await reached
      await keepPin('neu-4711')
      release()
      await fetches.settled()
      expect([at, await row()]).toEqual([at, { tries: 0, open: false, locked: false }])
    }
  })

  it('keeps the one before from going out where it comes in between', async () => {
    await change('unclear_tries = 1')
    bank.play({ ...plainPlay, documents })

    const sent = count()
    const { reached, release } = bank.hold('anonymous')

    expect(await click()).toBe(202)
    await reached
    await keepPin('neu-4711')
    release()
    await fetches.settled()
    expect(sent.logins).toBe(0)
    expect(await state()).toMatchObject({ failure: 'failed', locked: false, lastTry: false })
  })
})

describe('a wrong PIN', () => {
  /** The same numbers with each run, so that a sequence that fails does so again. */
  const dice = (seed: number) => {
    let at = seed

    return (sides: number) => {
      at = (Math.imul(at, 1_103_515_245) + 12_345) >>> 0

      return (at >>> 16) % sides
    }
  }
  const outages: readonly (readonly Outage[])[] = [
    [],
    [],
    [],
    ['opening'],
    ['closing'],
    ['ending'],
    ['closing', 'ending'],
    ['opening', 'ending'],
  ]
  const plays: readonly Partial<Play>[] = [
    {},
    {},
    { emptyAt: 'anonymous' },
    { maintenanceAt: 'every' },
    ...moments.flatMap((at): Partial<Play>[] => [
      { emptyAt: at },
      { instead: { at, status: 503, segments: [] } },
    ]),
    { emptyAt: 'accounts' },
    { accountIban: 'DE89370400440532013000' },
    { camt: false },
    { wantsApproval: { at: 'first', named: true } },
    { wantsApproval: { at: 'second', named: false, code: 3955 } },
    { instead: { at: 'order', status: 200, segments: nonsense } },
  ]
  const crashes: readonly Moment[] = ['anonymous', ...moments, 'end']
  /** Answers that are clear and still say nothing about the PIN. */
  const besides: readonly Partial<Play>[] = [
    { accountIban: 'DE89370400440532013000' },
    { camt: false },
    { wantsApproval: { at: 'first', named: true } },
  ]

  it.each(moments)(
    'comes to a bank that looks at it from the %s on twice at the most, whatever happens',
    async (looksAtPinFrom) => {
      const roll = dice(1461)
      const most: number[] = []
      let clicks = 0

      for (let sequence = 0; sequence < 60; sequence += 1) {
        await anew('falsch')

        const sent = count()
        const steps: string[] = []
        // Half of them are about little else than silence where it counts, with what may hide it.
        const quiet = sequence % 2 === 1

        for (let step = 0; step < 12; step += 1) {
          const before = sent.wrongPins

          later()

          if (roll(5) === 0) {
            forget()
            steps.push('restarted')
          }

          const chosen = !quiet
            ? plays[roll(plays.length)]
            : roll(2) === 0
              ? { emptyAt: looksAtPinFrom }
              : besides[roll(besides.length)]
          const play = { ...chosen, looksAtPinFrom }

          if (roll(quiet ? 12 : 5) === 0) {
            const at = crashes[roll(crashes.length)] ?? 'first'

            steps.push(`crashed at ${at}: ${String(await crashed(at, play))}`)
          } else {
            const outage = (quiet ? null : outages[roll(outages.length)]) ?? []

            await out(...outage)
            bank.play({ ...plainPlay, documents, ...play })

            const status = await click()

            await fetches.settled()
            await out()
            clicks += status === 202 ? 1 : 0
            steps.push(`${JSON.stringify(play)} without ${outage.join()}: ${String(status)}`)
          }

          // Refused or left open: either way nothing more has the PIN in the same fetch.
          if (sent.wrongPins > 2 || sent.wrongPins - before > 1) {
            throw new Error(`Sequence ${String(sequence)}:\n${steps.join('\n')}`)
          }
        }

        most.push(sent.wrongPins)
      }

      // Seen to happen, or the sequences would show nothing.
      expect(clicks).toBeGreaterThan(50)
      expect(most.filter((each) => each === 2).length).toBeGreaterThan(10)
    },
    180_000,
  )
})
