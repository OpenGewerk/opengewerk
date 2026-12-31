import {
  destinationOf,
  MailDeliveryError,
  type MailReach,
  type PortRule,
} from '@opengewerk/platform-server'
import { largestFileBytes } from '@opengewerk/domain'
import { ImapFlow, type ImapFlowOptions, type FetchMessageObject } from 'imapflow'

import type { MailboxSecurity } from './settings.js'

/** How one business reaches its mailbox for invoices, with the password opened. */
export interface MailboxConnection {
  readonly host: string
  readonly port: number
  readonly security: MailboxSecurity
  readonly username: string
  readonly password: string
  readonly folder: string
}

/** A mail in the folder, before anything of it is fetched. */
export interface FoundMail {
  readonly uid: number
  readonly size: number
  /** When the mail server took it in, which no sender writes. */
  readonly arrivedAt: Date
}

/** An open folder of a mailbox. */
export interface MailboxSession {
  /** Changes when the server numbers the mails of the folder anew (RFC 9051, section 2.3.1.1). */
  readonly uidValidity: string
  /** The number the next mail will get. */
  readonly uidNext: number
  /** The mails after a number, the oldest first, and no more than a pass needs. */
  after(uid: number): Promise<readonly FoundMail[]>
  /** The mails since a day, the oldest first, and no more than a pass needs. */
  since(day: Date): Promise<readonly FoundMail[]>
  /** A mail as it came, or null where it is gone meanwhile. Leaves it unread. */
  source(uid: number): Promise<Uint8Array | null>
  markRead(uid: number): Promise<void>
  close(): Promise<void>
  /** Ends the line at once, also in the middle of an answer that does not come. */
  end(): void
}

export type OpenMailbox = (connection: MailboxConnection) => Promise<MailboxSession>

/** A setting that is wrong: trying again later does not make it right. */
export class MailboxRefused extends Error {}

/** Nobody answered, or not in time. The next pass tries again. */
export class MailboxUnreachable extends Error {}

/** The server answered, and left out what was asked for. */
class HalfAnAnswer extends Error {}

/** The largest mail that is fetched: a file of the largest size, as a mail writes it, and its text. */
export const largestMailBytes = Math.ceil(largestFileBytes * 1.4) + 1_000_000

/**
 * The most mails a folder may say it has. The library writes the numbers a
 * search finds into a list, as many as the folder has: a range over all of
 * them is forty bytes on the line and would be hundreds of megabytes here.
 */
const mostInFolder = 500_000

/**
 * The most a server may send in answer to one command. Whose mailbox it is
 * chooses the server, and what it sends stands in the memory of every
 * business: the size it names of a mail is only what it says.
 */
const mostBytes = { list: 4_000_000, mail: largestMailBytes + 1_000_000 }

/** How many mails are listed at once; a pass reads fewer, and the next one goes on. */
const mostListed = 100

/** IMAP with TLS from the first byte, and with STARTTLS. */
const readingPorts: PortRule = {
  allowed: [993, 143],
  refused: 'Ein Postfach wird auf 993 mit TLS oder auf 143 mit STARTTLS gelesen.',
}

/** The answers to a login that say nothing about it, but that the server cannot right now (RFC 5530). */
const temporary = new Set(['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'])

/** The same in words, of servers that send no code for it, as Gmail does for its connections. */
const temporaryWords = /too many (?:\w+ )?connections|temporar/i

/** A line that broke, also in the middle of the handshake: Node names TLS in the sentence then. */
const brokenLine = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT'])

/**
 * What went wrong, in a sentence of ours. What the other side said is never
 * repeated: a service that is no mail server answers with its own greeting
 * (GHSA-5664-h6fc-v729).
 */
