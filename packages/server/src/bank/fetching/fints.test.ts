import { readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { IsoDate } from '@opengewerk/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  aboutMessage,
  aboutOrder,
  type AnswerSegment,
  binary,
  practiceBankCode,
} from '../../preview/practice-bank/messages.js'
import {
  type Moment,
  plainPlay,
  type Play,
  type PracticeBank,
  practiceIban,
  practiceLogin,
  startPracticeBank,
} from '../../preview/practice-bank/practice-bank.js'
import { statementOf } from '../../preview/practice-bank/statements.js'
import type { CamtEntry } from '../test-camt.js'
import { alwaysLock, type Answer, askBank, type Asked, bankIsThere, type Steps } from './fints.js'

/** What comes out of the connection to a bank, for everything a bank may say. */

const pin = 'geheim-0815'
const paid: CamtEntry = {
  on: '2026-12-20',
  cents: 11_900,
  name: 'Käthe Müller',
  purpose: 'Rechnung RE-1, Straße 7',
}
const fee: CamtEntry = { on: '2026-12-21', cents: -1_290, purpose: 'Entgelt für Kontoführung' }

let bank: PracticeBank
/** How often somebody had signed in before the test. */
let before: number

beforeAll(async () => {
  bank = await startPracticeBank({ pin })
})

afterAll(async () => {
  await bank.stop()
})

beforeEach(() => {
  bank.play({ ...plainPlay, documents: [[paid, fee]] })
  before = bank.logins
})

const logins = () => bank.logins - before

interface Change {
  pin?: string
  url?: string
  iban?: string
  from?: (maxDays: number | null) => IsoDate
  bankMs?: number
  waitMs?: number
  steps?: Partial<Steps>
}

/** What the bank answered and what that does to the count of unclear tries. */
function askedFor(play: Partial<Play> = {}, change: Change = {}): Promise<Asked> {
  bank.play(play)

  return askBank(
    {
      url: change.url ?? bank.address,
      bankCode: practiceBankCode,
      login: practiceLogin,
      pin: change.pin ?? pin,
      iban: change.iban ?? practiceIban,
      productId: 'UEBUNG',
    },
    change.from ?? (() => '2026-12-15' as IsoDate),
    performance.now() + (change.bankMs ?? 60_000),
    change.waitMs ?? 5_000,
    {
      opening: () => Promise.resolve(true),
      accepted: () => Promise.resolve(),
      ...change.steps,
    },
  )
}

const ask = async (play: Partial<Play> = {}, change: Change = {}): Promise<Answer> =>
  (await askedFor(play, change)).answer

const refusedAt = (at: Moment, ...codes: readonly number[]) => ask({ refuses: { at, codes } })

describe('a bank that answers', () => {
  it('gives its documents byte for byte, whatever quotes their declaration has', async () => {
    for (const quote of ['"', "'"] as const) {
      const answer = await ask({ documents: [[paid], [fee]], quote })

      if (answer.kind !== 'documents') {
        throw new Error(answer.kind)
      }

      expect(answer.documents.map((bytes) => Buffer.from(bytes))).toEqual(
        bank.sent.map((bytes) => Buffer.from(bytes)),
      )
      expect(answer.documents).toHaveLength(2)
      expect(Buffer.from(answer.documents[0] ?? []).toString('utf8')).toContain('Käthe Müller')
      expect(answer.systemId).toMatch(/^UEBUNG/)
    }
  })

  it('gives the documents of every part', async () => {
    const answer = await ask({
      documents: [[paid], [fee], [{ ...paid, on: '2026-12-22' }]],
      parts: 3,
    })

    expect(answer).toMatchObject({ kind: 'documents', documents: { length: 3 } })
  })

  it('gives them where they name no balance, which the library takes for a failure', async () => {
    expect(await ask({ balances: 'none' })).toMatchObject({
      kind: 'documents',
      documents: { length: 1 },
    })
  })

  it('has nothing where it says that there is nothing', async () => {
    expect(await ask({ documents: [] })).toMatchObject({ kind: 'documents', documents: [] })
  })

  it('is asked from the day it is told, in summer and in winter', async () => {
    for (const day of ['2026-07-15', '2026-12-29', '2026-03-29', '2026-10-25']) {
      await ask({}, { from: () => day as IsoDate })
      expect(bank.lastFrom).toBe(day)
    }
  })

  it('says how many days back it lets anybody ask', async () => {
    const said: (number | null)[] = []

    await ask(
      { maxDays: 90 },
      {
        from: (maxDays) => {
          said.push(maxDays)

          return '2026-12-15' as IsoDate
        },
      },
    )

    expect(said).toEqual([90])
  })
})

