import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  imapMailbox,
  type MailboxConnection,
  MailboxRefused,
  MailboxUnreachable,
} from './client.js'
import { type FakeImapOptions, type FakeImapServer, fakeImapServer } from './test-imap.js'

/** The way to a mailbox over the line (#339), against a server that speaks just enough IMAP. */

/** For the fake server alone, which has no certificate. */
const inTheClear = { secure: false, doSTARTTLS: false }
const here = { internalHosts: ['127.0.0.1'] }

let server: FakeImapServer | undefined

async function listening(options: FakeImapOptions = {}): Promise<MailboxConnection> {
  server = await fakeImapServer(options)

  return {
    host: '127.0.0.1',
    port: server.port,
    security: 'starttls',
    username: 'rechnung@nord.example.de',
    password: 'geheim',
    folder: 'INBOX',
  }
}

const refusal = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work
  } catch (error) {
    return error as Error
  }

  throw new Error('It went through')
}

afterEach(async () => {
  await server?.close()
  server = undefined
})

describe('a mailbox', () => {
  it('lists the mails after a number, hands one over as it came and marks it as read', async () => {
    const source = 'From: gh@example.de\r\nSubject: Rechnung\r\n\r\nAnbei.\r\n'
    const connection = await listening({
      mails: [
        { uid: 8, arrivedAt: new Date('2026-11-30T06:00:00Z'), source: 'zu alt\r\n' },
        { uid: 10, arrivedAt: new Date('2026-12-18T06:00:00Z'), source: 'alt\r\n' },
        { uid: 12, arrivedAt: new Date('2026-12-19T06:00:00Z'), source },
      ],
    })
    const session = await imapMailbox(here, inTheClear)(connection)

    expect([session.uidValidity, session.uidNext]).toEqual(['7', 13])
    expect(await session.after(10)).toEqual([
      { uid: 12, size: source.length, arrivedAt: new Date('2026-12-19T06:00:00Z') },
    ])
    // The server answers "13:*" with the newest mail, which was read already.
    expect(await session.after(12)).toEqual([])
    expect((await session.since(new Date('2026-12-01'))).map((mail) => mail.uid)).toEqual([10, 12])
    expect(Buffer.from((await session.source(12)) ?? []).toString()).toBe(source)
    expect(await session.source(99)).toBeNull()
    expect(server?.read.size).toBe(0)
    await session.markRead(12)
    expect([...(server?.read ?? [])]).toEqual([12])
    await session.close()
    // Read without marking: the mail stays new for whoever opens the mailbox.
    expect(server?.commands.join('\n')).toContain('BODY.PEEK[]')
  })

  it('sends no login where the line stays in the clear', async () => {
    const connection = await listening()
    const error = await refusal(imapMailbox(here)(connection))

    expect(error).toBeInstanceOf(MailboxRefused)
    expect(error.message).toContain('keine verschlüsselte Verbindung')
    expect(server?.commands).not.toContain('LOGIN')
  })

  it('says what is wrong, and never in the words of the server', async () => {
    const connection = await listening()
    const open = imapMailbox(here, inTheClear)
    const login = await refusal(open({ ...connection, password: 'falsch' }))
    const folder = await refusal(open({ ...connection, folder: 'Rechnungen' }))

    for (const wrong of [{ password: 'geheimx' }, { username: 'xrechnung@nord.example.de' }]) {
      expect(await refusal(open({ ...connection, ...wrong }))).toBeInstanceOf(MailboxRefused)
    }

    expect(login).toBeInstanceOf(MailboxRefused)
    expect(login.message).toContain('lehnt die Anmeldung ab')
    expect(login.message).not.toContain('secret words')
    expect(folder).toBeInstanceOf(MailboxRefused)
    expect(folder.message).toContain('Den Ordner „Rechnungen“ gibt es')
  })

  it('tells a server that is away from a setting that is wrong', async () => {
    const connection = await listening()

    await server?.close()
    expect(await refusal(imapMailbox(here, inTheClear)(connection))).toBeInstanceOf(
      MailboxUnreachable,
    )
  })

  it('goes to no address inside that nobody vouched for, and to no port but those of IMAP', async () => {
    const connection = await listening()
    const inside = await refusal(imapMailbox({ internalHosts: [] }, inTheClear)(connection))

    expect(inside).toBeInstanceOf(MailboxRefused)
    expect(inside.message).toContain('internen Netz')
    expect(server?.commands).toEqual([])

    const port = await refusal(
      imapMailbox({ internalHosts: [] })({ ...connection, host: '192.0.2.1', port: 25 }),
    )

    expect(port.message).toContain('993 mit TLS')
  })

  it('takes a refused search for no answer, and not for an empty folder', async () => {
    const connection = await listening({ refusesSearch: true })
    const session = await imapMailbox(here, inTheClear)(connection)

    await expect(session.since(new Date())).rejects.toBeInstanceOf(MailboxUnreachable)
    await session.close()
  })

  it.each([
    ['UNAVAILABLE', '[UNAVAILABLE] Temporary authentication failure', MailboxUnreachable],
    ['LIMIT', '[LIMIT] slow down', MailboxUnreachable],
    ['no code', '[ALERT] Too many simultaneous connections. (Failure)', MailboxUnreachable],
    ['a wrong password', '[AUTHENTICATIONFAILED] Temporarily wrong', MailboxRefused],
    ['a refusal in words', '[ALERT] Application-specific password required', MailboxRefused],
    ['a bare refusal', 'LOGIN failed.', MailboxRefused],
  ])('comes again where the server cannot take the login right now: %s', async (_, said, kind) => {
    const connection = await listening({ refusesLogin: said })
    const error = await refusal(imapMailbox(here, inTheClear)(connection))

    expect(error).toBeInstanceOf(kind)
    expect(error.message).not.toContain(said.slice(-10))
  })

  it('comes again to a server that hangs up in the middle of the handshake', async () => {
    const connection = await listening({ hangsUp: true })
    const error = await refusal(imapMailbox(here)({ ...connection, security: 'tls' }))

    expect(error).toBeInstanceOf(MailboxUnreachable)
    expect(server?.commands).not.toEqual([])
  })

  it.each([
    ['mail', 100_000_000],
    ['list', 70_000_000],
    ['search', 70_000_000],
  ] as const)('hangs up on a server that sends a %s without end', async (floods, most) => {
    const connection = await listening({
      floods,
      mails: [{ uid: 12, arrivedAt: new Date('2026-12-19T06:00:00Z'), source: 'x\r\n' }],
    })
    const session = await imapMailbox(here, inTheClear)(connection)
    const asked = floods === 'mail' ? session.source(12) : session.after(9)

    await expect(asked).rejects.toBeInstanceOf(MailboxUnreachable)
    // What was on its way when it was noticed comes on top of the limit, and is
    // more the busier the machine: without the limit there would be no end.
    expect(server?.flooded.bytes).toBeLessThan(most)
    await session.close()
  })

  it('lists the oldest hundred of many, and nothing of an empty folder', async () => {
    const many = await imapMailbox(
      here,
      inTheClear,
    )(
      await listening({
        mails: Array.from({ length: 250 }, (_, index) => ({
          uid: 250 - index,
          arrivedAt: new Date('2026-12-19T06:00:00Z'),
          source: 'x\r\n',
        })),
      }),
    )

    expect((await many.after(20)).map((mail) => mail.uid)).toEqual(
      Array.from({ length: 100 }, (_, index) => 21 + index),
    )
    await many.close()
    await server?.close()

    const none = await imapMailbox(here, inTheClear)(await listening())

    expect(await none.after(0)).toEqual([])
    expect(await none.since(new Date('2026-12-01'))).toEqual([])
    await none.close()
  })

  it('takes mails that are gone meanwhile for no answer: others may stand behind them', async () => {
    const connection = await listening({
      forgets: true,
      mails: [{ uid: 12, arrivedAt: new Date('2026-12-19T06:00:00Z'), source: 'x\r\n' }],
    })
    const session = await imapMailbox(here, inTheClear)(connection)

    await expect(session.since(new Date('2026-12-01'))).rejects.toBeInstanceOf(MailboxUnreachable)
    await session.close()
  })

  it('takes a mail without a day there is as one of today', async () => {
    const connection = await listening({
      internalDate: '99-Foo-2026 99:99:99 +0000',
      mails: [{ uid: 12, arrivedAt: new Date('2026-12-19T06:00:00Z'), source: 'x\r\n' }],
    })
    const session = await imapMailbox(here, inTheClear)(connection)
    const [mail] = await session.after(9)

    expect(Math.abs((mail?.arrivedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    await session.close()
  })

  it('leaves a server that keeps talking and never answers', async () => {
    const connection = await listening({ drips: true })
    const session = await imapMailbox(here, inTheClear, { openingMs: 5_000, wholeMs: 200 })(
      connection,
    )

    await expect(session.after(9)).rejects.toBeInstanceOf(MailboxUnreachable)
    await session.close()
  })

  it('writes no list of millions for a folder that says it has them', async () => {
    const opened = await listening({ claims: { opened: 20_000_000 } })

    expect(await refusal(imapMailbox(here, inTheClear)(opened))).toBeInstanceOf(MailboxRefused)
    await server?.close()

    const later = await listening({ claims: { searched: 20_000_000 } })
    const session = await imapMailbox(here, inTheClear)(later)

    await expect(session.after(9)).rejects.toBeInstanceOf(MailboxUnreachable)
    // The line ended there: with the list written, its first mails would be asked for.
    expect(server?.commands.join('\n')).toContain('UID SEARCH')
    expect(server?.commands.join('\n')).not.toContain('UID FETCH')
    session.end()
  })

  it.each([1, 2])('asks on where the server looks at the newest %i only', async (looksAt) => {
    const connection = await listening({
      looksAt,
      mails: [11, 12, 13, 14, 15].map((uid) => ({
        uid,
        arrivedAt: new Date(uid === 11 ? '2026-11-01T10:00:00Z' : '2026-12-01T10:00:00Z'),
        source: 'x',
      })),
    })
    const session = await imapMailbox(here, inTheClear)(connection)

    // All of them, and in their order: the pass goes on behind one that is
    // never handed over only where it knows of another.
    expect((await session.after(10)).map((mail) => mail.uid)).toEqual([11, 12, 13, 14, 15])
    expect((await session.after(12)).map((mail) => mail.uid)).toEqual([13, 14, 15])
    // The day holds for each of the questions, not for the first alone.
    expect((await session.since(new Date('2026-11-20T00:00:00Z'))).map((mail) => mail.uid)).toEqual(
      [12, 13, 14, 15],
    )
    await session.close()
  })

  it('takes a mail named twice for one, with the size and the day it was named with', async () => {
    const arrivedAt = new Date('2026-12-01T10:00:00Z')
    const connection = await listening({
      namesAgain: true,
      mails: [{ uid: 12, arrivedAt, source: 'x' }],
    })
    const session = await imapMailbox(here, inTheClear)(connection)

    expect(await session.after(10)).toEqual([{ uid: 12, size: 1, arrivedAt }])
    await session.close()
  })

  it('gathers no more numbers over all parts than a folder may have', async () => {
    const connection = await listening({ parts: 6, claims: { opened: 300_000 } })
    const session = await imapMailbox(here, inTheClear)(connection)

    await expect(session.after(10)).rejects.toThrow('unvollständig geantwortet')
    // The second part is one too many, and no third is asked for.
    expect(server?.commands.filter((each) => each.startsWith('UID SEARCH'))).toHaveLength(2)
    session.end()
  })

  it('takes no answer without a list for an empty folder', async () => {
    const connection = await listening({ listsNone: true })
    const session = await imapMailbox(here, inTheClear)(connection)

    await expect(session.since(new Date(0))).rejects.toThrow('unvollständig geantwortet')
    expect(await session.after(10)).toEqual([])
    await session.close()
  })

  it.each(['left out', 'NIL', 'empty'] as const)(
    'takes no mail for gone whose text is %s',
    async (keepsText) => {
      const connection = await listening({
        keepsText,
        mails: [{ uid: 12, arrivedAt: new Date(), source: 'x' }],
      })
      const session = await imapMailbox(here, inTheClear)(connection)

      expect(await session.source(11)).toBeNull()
      // Host and port are right, and the sentence does not ask about them.
      await expect(session.source(12)).rejects.toThrow('unvollständig geantwortet')
      await session.close()
    },
  )

  it('refuses a folder whose mails have no numbers to go on from', async () => {
    const connection = await listening({ numbersNone: true })

    await expect(imapMailbox(here, inTheClear)(connection)).rejects.toThrow(
      /nummeriert die E-Mails nicht/,
    )
  })

  it('keeps a line that is quiet for longer than a server may be', async () => {
    const connection = await listening({
      mails: [{ uid: 12, arrivedAt: new Date('2026-12-19T06:00:00Z'), source: 'x\r\n' }],
    })
    const session = await imapMailbox(here, inTheClear, {
      openingMs: 5_000,
      wholeMs: 400,
      quietMs: 100,
    })(connection)

    expect(await session.source(12)).not.toBeNull()
    // As long as the files of a mail are scanned and read.
    await new Promise((resolve) => setTimeout(resolve, 600))
    await session.markRead(12)
    expect([...(server?.read ?? [])]).toEqual([12])
    expect(await session.source(12)).not.toBeNull()
    await session.close()
  })

  it('is ended in the middle of an answer that does not come', async () => {
    const connection = await listening({ drips: true })
    const session = await imapMailbox(here, inTheClear)(connection)
    const asked = session.source(12)

    await vi.waitFor(() => {
      expect(server?.commands.join('\n')).toContain('UID FETCH')
    })
    session.end()
    await expect(asked).rejects.toBeInstanceOf(MailboxUnreachable)
  })

  it('comes again for a name that does not resolve: the resolver may be away', async () => {
    const connection = await listening()
    const error = await refusal(
      imapMailbox(here, inTheClear)({ ...connection, host: 'imap.invalid' }),
    )

    expect(error).toBeInstanceOf(MailboxUnreachable)
  })
})
