import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FinTSClient, FinTSConfig } from 'lib-fints'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readStatements } from '../../bank/read-camt.js'
import { type CamtEntry, camtStatement } from '../../bank/test-camt.js'
import {
  type Play,
  type PracticeBank,
  practiceCases,
  practiceIban,
  plainPlay,
  practiceLogin,
  startPracticeBank,
} from './practice-bank.js'
import { practiceBankCode } from './messages.js'

/**
 * The bank to practise with, asked by the library as it comes, without
 * anything of ours in between.
 */

const pin = 'geheim-0815'

const paid: CamtEntry = {
  on: '2026-12-20',
  cents: 11_900,
  name: 'Käthe Müller',
  iban: 'DE89370400440532013000',
  purpose: 'Rechnung RE-1, Straße 7',
}
const fee: CamtEntry = { on: '2026-12-21', cents: -1_290, purpose: 'Entgelt für Kontoführung' }
const older: CamtEntry = { on: '2026-12-01', cents: 5_000, name: 'Davor' }

let bank: PracticeBank

beforeEach(async () => {
  bank = await startPracticeBank({ pin })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await bank.stop()
})

async function fetched(change: Partial<Play>, since = '2026-12-15') {
  bank.play(change)

  const config = FinTSConfig.forFirstTimeUse(
    'UEBUNG',
    '1',
    bank.address,
    practiceBankCode,
    practiceLogin,
    pin,
  )
  const client = new FinTSClient(config)
  const signedIn = await client.synchronize()
  const account = config.bankingInformation.upd?.bankAccounts[0]

  if (!signedIn.success || account === undefined) {
    throw new Error('The practice bank refused the login.')
  }

  return {
    config,
    account,
    answer: await client.getAccountStatements(account, new Date(`${since}T00:00:00Z`)),
  }
}

/** A message by hand, without a signature and with the length it says. */
async function posted(body: string, number = 1) {
  const head = (length: number) =>
    `HNHBK:1:3+${String(length).padStart(12, '0')}+300+0+${String(number)}'`
  const end = `HNHBS:9:1+${String(number)}'`
  const message = head(head(0).length + body.length + end.length) + body + end
  const answer = await fetch(bank.address, {
    method: 'POST',
    body: Buffer.from(message, 'latin1').toString('base64'),
  })

  return Buffer.from(await answer.text(), 'base64').toString('latin1')
}

