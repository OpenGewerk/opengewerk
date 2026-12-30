import { afterEach, describe, expect, it } from 'vitest'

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

  it('leaves a server that keeps talking and never answers', async () => {
    const connection = await listening({ drips: true })
    const session = await imapMailbox(here, inTheClear, { openingMs: 5_000, wholeMs: 200 })(
      connection,
    )

    await expect(session.after(9)).rejects.toBeInstanceOf(MailboxUnreachable)
    await session.close()
  })

  it('comes again for a name that does not resolve: the resolver may be away', async () => {
    const connection = await listening()
    const error = await refusal(
      imapMailbox(here, inTheClear)({ ...connection, host: 'imap.invalid' }),
    )

    expect(error).toBeInstanceOf(MailboxUnreachable)
  })
})