describe('a bank that refuses', () => {
  it.each([...alwaysLock])(
    'locks with %i, alone and with the end of the dialog, at every place',
    async (code) => {
      for (const at of ['first', 'accounts', 'second', 'order'] as const) {
        for (const codes of [[code], [9800, code]]) {
          const answer = await refusedAt(at, ...codes)

          expect([at, codes, answer]).toEqual([
            at,
            codes,
            { kind: 'refused', lock: true, codes: expect.arrayContaining(codes) as number[] },
          ])
        }
      }
    },
  )

  it('knows each code that speaks of the PIN, a signature with it or a lock', () => {
    expect([...alwaysLock].sort()).toEqual([
      3916, 3918, 3931, 3932, 3938, 9030, 9040, 9330, 9340, 9350, 9360, 9910, 9930, 9931, 9941,
      9942,
    ])
  })

  // They stand in the log of the server, and a bank may say hundreds of thousands.
  it('is told with each code once, at the login and with the question', async () => {
    expect(await refusedAt('first', 9010, 9010)).toMatchObject({ codes: [9010] })

    const two = { documents: [[paid], [fee]], parts: 2 }

    expect(await ask({ ...two, refuses: { at: 'next', codes: [9210, 9210] } })).toMatchObject({
      codes: [9050, 9210],
    })
  })

  it('locks with any error at the first login, and asks no second time', async () => {
    expect(await refusedAt('first', 9010)).toEqual({ kind: 'refused', lock: true, codes: [9010] })
    expect(await refusedAt('first', 9800)).toEqual({ kind: 'refused', lock: true, codes: [9800] })
    expect(logins()).toBe(2)
  })

  it('locks at the second login where the answer does not say what was refused', async () => {
    expect(await refusedAt('second', 9942)).toMatchObject({ lock: true })

    for (const code of [9000, 9800]) {
      expect(await refusedAt('second', code)).toEqual({
        kind: 'refused',
        lock: true,
        codes: [code],
      })
    }
  })

  it('does not lock where it refuses the order alone', async () => {
    expect(await refusedAt('order', 9210)).toMatchObject({ kind: 'refused', lock: false })
  })

  it('wants an approval with 9075, which is no wrong PIN', async () => {
    for (const at of ['first', 'second', 'order'] as const) {
      expect(await refusedAt(at, 9075)).toEqual({ kind: 'approval' })
    }

    expect(await refusedAt('first', 9075, 9942)).toMatchObject({ kind: 'refused', lock: true })

    // What only says that something else is wrong is explained by it, and nothing beyond that.
    for (const at of ['first', 'second'] as const) {
      expect(await refusedAt(at, 9050, 9800, 9075)).toEqual({ kind: 'approval' })
      expect(await refusedAt(at, 9000, 9050, 9075)).toEqual({ kind: 'approval' })
      expect(await refusedAt(at, 9050, 9075, 9942)).toMatchObject({ kind: 'refused', lock: true })
    }

    expect(await refusedAt('first', 9050, 9075, 9010)).toMatchObject({ lock: true, codes: [9010] })
    expect(await refusedAt('first', 9050)).toMatchObject({ lock: true, codes: [9050] })
  })

  it('may refuse the question for the accounts, which is not needed', async () => {
    expect(await refusedAt('accounts', 9210)).toMatchObject({ kind: 'documents' })
    expect(await refusedAt('accounts', 9800)).toMatchObject({ kind: 'documents' })
  })

  it('locks with a wrong PIN, after one login', async () => {
    expect(await ask({}, { pin: 'falsch' })).toEqual({
      kind: 'refused',
      lock: true,
      codes: [9800, 9942],
    })
    expect(logins()).toBe(1)
  })
})