function problemOf(error: unknown, connection: MailboxConnection): Error {
  if (error instanceof MailboxRefused) {
    return error
  }

  const server = `${connection.host}:${String(connection.port)}`

  if (error instanceof MailDeliveryError) {
    // Written by the check of the destination: an address inside or a port that
    // is none of IMAP. A name that does not resolve may be there again in a
    // minute, the resolver of the instance was away.
    return error.code === 'EDNS'
      ? new MailboxUnreachable(error.message)
      : new MailboxRefused(error.message)
  }

  // Host and port are right where it answers at all: to ask about them would mislead.
  if (
    error instanceof HalfAnAnswer ||
    (error as { readonly code?: string }).code === 'InvalidSearchResponse'
  ) {
    return new MailboxUnreachable(
      `Der Mailserver ${server} hat unvollständig geantwortet. Bleibt es ` +
        'dabei, hilft der Anbieter des Postfachs weiter.',
    )
  }

  const { authenticationFailed, serverResponseCode, response, mailboxMissing, code, message } =
    error as {
      readonly authenticationFailed?: boolean
      readonly serverResponseCode?: string
      readonly response?: unknown
      readonly mailboxMissing?: boolean
      readonly code?: string
      readonly message?: string
    }

  if (
    authenticationFailed === true &&
    (temporary.has(serverResponseCode ?? '') ||
      (serverResponseCode !== 'AUTHENTICATIONFAILED' &&
        typeof response === 'string' &&
        temporaryWords.test(response)))
  ) {
    return new MailboxUnreachable(
      `Der Mailserver ${server} nimmt gerade keine Anmeldung an. Das liegt an ihm und nicht am ` +
        'Passwort.',
    )
  }

  if (authenticationFailed === true) {
    return new MailboxRefused(
      `Der Mailserver ${server} lehnt die Anmeldung ab. Stimmen Benutzername und Passwort? ` +
        'Gmail, GMX und andere verlangen ein eigenes App-Passwort und dass IMAP eingeschaltet ' +
        'ist. Microsoft 365 nimmt keine Anmeldung mit Passwort mehr an; dort hilft eine ' +
        'Weiterleitung in ein anderes Postfach.',
    )
  }

  if (mailboxMissing === true) {
    return new MailboxRefused(`Den Ordner „${connection.folder}“ gibt es in diesem Postfach nicht.`)
  }

  if (/certificate|self[- ]signed|CERT_|altnames/i.test(`${code ?? ''} ${message ?? ''}`)) {
    return new MailboxRefused(
      `Das Zertifikat des Mailservers ${server} wird nicht anerkannt oder gilt für einen anderen Namen.`,
    )
  }

  if (
    !brokenLine.has(code ?? '') &&
    /STARTTLS|SSL|TLS|EPROTO/i.test(`${code ?? ''} ${message ?? ''}`)
  ) {
    return new MailboxRefused(
      `Mit dem Mailserver ${server} kommt keine verschlüsselte Verbindung zustande. Passt die ` +
        'Verschlüsselung zum Port, TLS für 993, STARTTLS für 143?',
    )
  }

  return new MailboxUnreachable(
    `Der Mailserver ${server} antwortet gerade nicht. Stimmen Server und Port, ist er ` +
      'vielleicht nur kurz nicht da.',
  )
}

/**
 * Opens the folder of a mailbox over IMAP, always encrypted: the login never
 * crosses the line in the clear. The name is resolved once and the connection
 * goes to the address that was checked (`destinationOf`). A server that keeps
 * saying something without ever answering is left after `limits`: the next
 * business waits behind it. Only the time counts in which it is asked: over the
 * files of a mail the line may be quiet for minutes, and is kept open
 * meanwhile. `over` is for a test against a server without a certificate.
 */
