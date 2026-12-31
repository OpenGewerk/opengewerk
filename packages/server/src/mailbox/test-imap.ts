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
  /** How a login is answered instead of taken. */
  readonly refusesLogin?: string
  /** Sends a mail without end, whatever size it names, or goes on listing or counting mails. */
  readonly floods?: 'mail' | 'list' | 'search'
  /** How many mails it says the folder has, when it is opened and once more before a search. */
  readonly claims?: { readonly opened?: number; readonly searched?: number }
  /** Looks at so many of the newest mails only, and says so (RFC 9738). */
  readonly looksAt?: number
  /** Answers a search without the line that lists. */
  readonly listsNone?: boolean
  /** Names each mail a second time, as where somebody marks it meanwhile. */
  readonly namesAgain?: boolean
  /** Names a mail that is asked for and leaves its text out, or says that there is none. */
  readonly keepsText?: 'left out' | 'NIL' | 'empty'
  /** Names a part as long as the folder to every search, for so many of them. */
  readonly parts?: number
  /** Does not say which number the next mail gets. */
  readonly numbersNone?: boolean
  /** Names mails in a search that are gone when they are asked for. */
  readonly forgets?: boolean
  /** The day every mail came, as written, instead of its own. */
  readonly internalDate?: string
  /** Hangs up as soon as anything is said to it, as in the middle of a handshake. */
  readonly hangsUp?: boolean
  /** Never answers a search or a fetch, and says something else every few milliseconds. */
  readonly drips?: boolean
}

export interface FakeImapServer {
  readonly port: number
  /** Every command as it came, without its tag; a login without its password. */
  readonly commands: string[]
  /** How much a flood sent before the other side hung up. */
  readonly flooded: { readonly bytes: number }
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
  /** Writes on and on, as fast as the other side takes it, and counts what went out. */
  const flood = (socket: Socket, piece: (count: number) => string): void => {
    let count = 0
    const more = (): void => {
      while (!socket.destroyed) {
        const text = piece(count)

        count += 1
        flooded.bytes += text.length

        if (!socket.write(text)) {
          socket.once('drain', more)
          return
        }
      }
    }

    more()
  }
  const flooded = { bytes: 0 }
  const sockets = new Set<Socket>()
  const mails = options.mails ?? []
  let parts = 0
  const capability =
    'CAPABILITY IMAP4rev1' +
    (options.looksAt === undefined ? '' : ` MESSAGELIMIT=${String(options.looksAt)}`)

  /** The mails of a search that names a day, or all of them. */
  const cameSince = (command: string) => {
    const [, day = '1-Jan-1970'] = /SINCE "?([\w-]+)"?/i.exec(command) ?? []
    const since = new Date(`${day.replaceAll('-', ' ')} UTC`)

    return mails.filter((mail) => mail.arrivedAt >= since)
  }

  const body = (source: string): string =>
    options.keepsText === 'left out'
      ? ''
      : options.keepsText === 'NIL'
        ? ' BODY[] NIL'
        : options.keepsText === 'empty'
          ? ' BODY[] ""'
          : ` BODY[] {${String(Buffer.byteLength(source))}}\r\n${source}`