describe('a bank that does not give what was asked for', () => {
  it('may want an approval, at each login and for the order, with its segment or without', async () => {
    for (const at of ['first', 'second', 'order'] as const) {
      for (const named of [true, false]) {
        expect([at, named, await ask({ wantsApproval: { at, named } })]).toEqual([
          at,
          named,
          { kind: 'approval' },
        ])
      }
    }
  })

  it('may want it with any code there is for it, and for the question for the accounts', async () => {
    for (const code of [3955, 3956, 3957]) {
      for (const at of ['first', 'second', 'order'] as const) {
        for (const named of [true, false]) {
          expect([code, at, named, await ask({ wantsApproval: { at, named, code } })]).toEqual([
            code,
            at,
            named,
            { kind: 'approval' },
          ])
        }
      }
    }

    // What the accounts add is not needed: with the segment the library goes on without it.
    expect(await ask({ wantsApproval: { at: 'accounts', named: true } })).toMatchObject({
      kind: 'documents',
    })
    expect(await ask({ wantsApproval: { at: 'accounts', named: false } })).toEqual({
      kind: 'approval',
    })
  })

  it('may know no CAMT at all, whatever it says of the account', async () => {
    const asked = bank.segments.length

    expect(await ask({ camtAnywhere: false })).toEqual({ kind: 'no_camt' })
    expect(bank.segments.slice(asked).filter((id) => /^HK[CK]AZ$/.test(id))).toEqual([])
    expect(logins()).toBe(1)
  })

  it('may break off between two parts, and then there is none of them', async () => {
    const two = { documents: [[paid], [fee]], parts: 2 }

    // The question was answered by then, and with it the PIN: nothing is unclear about that.
    expect(await askedFor({ ...two, maintenanceAt: 'next' })).toEqual({
      answer: { kind: 'unreachable' },
      tries: 'cleared',
    })
    bank.play({ maintenanceAt: null })
    expect(await ask({ ...two, refuses: { at: 'next', codes: [9210] } })).toMatchObject({
      kind: 'refused',
      lock: false,
    })
    expect(await ask({ ...two, refuses: { at: 'next', codes: [9942] } })).toMatchObject({
      kind: 'refused',
      lock: true,
    })
    bank.play({ refuses: null })
    expect(await ask({ ...two, wantsApproval: { at: 'next', named: true } })).toEqual({
      kind: 'approval',
    })
  })

  it('may answer with nothing at all, or be nowhere', async () => {
    for (const at of ['first', 'second', 'order'] as const) {
      expect([at, await ask({ emptyAt: at })]).toEqual([at, { kind: 'no_answer' }])
    }

    // A port that was free a moment ago. The first ports Node refuses by itself.
    const gone = await startPracticeBank({ pin })

    await gone.stop()
    expect(await ask({ emptyAt: null }, { url: gone.address })).toEqual({ kind: 'unreachable' })
  })

  it('may offer no CAMT for the account, and is not asked for anything else then', async () => {
    const asked = bank.segments.length

    expect(await ask({ camt: false })).toEqual({ kind: 'no_camt' })
    expect(bank.segments.slice(asked)).not.toContain('HKKAZ')
    expect(logins()).toBe(1)
  })

  it('may not know the account', async () => {
    expect(await ask({}, { iban: 'DE89370400440532013000' })).toEqual({ kind: 'no_account' })
    expect(logins()).toBe(1)
  })

  it('may not answer at any step, or with an error that is no message', async () => {
    for (const at of ['first', 'second', 'order'] as const) {
      expect(await ask({ silentAt: at }, { waitMs: 200 })).toEqual({ kind: 'no_answer' })
      bank.play({ silentAt: null })

      for (const status of [302, 404, 500, 503]) {
        expect(await ask({ instead: { at, status, segments: [] } })).toEqual({
          kind: 'no_answer',
        })
      }

      bank.play({ instead: null })
    }

    expect(await ask({}, { url: 'http://127.0.0.1:1/' })).toEqual({ kind: 'unreachable' })
  })

  it('is asked for no second login once the time is up', async () => {
    const { reached, release } = bank.hold('first')
    const answer = ask({}, { bankMs: 500 })

    await reached
    await new Promise((resolve) => setTimeout(resolve, 600))
    release()
    expect(await answer).toEqual({ kind: 'unreachable' })
    expect(logins()).toBe(1)
    // And for nothing at all where it was up before.
    expect(await ask({}, { bankMs: 0 })).toEqual({ kind: 'unreachable' })
    expect(logins()).toBe(1)
  })
})