export function imapMailbox(
  reach: MailReach,
  over: Pick<ImapFlowOptions, 'secure' | 'doSTARTTLS'> = {},
  limits: { readonly openingMs: number; readonly wholeMs: number; readonly quietMs?: number } = {
    openingMs: 45_000,
    wholeMs: 300_000,
  },
): OpenMailbox {
  return async (connection) => {
    let client: ImapFlow | undefined
    let left: NodeJS.Timeout | undefined
    let watch: NodeJS.Timeout | undefined
    let allowed = mostBytes.list
    const leaveAfter = (ms: number) => {
      clearTimeout(left)
      left = setTimeout(() => client?.close(), ms)
    }
    const release = () => {
      clearTimeout(left)
      clearInterval(watch)
    }

    try {
      const { host, servername } = await destinationOf(connection, reach, undefined, readingPorts)

      client = new ImapFlow({
        host,
        port: connection.port,
        secure: connection.security === 'tls',
        ...(connection.security === 'starttls' ? { doSTARTTLS: true } : {}),
        ...(servername === undefined ? {} : { servername }),
        auth: { user: connection.username, pass: connection.password },
        tls: { minVersion: 'TLSv1.2' },
        logger: false,
        disableAutoIdle: true,
        disableCompression: true,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: limits.quietMs ?? 60_000,
        maxLineLength: mostBytes.list,
        maxLiteralSize: largestMailBytes,
        maxResponseSize: mostBytes.mail,
        ...over,
      })
      // A line that breaks between two commands is told here and nowhere else;
      // without a listener it would end the process. The next command fails.
      client.on('error', () => undefined)
      leaveAfter(limits.openingMs)
      // Each answer has its limit in the library, and their number has none.
      watch = setInterval(() => {
        if ((client?.stats().received ?? 0) > allowed) {
          client?.close()
        }
      }, 50)
      await client.connect()

      const folder = await client.mailboxOpen(connection.folder)

      if (folder.exists > mostInFolder) {
        throw new MailboxRefused(
          `Der Ordner „${connection.folder}“ hat zu viele E-Mails. Bitte einen eigenen Ordner für Rechnungen nehmen.`,
        )
      }

      // The library passes on what the server leaves out, whatever its types say.
      const { uidNext, uidValidity } = folder as Partial<typeof folder>

      if (uidNext === undefined || uidValidity === undefined) {
        throw new MailboxRefused(
          'Der Mailserver nummeriert die E-Mails nicht so, wie OpenGewerk es zum Abrufen braucht. Bitte ein Postfach bei einem anderen Anbieter nehmen.',
        )
      }

      // Told anew at any time, also in the middle of an answer.
      client.on('exists', ({ count }: { count: number }) => {
        if (count > mostInFolder) {
          client?.close()
        }
      })

      // Held, the library keeps a quiet line open and takes it for no dead one.
      await client.getMailboxLock(connection.folder)
      clearTimeout(left)

      let mostWaiting = limits.wholeMs
      const waitedFor = async <Result>(work: () => Promise<Result>): Promise<Result> => {
        const begun = performance.now()

        leaveAfter(Math.max(0, mostWaiting))

        try {
          return await work()
        } finally {
          clearTimeout(left)
          mostWaiting -= performance.now() - begun
        }
      }

      return sessionOf(
        client,
        uidValidity.toString(),
        uidNext,
        (error) => problemOf(error, connection),
        (bytes) => {
          allowed = (client?.stats().received ?? 0) + bytes
        },
        release,
        waitedFor,
      )
    } catch (error) {
      release()
      client?.close()

      throw problemOf(error, connection)
    }
  }
}

