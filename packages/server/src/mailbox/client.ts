import {
  destinationOf,
  MailDeliveryError,
  type MailReach,
  type PortRule,
} from '@opengewerk/platform-server'
import { ImapFlow, type ImapFlowOptions } from 'imapflow'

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
  /** The mails after a number, the oldest first. */
  after(uid: number): Promise<readonly FoundMail[]>
  /** The mails since a day, the oldest first. */
  since(day: Date): Promise<readonly FoundMail[]>
  /** A mail as it came, or null where it is gone meanwhile. Leaves it unread. */
  source(uid: number): Promise<Uint8Array | null>
  markRead(uid: number): Promise<void>
  close(): Promise<void>
}

export type OpenMailbox = (connection: MailboxConnection) => Promise<MailboxSession>

/** A setting that is wrong: trying again later does not make it right. */
export class MailboxRefused extends Error {}

/** Nobody answered, or not in time. The next pass tries again. */
export class MailboxUnreachable extends Error {}

/** IMAP with TLS from the first byte, and with STARTTLS. */
const readingPorts: PortRule = {
  allowed: [993, 143],
  refused: 'Ein Postfach wird auf 993 mit TLS oder auf 143 mit STARTTLS gelesen.',
}

/**
 * What went wrong, in a sentence of ours. What the other side said is never
 * repeated: a service that is no mail server answers with its own greeting
 * (GHSA-5664-h6fc-v729).
 */
function problemOf(error: unknown, connection: MailboxConnection): Error {
  const server = `${connection.host}:${String(connection.port)}`

  if (error instanceof MailDeliveryError) {
    // Written by the check of the destination: an address inside or a port that
    // is none of IMAP. A name that does not resolve may be there again in a
    // minute, the resolver of the instance was away.
    return error.code === 'EDNS'
      ? new MailboxUnreachable(error.message)
      : new MailboxRefused(error.message)
  }

  const { authenticationFailed, mailboxMissing, code, message } = error as {
    readonly authenticationFailed?: boolean
    readonly mailboxMissing?: boolean
    readonly code?: string
    readonly message?: string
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

  if (/STARTTLS|SSL|TLS|EPROTO/i.test(`${code ?? ''} ${message ?? ''}`)) {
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
 * business waits behind it. `over` is for a test against a server without a
 * certificate.
 */
export function imapMailbox(
  reach: MailReach,
  over: Pick<ImapFlowOptions, 'secure' | 'doSTARTTLS'> = {},
  limits = { openingMs: 45_000, wholeMs: 300_000 },
): OpenMailbox {
  return async (connection) => {
    let client: ImapFlow | undefined
    let left: NodeJS.Timeout | undefined
    const leaveAfter = (ms: number) => {
      clearTimeout(left)
      left = setTimeout(() => client?.close(), ms)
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
        socketTimeout: 60_000,
        ...over,
      })
      // A line that breaks between two commands is told here and nowhere else;
      // without a listener it would end the process. The next command fails.
      client.on('error', () => undefined)
      leaveAfter(limits.openingMs)
      await client.connect()

      const folder = await client.mailboxOpen(connection.folder)

      leaveAfter(limits.wholeMs)

      return sessionOf(
        client,
        folder.uidValidity.toString(),
        folder.uidNext,
        (error) => problemOf(error, connection),
        () => {
          clearTimeout(left)
        },
      )
    } catch (error) {
      clearTimeout(left)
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
  ended: () => void,
): MailboxSession {
  const asked = async <Result>(work: () => Promise<Result>): Promise<Result> => {
    try {
      return await work()
    } catch (error) {
      throw told(error)
    }
  }
  const found = async (range: string): Promise<readonly FoundMail[]> =>
    (await client.fetchAll(range, { uid: true, size: true, internalDate: true }, { uid: true }))
      .map(({ uid, size, internalDate }) => ({
        uid,
        size: size ?? 0,
        arrivedAt: internalDate === undefined ? new Date() : new Date(internalDate),
      }))
      .sort((one, other) => one.uid - other.uid)

  return {
    uidValidity,
    uidNext,
    // A range up to `*` holds the newest mail also where its number is smaller.
    after: (uid) =>
      asked(async () => (await found(`${String(uid + 1)}:*`)).filter((mail) => mail.uid > uid)),
    since: (day) =>
      asked(async () => {
        const uids = await client.search({ since: day }, { uid: true })

        // No answer is not "none": taken for that, two weeks would be skipped.
        if (uids === undefined || uids === false) {
          throw new Error('The server refused the search')
        }

        return uids.length === 0 ? [] : found(uids.join(','))
      }),
    source: (uid) =>
      asked(async () => {
        const mail = await client.fetchOne(String(uid), { source: true }, { uid: true })

        return mail === false || mail.source === undefined ? null : new Uint8Array(mail.source)
      }),
    markRead: (uid) =>
      asked(async () => {
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
      }),
    async close() {
      await client.logout().catch(() => {
        client.close()
      })
      ended()
    },
  }
}