describe('a login whose outcome is not clear', () => {
  const no = aboutMessage({ code: 9800, text: 'Abbruch' }, { code: 9942, text: 'PIN ungültig' })
  const approve = aboutOrder(3, { code: 30, text: 'Freigabe' })
  const hitan: AnswerSegment = { id: 'HITAN', version: 7, to: 3, content: '4++X+Y' }
  const broken: AnswerSegment = { id: 'HIBPA', version: 3, content: 'x' }
  const said = (at: Moment, segments: readonly AnswerSegment[], status = 200) =>
    ask({ instead: { at, status, segments } })

  it.each<[string, readonly AnswerSegment[], number]>([
    ['with 0030 and no segment for it', [no, approve], 200],
    ['with 3955 and no segment for it', [no, aboutOrder(3, { code: 3955, text: 'App' })], 200],
    ['with an approval and its segment', [no, approve, hitan], 200],
    ['beside a segment nobody can read', [no, broken], 200],
    ['beside another one', [no, { id: 'HIUPD', version: 6, content: 'x' }], 200],
    ['behind one', [broken, no], 200],
    ['with an error of the server', [no], 500],
  ])('locks with a code for the PIN %s', async (_, segments, status) => {
    for (const at of ['first', 'second'] as const) {
      expect(await said(at, segments, status)).toEqual({
        kind: 'refused',
        lock: true,
        codes: [9800, 9942],
      })
    }
  })

  it('locks with any error at the first login, also where an approval is wanted', async () => {
    const wrong = aboutMessage({ code: 9010, text: 'Fehler' })
    const strong = aboutMessage({ code: 9075, text: 'Starke Anmeldung' })

    expect(await said('first', [wrong, approve, hitan])).toMatchObject({
      lock: true,
      codes: [9010],
    })
    expect(await said('first', [wrong, approve])).toMatchObject({ lock: true, codes: [9010] })
    expect(await said('first', [strong, approve, hitan])).toEqual({ kind: 'approval' })
    expect(await said('first', [strong, approve])).toEqual({ kind: 'approval' })
  })

  it('locks where an answer came that nobody can read, and not where it is the order', async () => {
    for (const at of ['first', 'second'] as const) {
      const unclear = { kind: 'unreadable', lock: true }

      expect(await said(at, [broken])).toEqual(unclear)
      expect(await said(at, [aboutMessage({ code: 20, text: 'Gut' }), broken])).toEqual(unclear)
      expect(await ask({ instead: { at, status: 200, segments: [no], cut: true } })).toEqual(
        unclear,
      )
      // Nor may it come without the Base64 it has to come in, whatever it says.
      expect(await ask({ instead: null, bare: true })).toEqual(unclear)
      bank.play({ bare: false })
    }

    expect(await said('order', [broken])).toEqual({ kind: 'unreadable', lock: false })
  })

  it('takes no text of a document for a code of the bank where the answer breaks off in it', async () => {
    const document = binary(`'HIRMG:3:2+9942::Nein'${'x'.repeat(2_000)}`)

    expect(
      await ask({
        instead: {
          at: 'order',
          status: 200,
          segments: [
            aboutMessage({ code: 20, text: 'Gut' }),
            { id: 'HICAZ', version: 1, content: `a:b+c+${document}` },
          ],
          cut: true,
        },
      }),
    ).toEqual({ kind: 'unreadable', lock: false })
  })

  it('reads the code for the PIN also without the Base64', async () => {
    expect(await ask({ bare: true, refuses: { at: 'first', codes: [9800, 9942] } })).toEqual({
      kind: 'refused',
      lock: true,
      codes: [9800, 9942],
    })
  })

  it('does not lock with a page of the web, which says nothing about a login', async () => {
    for (const at of ['first', 'second', 'order'] as const) {
      expect(await ask({ maintenanceAt: at })).toEqual({ kind: 'no_answer' })
    }
  })
})

