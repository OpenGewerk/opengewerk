import { createServer, type Socket } from 'node:net'

/** A mail in the fake mailbox. */
export interface FakeMail {
  readonly uid: number
  readonly arrivedAt: Date
  readonly source: string
}

export interface FakeImapOptions {
  readonly password?: string
  readonly folder?: string
  readonly uidValidity?: number
  readonly mails?: readonly FakeMail[]
  /** Takes the connection and never says a word. */
  readonly silent?: boolean
  /** Answers a search with a refusal. */
  readonly refusesSearch?: boolean
  /** Never answers a fetch, and says something else every few milliseconds. */
  readonly drips?: boolean
}

export interface FakeImapServer {
  readonly port: number
  /** Every command as it came, without its tag; a login without its password. */
  readonly commands: string[]
  /** The mails marked as read. */
  readonly read: Set<number>
  close(): Promise<void>
}

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

/** "20-Dec-2026 05:00:00 +0000" */
const imapDate = (at: Date): string =>
  `${String(at.getUTCDate()).padStart(2, '0')}-${months[at.getUTCMonth()] ?? ''}-${String(at.getUTCFullYear())} ` +
  `${at.toISOString().slice(11, 19)} +0000`

/** The numbers of a set like "11:*" or "10,12" among those there are, as a server reads it. */
function inSet(set: string, uids: readonly number[]): number[] {
  const highest = Math.max(0, ...uids)
  const numberOf = (text: string) => (text === '*' ? highest : Number(text))

  return uids.filter((uid) =>
    set.split(',').some((part) => {
      const [from = '', until = from] = part.split(':')
      const [low, high] = [numberOf(from), numberOf(until)].sort((a, b) => a - b)

      // "12:*" holds the highest one also where it is smaller than 12 (RFC 9051, section 9).
      return uid >= (low ?? 0) && uid <= (high ?? 0)
    }),
  )
}

/**
 * Just enough of an IMAP server for the client, in the clear on a free port
 * of this machine: the greeting, a login, opening a folder, listing and
 * fetching mails, marking one and goodbye.
 */
export async function fakeImapServer(options: FakeImapOptions = {}): Promise<FakeImapServer> {
  const commands: string[] = []
  const read = new Set<number>()
  const sockets = new Set<Socket>()
  const mails = options.mails ?? []

  const answer = (socket: Socket, line: string): void => {
    const [, tag = '', command = ''] = /^(\S+) (.*)$/s.exec(line) ?? []
    const say = (text: string) => socket.write(`${text}\r\n`)
    const name = command.toUpperCase()

    commands.push(name.startsWith('LOGIN') ? 'LOGIN' : command)

    if (name.startsWith('LOGIN')) {
      say(
        command.includes(options.password ?? 'geheim')
          ? `${tag} OK in`
          : `${tag} NO [AUTHENTICATIONFAILED] secret words of the server`,
      )
    } else if (name.startsWith('CAPABILITY')) {
      say('* CAPABILITY IMAP4rev1')
      say(`${tag} OK done`)
    } else if (name.startsWith('LIST')) {
      if (command.includes(options.folder ?? 'INBOX')) {
        say(`* LIST (\\HasNoChildren) "/" ${options.folder ?? 'INBOX'}`)
      }

      say(`${tag} OK done`)
    } else if (/^(SELECT|EXAMINE) /.test(name)) {
      if (!command.includes(options.folder ?? 'INBOX')) {
        say(`${tag} NO [NONEXISTENT] no such folder`)
        return
      }

      say('* FLAGS (\\Seen)')
      say(`* ${String(mails.length)} EXISTS`)
      say(`* OK [UIDVALIDITY ${String(options.uidValidity ?? 7)}] valid`)
      say(`* OK [UIDNEXT ${String(Math.max(0, ...mails.map((mail) => mail.uid)) + 1)}] next`)
      say(`${tag} OK [READ-WRITE] open`)
    } else if (name.startsWith('UID SEARCH') && options.refusesSearch) {
      say(`${tag} NO [UNAVAILABLE] try later`)
    } else if (name.startsWith('UID FETCH') && options.drips) {
      const drip = setInterval(() => say('* OK still here'), 20)

      socket.on('close', () => {
        clearInterval(drip)
      })
    } else if (name.startsWith('UID SEARCH')) {
      const [, day = '1-Jan-1970'] = /SINCE "?([\w-]+)"?/i.exec(command) ?? []
      const since = new Date(`${day.replaceAll('-', ' ')} UTC`)

      say(
        `* SEARCH ${mails
          .filter((mail) => mail.arrivedAt >= since)
          .map((mail) => String(mail.uid))
          .join(' ')}`,
      )
      say(`${tag} OK done`)
    } else if (name.startsWith('UID FETCH')) {
      const wanted = inSet(
        command.split(' ')[2] ?? '',
        mails.map((mail) => mail.uid),
      )

      for (const [index, mail] of mails.entries()) {
        if (wanted.includes(mail.uid)) {
          const size = Buffer.byteLength(mail.source)

          socket.write(
            `* ${String(index + 1)} FETCH (UID ${String(mail.uid)} RFC822.SIZE ${String(size)} ` +
              `INTERNALDATE "${imapDate(mail.arrivedAt)}"` +
              (name.includes('BODY') ? ` BODY[] {${String(size)}}\r\n${mail.source}` : '') +
              ')\r\n',
          )
        }
      }

      say(`${tag} OK done`)
    } else if (name.startsWith('UID STORE')) {
      read.add(Number(command.split(' ')[2]))
      say(`${tag} OK done`)
    } else if (name.startsWith('LOGOUT')) {
      say('* BYE')
      say(`${tag} OK bye`)
      socket.end()
    } else {
      say(`${tag} OK done`)
    }
  }

  const server = createServer((socket) => {
    let waiting = ''

    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)

    if (options.silent) {
      return
    }

    socket.write('* OK [CAPABILITY IMAP4rev1] ready\r\n')
    socket.on('data', (piece) => {
      waiting += piece.toString('utf8')

      for (let end = waiting.indexOf('\r\n'); end >= 0; end = waiting.indexOf('\r\n')) {
        const line = waiting.slice(0, end)

        waiting = waiting.slice(end + 2)
        answer(socket, line)
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  const address = server.address()

  return {
    port: typeof address === 'object' && address !== null ? address.port : 0,
    commands,
    read,
    async close() {
      for (const socket of sockets) {
        socket.destroy()
      }

      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
    },
  }
}