describe('the practice bank', () => {
  it('gives the library the transactions from the day it asks for', async () => {
    const { account, answer } = await fetched({ documents: [[older, paid, fee]] })

    expect(account.iban).toBe(practiceIban)
    expect(answer.success).toBe(true)
    expect(answer.rawDocuments).toHaveLength(1)

    const [statement] = readStatements(answer.rawDocuments?.[0]?.bytes ?? new Uint8Array())

    expect(statement?.iban).toBe(practiceIban)
    expect(statement?.transactions).toMatchObject([
      { bookedOn: '2026-12-20', partnerName: 'Käthe Müller', purpose: 'Rechnung RE-1, Straße 7' },
      { bookedOn: '2026-12-21', amountCents: -1_290 },
    ])
    expect(bank.lastFrom).toBe('2026-12-15')
    // Two dialogs, each with a login and an end.
    expect(bank.logins).toBe(2)
    expect(bank.segments).toEqual([
      'HKIDN',
      'HKVVB',
      'HKSYN',
      'HKSPA',
      'HKEND',
      'HKIDN',
      'HKVVB',
      'HKCAZ',
      'HKEND',
    ])
  })

  it('sends another document each time, with the same numbers of nineteen digits or with new ones', async () => {
    const read = async (change: Partial<Play>) =>
      Buffer.from(
        (await fetched({ documents: [[paid, { ...paid }]], ...change })).answer.rawDocuments?.[0]
          ?.bytes ?? [],
      ).toString('utf8')
    const numbers = (text: string) =>
      [...text.matchAll(/<AcctSvcrRef>(\d{19})</g)].map(([, n]) => n)

    const [first, second, other] = [
      await read({}),
      await read({}),
      await read({ references: 'new' }),
    ]

    expect(first).not.toBe(second)
    // At each entry and in its details, and two transactions that look alike have two of them.
    expect(numbers(first)).toHaveLength(4)
    expect(new Set(numbers(first)).size).toBe(2)
    expect(numbers(second)).toEqual(numbers(first))
    expect(numbers(other).some((number) => numbers(first).includes(number))).toBe(false)
  })

  it('divides what it has into parts, and none of them is lost', async () => {
    const documents = [[older, paid], [fee], [{ ...paid, on: '2026-12-22' }]]
    const { answer } = await fetched({ documents, parts: 3, quote: "'" })

    expect(answer.success).toBe(true)
    expect(answer.rawDocuments?.map(({ bytes }) => Buffer.from(bytes))).toEqual(
      bank.sent.map((bytes) => Buffer.from(bytes)),
    )
    expect(answer.rawDocuments).toHaveLength(3)
    expect(bank.segments.filter((segment) => segment === 'HKCAZ')).toHaveLength(3)
  })

  it('says it where there is nothing, and leaves what is announced apart', async () => {
    const none = await fetched({ documents: [[older]] })

    expect(none.answer.success).toBe(true)
    expect(none.answer.bankAnswers.map(({ code }) => code)).toContain(3010)
    expect(none.answer.rawDocuments).toEqual([])

    const noted = { ...paid, status: 'PDNG' }
    const replies: Promise<string>[] = []
    const straight = globalThis.fetch

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (...asked) => {
      const reply = await straight(...asked)

      replies.push(reply.clone().text())

      return reply
    })

    const both = await fetched({ documents: [[fee]], noted: [noted] })
    const said = (await Promise.all(replies))
      .map((reply) => Buffer.from(reply, 'base64').toString('utf8'))
      .filter((reply) => reply.includes('HICAZ:'))

    expect(both.answer.success).toBe(true)
    expect(both.answer.rawDocuments).toHaveLength(1)
    // It was sent all the same, behind what is booked and not among it.
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(/Entgelt für Kontoführung[^]*<\/Document>\+@\d+@[^]*PDNG/)
    expect(Buffer.from(both.answer.rawDocuments?.[0]?.bytes ?? []).toString()).not.toContain('PDNG')
  })

  it('takes other transactions over HTTP, which is how the preview fills it', async () => {
    const answer = await fetch(new URL('/practice/entries', bank.address), {
      method: 'PUT',
      body: JSON.stringify({ documents: [[paid]] }),
    })

    expect(answer.status).toBe(204)
    expect((await fetched({})).answer.rawDocuments).toHaveLength(1)

    for (const wrong of [
      null,
      {},
      { documents: [paid] },
      { documents: [[null]] },
      { documents: [[{ on: '20.12.2026', cents: 1 }]] },
      { documents: [[{ on: '2026-12-20' }]] },
      { documents: [[paid]], noted: paid },
      { documents: [[paid]], noted: [null] },
    ]) {
      const refused = await fetch(new URL('/practice/entries', bank.address), {
        method: 'PUT',
        body: JSON.stringify(wrong),
      })

      expect(refused.status).toBe(400)
    }

    expect((await fetched({})).answer.rawDocuments).toHaveLength(1)
  })

  it('plays a fault from outside by its name, and keeps the transactions it has', async () => {
    const choose = async (wanted: unknown) =>
      (
        await fetch(new URL('/practice/case', bank.address), {
          method: 'PUT',
          body: JSON.stringify(wanted),
        })
      ).status

    bank.play({ documents: [[paid]] })
    expect(Object.keys(practiceCases)).toEqual([
      'fine',
      'slow',
      'silent',
      'silent_order',
      'maintenance',
      'approval',
      'refused_order',
      'unreadable',
      'no_account',
      'no_camt',
      'refused_pin',
      'unreadable_login',
    ])
    // With the login and the PIN that are good: nothing but the case refuses them.
    const signedIn = async () => {
      const answer = await new FinTSClient(
        FinTSConfig.forFirstTimeUse(
          'UEBUNG',
          '1',
          bank.address,
          practiceBankCode,
          practiceLogin,
          pin,
        ),
      ).synchronize()

      return [answer.success, answer.bankAnswers.some(({ code }) => code === 9942)]
    }

    expect(await choose('refused_pin')).toBe(204)
    expect(await signedIn()).toEqual([false, true])
    expect(await choose('fine')).toBe(204)
    expect(await signedIn()).toEqual([true, false])
    expect(await choose('no_camt')).toBe(204)

    const without = await fetched({})

    // The bank has it, and the account does not.
    expect(without.config.isTransactionSupported('HKCAZ')).toBe(true)
    expect(without.config.isAccountTransactionSupported(without.account, 'HKCAZ')).toBe(false)
    // Each begins from a bank without a fault: nothing of the one before is left.
    expect(await choose('fine')).toBe(204)

    const again = await fetched({})

    expect(again.config.isAccountTransactionSupported(again.account, 'HKCAZ')).toBe(true)
    expect(again.answer.rawDocuments).toHaveLength(1)

    for (const wanted of ['toString', 'refused', '', 7, null, { silentAt: 'first' }]) {
      expect([wanted, await choose(wanted)]).toEqual([wanted, 400])
    }

    expect((await fetched({})).answer.rawDocuments).toHaveLength(1)
  })

  it('takes somebody who is no customer, and tells no more than its parameters', async () => {
    const ask = async (change: Partial<Play> = {}) => {
      bank.play({ refuses: null, ...change })

      const client = new FinTSClient(
        FinTSConfig.forFirstTimeUse('UEBUNG', '1', bank.address, practiceBankCode),
      )

      return client.synchronize()
    }
    const answer = await ask()

    expect(answer.success).toBe(true)
    expect(answer.bankingInformation?.bpd).toBeDefined()
    expect(answer.bankingInformation?.upd).toBeUndefined()
    expect(bank).toMatchObject({ anonymous: 1, logins: 0, wrongPins: 0 })
    expect(bank.segments).toEqual(['HKIDN', 'HKVVB', 'HKEND'])

    // It may also not have it, which is an answer as well.
    const refused = await ask({ refuses: { at: 'anonymous', codes: [9800] } })

    expect(refused.bankAnswers.map(({ code }) => code)).toEqual([9800])
    expect(bank).toMatchObject({ anonymous: 2, logins: 0 })
  })

  it('counts what came with a wrong PIN from when on it looks at it, also where it says nothing', async () => {
    const wrong = async (change: Partial<Play>) => {
      const before = bank.wrongPins

      bank.play({ ...plainPlay, documents: [[paid]], ...change })

      const config = FinTSConfig.forFirstTimeUse(
        'UEBUNG',
        '1',
        bank.address,
        practiceBankCode,
        practiceLogin,
        'falsch',
      )
      const client = new FinTSClient(config)

      await client.synchronize()

      const account = config.bankingInformation.upd?.bankAccounts[0]

      if (account !== undefined) {
        await client.getAccountStatements(account, new Date('2026-12-15T00:00:00Z'))
      }

      return bank.wrongPins - before
    }

    for (const looksAtPinFrom of ['first', 'second', 'order'] as const) {
      expect([looksAtPinFrom, await wrong({ looksAtPinFrom })]).toEqual([looksAtPinFrom, 1])
    }

    expect(await wrong({ emptyAt: 'first' })).toBe(1)
  })

  it('may take its time over the transactions, and ends all the same', async () => {
    const before = performance.now()

    expect((await fetched({ documents: [[paid]], waitsMs: 300 })).answer.success).toBe(true)
    expect(performance.now() - before).toBeGreaterThan(290)
  })

  it('refuses a segment it does not know, above all one that moves money', async () => {
    const answer = await posted("HKIDN:3:2+280:12030000+u+0+1'HKCCS:4:1+x'")

    expect(answer).toContain('9010')
    expect(answer).not.toContain('HISYN')
    expect(bank.segments).toEqual(['HKIDN', 'HKCCS'])
  })

  it('refuses a message with the number or the length of another', async () => {
    const wrong = 'Nummer oder Länge der Nachricht stimmt nicht.'

    // The login is refused as well, with 9800 too: what tells them apart is the reason.
    expect(await posted("HKIDN:3:2+280:12030000+u+0+1'")).not.toContain(wrong)
    expect(await posted("HKIDN:3:2+280:12030000+u+0+1'", 2)).toContain(wrong)

    const answer = await fetch(bank.address, {
      method: 'POST',
      body: Buffer.from(
        "HNHBK:1:3+000000000001+300+0+1'HKIDN:3:2+280:12030000+u+0+1'HNHBS:9:1+1'",
      ).toString('base64'),
    })

    expect(Buffer.from(await answer.text(), 'base64').toString('latin1')).toContain(wrong)
  })

  it('stops with a connection open that it never answered', async () => {
    bank.play({ silentAt: 'first' })

    const { reached, release } = bank.hold('first')
    const waiting = posted("HKIDN:3:2+280:12030000+u+0+1'HKSYN:4:3+0'").then(
      () => 'answered',
      () => 'broken off',
    )

    await reached
    release()
    await bank.stop()

    expect(await waiting).toBe('broken off')

    bank = await startPracticeBank({ pin })
  })
})