describe('the login before the question', () => {
  /** What had been asked for whenever it was said that the last login was taken. */
  const acceptedAt = async (play: Partial<Play>) => {
    const already = bank.segments.length
    const asked: (readonly string[])[] = []

    await ask(play, {
      steps: {
        accepted: () => {
          asked.push(bank.segments.slice(already))

          return Promise.resolve()
        },
      },
    })

    return asked
  }

  it('is taken once the bank has said so, which is told before the question goes out', async () => {
    const asked = await acceptedAt({ documents: [[paid], [fee]], parts: 2 })

    expect(asked).toHaveLength(1)
    expect(asked[0]?.filter((segment) => segment === 'HKIDN')).toHaveLength(2)
    expect(asked[0]).not.toContain('HKCAZ')
  })

  it('is not taken where the bank says anything against it, or nothing', async () => {
    const strange = aboutMessage({ code: 9010, text: 'Fehler' })

    for (const at of ['first', 'second'] as const) {
      expect(await acceptedAt({ refuses: { at, codes: [9800, 9942] } })).toEqual([])
      expect(await acceptedAt({ refuses: { at, codes: [9075] } })).toEqual([])
      expect(await acceptedAt({ refuses: { at, codes: [3938] } })).toEqual([])
      bank.play({ refuses: null })
      expect(await acceptedAt({ instead: { at, status: 200, segments: [strange] } })).toEqual([])
      expect(await acceptedAt({ instead: { at, status: 503, segments: [] } })).toEqual([])
      bank.play({ instead: null })
      expect(await acceptedAt({ wantsApproval: { at, named: true } })).toEqual([])
      bank.play({ wantsApproval: null })
    }
  })
})