function sessionOf(
  client: ImapFlow,
  uidValidity: string,
  uidNext: number,
  told: (error: unknown) => Error,
  allow: (bytes: number) => void,
  ended: () => void,
  waitedFor: <Result>(work: () => Promise<Result>) => Promise<Result>,
): MailboxSession {
  const asked = async <Result>(
    work: () => Promise<Result>,
    bytes = mostBytes.list,
  ): Promise<Result> => {
    allow(bytes)

    try {
      return await waitedFor(work)
    } catch (error) {
      throw told(error)
    }
  }
  /** When a mail came, or now where the server names no day there is. */
  const arrival = (said: Date | string | undefined): Date => {
    const at = new Date(said ?? Date.now())

    return Number.isNaN(at.getTime()) ? new Date() : at
  }
  /** The numbers a search names, also where the server looks at the newest mails only (RFC 9738). */
  const numbers = async (
    wanted: Exclude<Parameters<ImapFlow['search']>[0], string>,
    behind: number,
    strict: boolean,
  ): Promise<readonly number[]> => {
    let all: number[] = []
    let below: number | null = null

    for (;;) {
      const limited: { uid?: number | undefined }[] = []
      const note = (event: { uid?: number | undefined }) => limited.push(event)

      client.on('messageLimit', note)

      const uids = await client
        .search(
          below === null
            ? wanted
            : { ...wanted, uid: `${String(behind + 1)}:${String(below - 1)}` },
          { uid: true, strict },
        )
        .finally(() => client.off('messageLimit', note))

      // No answer is not "none": taken for that, two weeks would be skipped.
      if (uids === undefined || uids === false) {
        throw new HalfAnAnswer('The server refused the search')
      }

      all = all.concat(uids)

      // Each part is no longer than the folder, and there may be thousands of parts.
      if (all.length > mostInFolder) {
        throw new HalfAnAnswer('The server named more mails than a folder may have')
      }

      const [part] = limited

      if (part === undefined) {
        return all
      }

      // Those below are asked for as well: they came first, and are never named again once passed.
      if (part.uid === undefined || (below !== null && part.uid >= below)) {
        throw new HalfAnAnswer('The server looked at a part of the mails only')
      }

      below = part.uid

      if (below <= behind + 1) {
        return all
      }
    }
  }
  /** The first mails of those a search names: their numbers alone are a short line. */
  const found = async (
    wanted: Exclude<Parameters<ImapFlow['search']>[0], string>,
    behind = 0,
    strict = false,
  ): Promise<readonly FoundMail[]> => {
    const first = [...new Set(await numbers(wanted, behind, strict))]
      .filter((uid) => uid > behind)
      .sort((one, other) => one - other)
      .slice(0, mostListed)

    if (first.length === 0) {
      return []
    }

    // By its number: a mail that is named twice is one mail.
    const mails = new Map<number, FetchMessageObject>()
    // No more at a time than the server hands over, and still all of them: one
    // that is never handed over is passed only where another behind it is.
    const together = client.messageLimit || mostListed

    for (let from = 0; from < first.length; from += together) {
      const part = first.slice(from, from + together)
      const handed = await client.fetchAll(
        part.join(','),
        { uid: true, size: true, internalDate: true },
        { uid: true },
      )

      for (const mail of handed) {
        const { size, internalDate } = { ...mails.get(mail.uid), ...mail }

        if (part.includes(mail.uid)) {
          mails.set(mail.uid, { ...mail, size, internalDate })
        }
      }
    }

    // Gone between the two questions. There may be others behind them, and
    // "none" would pass over those.
    if (mails.size === 0) {
      throw new HalfAnAnswer('The mails found are not there any more')
    }

    return [...mails.values()]
      .map(({ uid, size, internalDate }) => ({
        uid,
        size: size ?? 0,
        arrivedAt: arrival(internalDate),
      }))
      .sort((one, other) => one.uid - other.uid)
  }

  return {
    uidValidity,
    uidNext,
    // A range up to `*` holds the newest mail also where its number is smaller.
    after: (uid) => asked(() => found({ uid: `${String(uid + 1)}:*` }, uid)),
    // An answer without a list is no empty one here. After a number it is let
    // through: some servers leave the list out where nothing came.
    since: (day) => asked(() => found({ since: day }, 0, true)),
    source: (uid) =>
      asked(async () => {
        const mail = await client.fetchOne(String(uid), { source: true }, { uid: true })

        if (mail === false) {
          return null
        }

        // There, and not handed over (left out, `NIL` or empty): not the same as gone.
        if (!mail.source || mail.source.length === 0) {
          throw new HalfAnAnswer('The server sent the mail without its text')
        }

        return new Uint8Array(mail.source)
      }, mostBytes.mail),
    markRead: (uid) =>
      asked(async () => {
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
      }),
    async close() {
      await waitedFor(() => client.logout()).catch(() => {
        client.close()
      })
      ended()
    },
    end() {
      client.close()
      ended()
    },
  }
}