  const answer = (socket: Socket, line: string): void => {
    const [, tag = '', command = ''] = /^(\S+) (.*)$/s.exec(line) ?? []
    const say = (text: string) => socket.write(`${text}\r\n`)
    const name = command.toUpperCase()

    commands.push(name.startsWith('LOGIN') ? 'LOGIN' : command)

    if (name.startsWith('LOGIN') && options.refusesLogin !== undefined) {
      say(`${tag} NO ${options.refusesLogin}`)
    } else if (name.startsWith('LOGIN')) {
      // Both of them whole, in quotes or without: a part of one is another login.
      const said = [...command.slice('LOGIN '.length).matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(
        ([, quoted, bare]) => quoted?.replace(/\\(.)/g, '$1') ?? bare,
      )

      say(
        said.length === 2 &&
          said[0] === 'rechnung@nord.example.de' &&
          said[1] === (options.password ?? 'geheim')
          ? `${tag} OK in`
          : `${tag} NO [AUTHENTICATIONFAILED] secret words of the server`,
      )
    } else if (name.startsWith('CAPABILITY')) {
      say(`* ${capability}`)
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
      say(`* ${String(options.claims?.opened ?? mails.length)} EXISTS`)
      say(`* OK [UIDVALIDITY ${String(options.uidValidity ?? 7)}] valid`)

      if (options.numbersNone !== true) {
        say(`* OK [UIDNEXT ${String(Math.max(0, ...mails.map((mail) => mail.uid)) + 1)}] next`)
      }

      say(`${tag} OK [READ-WRITE] open`)
    } else if (name.startsWith('UID SEARCH') && options.refusesSearch) {
      say(`${tag} NO [UNAVAILABLE] try later`)
    } else if (/^UID (?:FETCH|SEARCH) /.test(name) && options.drips) {
      const drip = setInterval(() => say('* OK still here'), 20)

      socket.on('close', () => {
        clearInterval(drip)
      })
    } else if (options.claims?.searched !== undefined && name.startsWith('UID SEARCH')) {
      say(`* ${String(options.claims.searched)} EXISTS`)
      say(`* ESEARCH (TAG "${tag}") UID ALL 10:4294967295`)
      say(`${tag} OK done`)
    } else if (options.floods === 'search' && name.startsWith('UID SEARCH')) {
      flood(socket, () => `* SEARCH ${'123456789 '.repeat(6_000)}\r\n`)
    } else if (options.floods === 'list' && name.startsWith('UID FETCH')) {
      flood(socket, (piece) =>
        `* ${String(piece + 1)} FETCH (UID ${String(piece + 1)} RFC822.SIZE 10)\r\n`.repeat(1_000),
      )
    } else if (options.floods === 'mail' && name.includes('BODY')) {
      socket.write('* 1 FETCH (UID 12 RFC822.SIZE 10 BODY[] {943718400}\r\n')
      flood(socket, () => 'x'.repeat(60_000))
    } else if (name.startsWith('UID SEARCH') && parts < (options.parts ?? 0)) {
      parts += 1
      say(`* ESEARCH (TAG "${tag}") UID ALL 3000000000:4294967294`)
      say(`${tag} OK [MESSAGELIMIT 1000 ${String(2_000_000_000 - parts)}] a part`)
    } else if (name.startsWith('UID SEARCH') && options.listsNone) {
      say(`${tag} OK done`)
    } else if (name.startsWith('UID SEARCH') && options.looksAt !== undefined) {
      const set = /\bUID ([\d:*,]+)/.exec(command.slice('UID SEARCH'.length))?.[1] ?? '1:*'
      const asked = inSet(
        set,
        cameSince(command).map((mail) => mail.uid),
      ).sort((one, other) => one - other)
      const seen = asked.slice(-options.looksAt)

      say(`* SEARCH ${seen.join(' ')}`.trimEnd())
      say(
        seen.length < asked.length
          ? `${tag} OK [MESSAGELIMIT ${String(options.looksAt)} ${String(seen[0])}] a part`
          : `${tag} OK done`,
      )
    } else if (/^UID SEARCH .*\bUID /.test(name)) {
      const set = /\bUID ([\d:*,]+)/.exec(command.slice('UID SEARCH'.length))?.[1] ?? ''

      say(
        `* SEARCH ${inSet(
          set,
          mails.map((mail) => mail.uid),
        ).join(' ')}`.trimEnd(),
      )
      say(`${tag} OK done`)
    } else if (name.startsWith('UID SEARCH')) {
      say(
        `* SEARCH ${cameSince(command)
          .map((mail) => String(mail.uid))
          .join(' ')}`,
      )
      say(`${tag} OK done`)
    } else if (name.startsWith('UID FETCH')) {
      // The newest of those asked for, as with a search.
      const wanted = inSet(
        command.split(' ')[2] ?? '',
        mails.map((mail) => mail.uid),
      )
        .sort((one, other) => one - other)
        .slice(-(options.looksAt ?? mails.length))

      for (const [index, mail] of mails.entries()) {
        if (wanted.includes(mail.uid) && options.forgets !== true) {
          const size = Buffer.byteLength(mail.source)

          socket.write(
            `* ${String(index + 1)} FETCH (UID ${String(mail.uid)} RFC822.SIZE ${String(size)} ` +
              `INTERNALDATE "${options.internalDate ?? imapDate(mail.arrivedAt)}"` +
              (name.includes('BODY') ? body(mail.source) : '') +
              ')\r\n',
          )

          if (options.namesAgain === true) {
            say(`* ${String(index + 1)} FETCH (UID ${String(mail.uid)} FLAGS (\\Seen))`)
          }
        }
      }

      say(`${tag} OK done`)
    } else if (name.startsWith('UID STORE')) {
      if (/ \+FLAGS\S* \(\\Seen\)/i.test(command)) {
        read.add(Number(command.split(' ')[2]))
      }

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

    if (options.hangsUp) {
      socket.once('data', () => {
        commands.push('(first bytes of a handshake)')
        socket.end()
      })
      return
    }

    socket.write(`* OK [${capability}] ready\r\n`)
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
    flooded,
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