describe('what a fetch does to the count of unclear tries', () => {
  const triesAt = async (play: Partial<Play>, change: Change = {}) =>
    (await askedFor({ ...plainPlay, documents: [[paid]], ...play }, { waitMs: 300, ...change }))
      .tries

  it('is to clear it once the bank answers the question, and at no other place', async () => {
    expect(await triesAt({})).toBe('cleared')
    expect(await triesAt({ documents: [] })).toBe('cleared')

    for (const play of [
      { refuses: { at: 'order', codes: [9210] } },
      { wantsApproval: { at: 'order', named: false } },
      { nonsense: '<html></html>' },
      { refuses: { at: 'order', codes: [9050, 9210] } },
    ] as const satisfies readonly Partial<Play>[]) {
      expect([play, await triesAt(play)]).toEqual([play, 'cleared'])
    }
  })

  it('is one more wherever something with the PIN was not answered', async () => {
    for (const at of ['first', 'accounts', 'second', 'order'] as const) {
      for (const play of [
        { silentAt: at },
        { maintenanceAt: at },
        { emptyAt: at },
        { instead: { at, status: 503, segments: [] } },
        { instead: { at, status: 404, segments: [] } },
        { instead: { at, status: 302, segments: [] } },
        { instead: { at, status: 200, segments: [{ id: 'HIBPA', version: 3, content: 'x' }] } },
      ] satisfies readonly Partial<Play>[]) {
        const already = bank.messages

        expect([play, await triesAt(play)]).toEqual([play, 'one_more'])
        // The one left open is the last: the first login, the accounts, signing off, the second, the order.
        expect([play, bank.messages - already]).toEqual([
          play,
          { first: 1, accounts: 2, second: 4, order: 5 }[at],
        ])
      }
    }
  })

  it('is one more where the question is refused with a code that may be about the PIN', async () => {
    // Processing not possible, partly wrong, whatever else, and one of them beside a harmless one.
    for (const codes of [[9010], [9050], [9380], [9999], [9010, 9210]]) {
      const already = bank.messages

      expect([codes, await askedFor({ ...plainPlay, refuses: { at: 'order', codes } })]).toEqual([
        codes,
        {
          answer: {
            kind: 'refused',
            lock: false,
            codes: expect.arrayContaining(codes) as number[],
          },
          tries: 'one_more',
        },
      ])
      expect(bank.messages - already).toBe(5)
    }
  })

  it('is none where a bank that took the login does not answer who signs off', async () => {
    const quiet = [
      { silentAt: 'end' },
      { emptyAt: 'end' },
      { maintenanceAt: 'end' },
    ] as const satisfies readonly Partial<Play>[]

    for (const play of quiet) {
      expect([play, await triesAt(play)]).toEqual([play, 'cleared'])
      expect([play, await triesAt({ ...play, accountIban: 'DE89370400440532013000' })]).toEqual([
        play,
        'kept',
      ])
      expect([play, await triesAt({ ...play, camt: false })]).toEqual([play, 'kept'])

      // One that did not say so is not signed off from: nothing with the PIN is left open there.
      const already = bank.messages

      expect([
        play,
        await triesAt({ ...play, wantsApproval: { at: 'first', named: false } }),
        bank.messages - already,
      ]).toEqual([play, 'kept', 1])
    }

    // The answer stays what it was: the documents, or that the account is not known.
    expect((await ask({ ...plainPlay, documents: [[paid]], emptyAt: 'end' })).kind).toBe(
      'documents',
    )
    expect((await ask({ accountIban: 'DE89370400440532013000' })).kind).toBe('no_account')
  })

  it('is none where nothing went out', async () => {
    const gone = await startPracticeBank({ pin })

    await gone.stop()

    for (const change of [
      { url: gone.address },
      { url: 'https://127.0.0.1:9/' },
      { bankMs: 0 },
      { steps: { opening: () => Promise.resolve(false) } },
      { steps: { opening: () => Promise.reject(new Error('The database is gone.')) } },
    ] satisfies readonly Change[]) {
      expect(await askedFor({}, change)).toEqual({
        answer: { kind: 'unreachable' },
        tries: 'kept',
      })
    }

    expect(logins()).toBe(0)
  })

  it('is none where the bank was clear and did not come to the question', async () => {
    for (const play of [
      { refuses: { at: 'first', codes: [9075] } },
      { refuses: { at: 'second', codes: [9075] } },
      { wantsApproval: { at: 'first', named: true } },
      { wantsApproval: { at: 'first', named: false, code: 3955 } },
      { wantsApproval: { at: 'second', named: true, code: 3955 } },
      { camt: false },
      { accountIban: 'DE89370400440532013000' },
    ] as const satisfies readonly Partial<Play>[]) {
      expect([play, await triesAt(play)]).toEqual([play, 'kept'])
    }
  })

  it('is one more where the login was answered without a sign that it was taken', async () => {
    // A warning about the user nobody here knows, alone and beside a login that seems fine.
    // Nothing more goes out then, not even to sign off.
    for (const [at, messages] of [
      ['first', 1],
      ['second', 4],
    ] as const) {
      for (const codes of [[3999], [3920, 3999], [20, 3917], [10]]) {
        const segments = [aboutMessage(...codes.map((code) => ({ code, text: 'Hinweis' })))]
        const already = bank.messages
        const said = await askedFor({ instead: { at, status: 200, segments } })

        expect([at, codes, said, bank.messages - already]).toEqual([
          at,
          codes,
          { answer: { kind: 'unclear' }, tries: 'one_more' },
          messages,
        ])
      }
    }
  })

  it('is written down before the PIN goes out, once', async () => {
    const already = bank.logins
    const seen: number[] = []

    await triesAt(
      {},
      {
        steps: {
          opening: () => {
            seen.push(bank.logins - already)

            return Promise.resolve(true)
          },
        },
      },
    )
    expect(seen).toEqual([0])
  })
})

describe('a code that says the PIN is good for nothing', () => {
  it.each([...alwaysLock])('ends the fetch, and nothing more goes out after %i', async (code) => {
    for (const [at, before] of [
      ['first', ['HKIDN', 'HKVVB', 'HKSYN']],
      ['accounts', ['HKSPA']],
      ['second', ['HKIDN', 'HKVVB']],
    ] as const) {
      const already = bank.segments.length

      await refusedAt(at, code)
      expect(bank.segments.slice(already).slice(-before.length)).toEqual(before)
    }

    const already = bank.segments.length

    await refusedAt('order', code)
    expect(bank.segments.slice(already).at(-1)).toBe('HKCAZ')
  })
})