describe('what the practice bank is made of', () => {
  const folder = dirname(fileURLToPath(import.meta.url))
  const imported = (file: string): readonly string[] =>
    [
      ...readFileSync(file, 'utf8').matchAll(
        /(?:^|\n)(?:import|export)(?!\s+type\s)[^'";]*?from\s*'([^']+)'|import\(\s*'([^']+)'\s*\)|(?:^|\n)import\s*'([^']+)'/g,
      ),
    ].map(([, from, lazy, bare]) => from ?? lazy ?? bare ?? '')

  it('is Node and the statements of the tests, because its container has nothing else', () => {
    const seen = new Set<string>()
    const foreign: string[] = []
    // With the same sign on every system: Windows has another one.
    const named = (file: string) => relative(folder, file).replaceAll('\\', '/')
    const walk = (file: string) => {
      if (seen.has(file)) {
        return
      }

      seen.add(file)

      for (const name of imported(file)) {
        if (name.startsWith('.')) {
          walk(join(dirname(file), name.replace(/\.js$/, '.ts')))
        } else if (!isBuiltin(name)) {
          foreign.push(`${named(file)}: ${name}`)
        }
      }
    }

    walk(join(folder, 'main.ts'))

    expect(foreign).toEqual([])
    expect([...seen].map(named).sort()).toEqual([
      '../../bank/test-camt.ts',
      '../refuse-production.ts',
      'main.ts',
      'messages.ts',
      'practice-bank.ts',
      'statements.ts',
    ])
  })

  it('finds a package where there is one', () => {
    expect(imported(join(folder, '..', 'preview-database.ts'))).toContain('pg')
  })
})

describe('a statement of the tests', () => {
  const iban = 'DE02120300000000202051'

  it('is what it was where nothing more is asked of it', () => {
    expect(camtStatement(iban, [])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">' +
        '<BkToCstmrStmt><GrpHdr><MsgId>M-1</MsgId></GrpHdr><Stmt><Id>A-1</Id>' +
        `<Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy>` +
        '<Svcr><FinInstnId><Nm>Volksbank Musterstadt</Nm></FinInstnId></Svcr></Acct>' +
        '</Stmt></BkToCstmrStmt></Document>',
    )
  })

  it('names its balances, its number and its moment where they are given', () => {
    const text = camtStatement(iban, [], {
      balances: { openingCents: 100, closingCents: -250 },
      messageId: 'M-7',
      madeAt: '2026-12-29T14:32:00Z',
      quote: "'",
    })

    expect(text).toMatch(/^<\?xml version='1\.0' encoding='UTF-8'\?>/)
    expect(text).toContain('<MsgId>M-7</MsgId><CreDtTm>2026-12-29T14:32:00Z</CreDtTm>')
    expect(text).toMatch(/<Cd>OPBD<\/Cd>.*1\.00.*CRDT.*<Cd>CLBD<\/Cd>.*2\.50.*DBIT/)
  })
})
