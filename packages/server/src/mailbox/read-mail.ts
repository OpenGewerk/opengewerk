import { isPdf } from '../purchase/is-pdf.js'
import { askApart, inTurn, ReaderFailed, ReaderFellOver, ReaderTooSlow } from '../apart.js'
import { endingIn } from '../files/file-name.js'

/** A file a mail brought along. */
export interface MailFile {
  readonly name: string
  readonly bytes: Uint8Array
  readonly kind: 'pdf' | 'xml'
}

export interface ReadMail {
  /** "Elektro-Großhandel <rechnung@gh.example>", as the mail says it: anybody can write anything there. */
  readonly sender: string | null
  /** The address alone, for a notice that goes out: the name beside it could be a sentence. */
  readonly address: string | null
  readonly subject: string | null
  readonly files: readonly MailFile[]
  /** Whether a mail attached to it was not read: damaged, or too deep inside others. */
  readonly leftOut: boolean
  /** Whether it has more parts than are looked at. */
  readonly tooMany: boolean
  /** Whether it, or one in it, is encrypted or packed as a whole. */
  readonly sealed: boolean
}

/** A mail that cannot be read: damaged, or built so that reading it takes the server with it. */
export class UnreadableMail extends Error {}

/** The mail as the reader hands it over (`read-mail-child.ts`), with what is read of it. */
export interface ParsedMail {
  readonly from?: { readonly address?: string; readonly name?: string }
  readonly subject?: string
  readonly attachments: readonly {
    readonly filename: string | null
    readonly mimeType: string
    readonly content: ArrayBuffer | Uint8Array
  }[]
  readonly leftOut: boolean
  readonly tooMany: boolean
  readonly sealed: boolean
}

/** How long a mail is read; one of the largest size takes well under a second. */
const mostMs = 20_000

async function parsed(source: Uint8Array, tenantId: string): Promise<ParsedMail> {
  try {
    return await inTurn(tenantId, () =>
      askApart<ParsedMail>('mailbox/read-mail-child.js', { source }, mostMs),
    )
  } catch (error) {
    // What the machine did to the reader is not the doing of the mail. Too slow
    // and too much are, at once and without another try: the largest honest mail
    // takes well under a second, and trying again holds up the mails behind it,
    // which a sender could then do for as long as they like. A notice names it.
    if (
      error instanceof ReaderTooSlow ||
      error instanceof ReaderFellOver ||
      error instanceof ReaderFailed
    ) {
      throw new UnreadableMail('The mail could not be read.', { cause: error })
    }

    throw error
  }
}

const xmlTypes = new Set(['application/xml', 'text/xml'])

/** A text of a mail as it is kept: one line, without control characters, and not endless. */
const plain = (text: string | null | undefined): string | null => {
  const line = [...(text ?? '').replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, 200)
    .join('')

  return line === '' ? null : line
}

/**
 * The kind of a file an invoice can be, from its bytes first; null for a
 * picture, a signature and the rest. One that only says it is a PDF, empty or
 * damaged, is told and not passed over: it may be the invoice.
 */
function kindOf(name: string, mimeType: string, bytes: Uint8Array): MailFile['kind'] | null {
  if (isPdf(bytes)) {
    return 'pdf'
  }

  // What a Mac keeps beside a file, sent along under the name of the file.
  if (mimeType === 'application/applefile') {
    return null
  }

  if (xmlTypes.has(mimeType) || /\.xml$/i.test(name)) {
    return 'xml'
  }

  return mimeType === 'application/pdf' || /\.pdf$/i.test(name) ? 'pdf' : null
}

/** The sender, the subject and the files of a mail an invoice can be, also of one forwarded as a whole. */
export async function readMail(source: Uint8Array, tenantId: string): Promise<ReadMail> {
  const mail = await parsed(source, tenantId)
  const from = mail.from
  const address = from?.address
  const name = from?.name ?? ''

  return {
    sender: plain(
      address === undefined || address === ''
        ? name
        : name === '' || name === address
          ? address
          : `${name} <${address}>`,
    ),
    // In quotes, the part before the @ may be a sentence as well, and so it may
    // with what only looks like a space.
    address: /^[!#-~]{1,254}$/.test(address ?? '') ? (address ?? null) : null,
    subject: plain(mail.subject),
    leftOut: mail.leftOut,
    tooMany: mail.tooMany,
    sealed: mail.sealed,
    files: mail.attachments.flatMap(({ filename, mimeType, content }) => {
      const bytes = new Uint8Array(content)
      const kind = kindOf(filename ?? '', mimeType, bytes)

      return kind === null ? [] : [{ name: endingIn(filename ?? 'Anhang', [kind]), bytes, kind }]
    }),
  }
}