describe('the question whether a bank is there', () => {
  const access = () => ({ url: bank.address, bankCode: practiceBankCode, productId: 'UEBUNG' })
  const there = (play: Partial<Play> = {}, waitMs = 300) => {
    bank.play(play)

    return bankIsThere(access(), performance.now() + 5_000, waitMs)
  }

  it('is answered by any message of a bank, and by nothing else', async () => {
    expect(await there()).toBe(true)
    expect(await there({ refuses: { at: 'anonymous', codes: [9800, 9942] } })).toBe(true)
    bank.play({ refuses: null })

    const segments = [{ id: 'HIBPA', version: 3, content: 'x' }]

    expect(await there({ instead: { at: 'anonymous', status: 200, segments } })).toBe(true)
    bank.play({ instead: null })

    for (const play of [
      { silentAt: 'anonymous' },
      { maintenanceAt: 'every' },
      { emptyAt: 'anonymous' },
      { instead: { at: 'anonymous', status: 503, segments: [] } },
    ] as const satisfies readonly Partial<Play>[]) {
      expect([play, await there({ ...plainPlay, ...play })]).toEqual([play, false])
    }

    expect(await bankIsThere({ ...access(), url: 'http://127.0.0.1:1/' }, 1e9, 300)).toBe(false)
    expect(await bankIsThere(access(), 0, 300)).toBe(false)
  })

  it('names neither the PIN nor the login, and asks for nothing', async () => {
    const sent: string[] = []
    const listening = createServer((request, response) => {
      const chunks: Buffer[] = []

      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const body = Buffer.concat(chunks)

        sent.push(Buffer.from(body.toString(), 'base64').toString('latin1'))
        void fetch(bank.address, { method: 'POST', body })
          .then((answer) => answer.text())
          .then((text) => response.end(text))
      })
    })

    await new Promise<void>((resolve) => {
      listening.listen(0, '127.0.0.1', resolve)
    })

    const { port } = listening.address() as AddressInfo
    const url = `http://127.0.0.1:${String(port)}/`
    const already = bank.segments.length

    // As after a fetch in the same process, whose number of the system must not come along.
    await ask({}, { url })
    expect(sent.join('\n')).toContain(practiceLogin)
    expect(sent.join('\n')).toContain(pin)
    expect(sent.join('\n')).toMatch(/UEBUNG[0-9a-f]{16}/)
    sent.length = 0

    const asked = bank.segments.length
    const anonymous = bank.anonymous

    expect(await bankIsThere({ ...access(), url }, performance.now() + 5_000, 5_000)).toBe(true)
    listening.close()
    expect(bank.segments.slice(asked)).toEqual(['HKIDN', 'HKVVB', 'HKEND'])
    expect(bank.anonymous - anonymous).toBe(1)
    expect(asked).toBeGreaterThan(already)
    expect(sent).toHaveLength(2)

    for (const message of sent) {
      expect(message).toMatch(/^HNHBK/)
      expect(message).not.toMatch(/HNSHK|HNSHA|HNVSD|UEBUNG[0-9a-f]{16}/)
      expect(message).not.toContain(practiceLogin)
      expect(message).not.toContain(pin)
    }
  })
})

describe('many documents', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => [{ ...paid, cents: 100 + index }])

  it('are all there with 99 in one segment, and none with more, which the library cuts', async () => {
    for (const [count, parts] of [
      [98, 1],
      [99, 1],
      [198, 2],
      [297, 3],
    ] as const) {
      const answer = await ask({ documents: many(count), parts })

      // Every one of them, byte for byte, and not only as many.
      expect(
        answer.kind === 'documents' && answer.documents.map((each) => Buffer.from(each)),
      ).toEqual(bank.sent.map((each) => Buffer.from(each)))
      expect(bank.sent).toHaveLength(count)
    }

    bank.play({ parts: 1 })

    for (const count of [100, 120]) {
      expect(await ask({ documents: many(count) })).toEqual({ kind: 'unreadable', lock: false })
    }
  })

  it('are all there where they are divided among messages', async () => {
    expect(await ask({ documents: many(101), parts: 101 })).toMatchObject({
      documents: { length: 101 },
    })
    expect(await ask({ documents: many(250), parts: 5 })).toMatchObject({
      documents: { length: 250 },
    })
    expect(await ask({ documents: many(240), parts: 2 })).toEqual({
      kind: 'unreadable',
      lock: false,
    })
  })
})

