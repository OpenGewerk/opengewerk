import { Worker } from 'node:worker_threads'

import { plainFileName } from '../api/incoming-file.js'
import { isPdf } from '../purchase/receive-invoice.js'

/** A file a mail brought along. */
export interface MailFile {
  readonly name: string
  readonly bytes: Uint8Array
  readonly kind: 'pdf' | 'xml'
}

export interface ReadMail {
  /** "Elektro-Großhandel <rechnung@gh.example>", as the mail says it: anybody can write anything there. */
  readonly sender: string | null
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

/** The mail as the parser hands it over, with what is read of it. */
interface ParsedMail {
  readonly from?: { readonly address?: string; readonly name?: string }
  readonly subject?: string
  readonly attachments: readonly {
    readonly filename: string | null
    readonly mimeType: string
    readonly content: ArrayBuffer
  }[]
  readonly leftOut: boolean
  readonly tooMany: boolean
  readonly sealed: boolean
}

/** How long a mail is read, and with how much room; one of the largest size takes well under a second. */
const limits = { ms: 20_000, heapMb: 1_024 }

/**
 * Runs beside the server, in a thread of its own: anybody can send a mail that
 * takes the parser seconds or gigabytes, and nobody else is to wait for it.
 *
 * A forwarded mail is looked into, and one inside that, whether it stands in
 * the mail or hangs on it as a file; deeper ones would be read once more with
 * every level. The parser hands each of them over closed, so that they are
 * counted in one place. Not the mail a bounce gives back: it is one of the
 * business itself, with the invoice it sent to somebody.
 */
const parser = `
const { parentPort, workerData } = require('node:worker_threads')

const deepest = 2
// More than anybody attaches. The parser counts anew in each mail inside another,
// and all of them together would be handed over to the server at once.
const mostParts = 1_000
let parts = 0
// Encrypted or signed as a whole, and the one Outlook packs its files into.
const envelopes = new Set([
  'application/pkcs7-mime',
  'application/x-pkcs7-mime',
  'application/pgp-encrypted',
  'application/ms-tnef',
  'application/vnd.ms-tnef',
])
const reports = new Set([
  'message/delivery-status',
  'message/disposition-notification',
  'message/feedback-report',
])

void import(workerData.parser).then(async ({ default: PostalMime }) => {
  const read = async (source, depth) => {
    const mail = await PostalMime.parse(source, {
      attachmentEncoding: 'arraybuffer',
      maxRfc822NestingDepth: 0,
    })
    const bounced =
      mail.headers.some(
        ({ key, value }) => key === 'content-type' && /^\\s*multipart\\/report\\b/i.test(value),
      ) || mail.attachments.some(({ mimeType }) => reports.has(mimeType))
    const attachments = []
    let leftOut = false
    let sealed = mail.attachments.some(({ mimeType }) => envelopes.has(mimeType))

    for (const { filename, mimeType, content } of mail.attachments) {
      parts += 1

      if (parts > mostParts) {
        break
      }

      if (mimeType !== 'message/rfc822' && !/\\.eml$/i.test(filename ?? '')) {
        attachments.push({ filename, mimeType, content })
      } else if (!bounced) {
        const inside =
          depth < deepest
            ? await read(new Uint8Array(content), depth + 1).catch(() => null)
            : null

        attachments.push(...(inside?.attachments ?? []))
        leftOut ||= inside === null || inside.leftOut
        sealed ||= inside?.sealed === true
      }
    }

    return { from: mail.from, subject: mail.subject, attachments, leftOut, sealed }
  }

  const mail = await read(workerData.source, 0)

  parentPort.postMessage({ ...mail, tooMany: parts > mostParts })
})
`

function parsed(source: Uint8Array): Promise<ParsedMail> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(parser, {
      eval: true,
      execArgv: [],
      workerData: { source, parser: import.meta.resolve('postal-mime') },
      resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
    })
    const late = setTimeout(() => {
      reject(new UnreadableMail('Reading it took too long'))
      void worker.terminate()
    }, limits.ms)

    worker.once('message', (mail: ParsedMail) => {
      resolve(mail)
      void worker.terminate()
    })
    worker.once('error', (error) => {
      reject(new UnreadableMail('The parser gave up', { cause: error }))
    })
    worker.once('exit', () => {
      clearTimeout(late)
      // Without an answer before it: whoever waits is told, and not left waiting.
      reject(new UnreadableMail('The parser ended without an answer'))
    })
  })
}

const xmlTypes = new Set(['application/xml', 'text/xml', 'application/xhtml+xml'])

/** A text of a mail as it is kept: one line, without control characters, and not endless. */
const plain = (text: string | null | undefined): string | null => {
  const line = [...(text ?? '').replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, 200)
    .join('')

  return line === '' ? null : line
}

/** The kind of a file an invoice can be, from its bytes first; null for a picture, a signature and the rest. */
function kindOf(name: string, mimeType: string, bytes: Uint8Array): MailFile['kind'] | null {
  if (isPdf(bytes)) {
    return 'pdf'
  }

  return (xmlTypes.has(mimeType) && mimeType !== 'application/xhtml+xml') || /\.xml$/i.test(name)
    ? 'xml'
    : null
}

/** The sender, the subject and the files of a mail an invoice can be, also of one forwarded as a whole. */
export async function readMail(source: Uint8Array): Promise<ReadMail> {
  const mail = await parsed(source)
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
    subject: plain(mail.subject),
    leftOut: mail.leftOut,
    tooMany: mail.tooMany,
    sealed: mail.sealed,
    files: mail.attachments.flatMap(({ filename, mimeType, content }) => {
      const bytes = new Uint8Array(content)
      const kind = kindOf(filename ?? '', mimeType, bytes)

      return kind === null || bytes.byteLength === 0
        ? []
        : [{ name: plainFileName(filename ?? `Anhang.${kind}`), bytes, kind }]
    }),
  }
}