describe('what the library does not hand over', () => {
  const document = binary(
    statementOf([paid], '0', {
      iban: practiceIban,
      from: null,
      references: 'same',
      balances: 'right',
      quote: '"',
    }) ?? '',
  )
  const about = `${practiceIban}:UEBUNGDEXXX:202051::280:${practiceBankCode}+camt`
  const segment = (booked: string, version = 1): AnswerSegment => ({
    id: 'HICAZ',
    version,
    to: 3,
    content: `${about}+${booked}`,
  })
  const answered = (code: number, ...segments: readonly AnswerSegment[]) =>
    ask({
      instead: {
        at: 'order',
        status: 200,
        segments: [
          aboutMessage({ code: 10, text: 'Gut' }),
          aboutOrder(3, { code, text: 'Gut' }),
          ...segments,
        ],
      },
    })
  const unreadable = { kind: 'unreadable', lock: false }

  it('is noticed, and nothing is taken where a document is missing', async () => {
    // It leaves out a segment of a version it does not know, without a word.
    expect(await answered(20, segment(document), segment(document, 2))).toEqual(unreadable)
    expect(await answered(20, segment(document, 2))).toEqual(unreadable)
    expect(await answered(3010, segment(document, 2))).toEqual(unreadable)
    // Nobody knows where such a version has its documents.
    expect(await answered(20, segment(document), segment(`+${document}`, 2))).toEqual(unreadable)
  })

  it('is nothing where all of them are there, or there are none', async () => {
    const documents = (length: number) => ({ kind: 'documents', documents: { length } })

    expect(await answered(20, segment(document))).toMatchObject(documents(1))
    expect(await answered(20, segment(`${document}:${document}`), segment(document))).toMatchObject(
      documents(3),
    )
    expect(await answered(20, segment(document), segment(':'))).toMatchObject(documents(1))
    expect(await answered(20, segment(document), segment('', 2))).toMatchObject(documents(1))
    // What is announced alone does not count, however much there is.
    expect(await answered(20, segment(`${document}+${document}:${document}`))).toMatchObject(
      documents(1),
    )
    expect(await answered(3010)).toMatchObject(documents(0))
    expect(await answered(3010, segment(':'))).toMatchObject(documents(0))
  })
})

describe('the connection to a bank', () => {
  it('sends what signs in, asks and signs out, and nothing that moves money', async () => {
    await ask()
    // With everything this file has sent so far.
    expect(new Set(bank.segments)).toEqual(
      new Set(['HKIDN', 'HKVVB', 'HKSYN', 'HKSPA', 'HKCAZ', 'HKEND']),
    )
  })

  it('lets nothing out that the bank wrote, the PIN least of all', async () => {
    const answers = [
      await ask({ repeatsPin: true }, { pin: 'falsch-4711' }),
      await ask({ repeatsPin: true, refuses: { at: 'second', codes: [9800, 9942] } }),
      await ask({ repeatsPin: true, refuses: { at: 'order', codes: [9210] } }),
    ]

    expect(answers.map(({ kind }) => kind)).toEqual(['refused', 'refused', 'refused'])
    expect(JSON.stringify(answers)).not.toMatch(/falsch-4711|geheim-0815|PIN/)
  })

  it('is the only place that knows the library', () => {
    const source = fileURLToPath(new URL('../../', import.meta.url))
    const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
    )

    expect(
      files
        .filter((file) =>
          /['"]lib-fints(\/[^'"]*)?['"]/.test(readFileSync(join(source, file), 'utf8')),
        )
        .map((file) => relative(source, join(source, file)).replaceAll('\\', '/')),
    ).toEqual(['bank/fetching/fints.ts'])
  })
})
