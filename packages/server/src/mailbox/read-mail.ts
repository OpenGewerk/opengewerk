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
}

/** How long a mail is read, and with how much room; one of the largest size takes well under a second. */
const limits = { ms: 20_000, heapMb: 1_024 }

/**
 * Runs beside the server, in a thread of its own: anybody can send a mail that
 * takes the parser seconds or gigabytes, and nobody else is to wait for it.
 * A mail forwarded as a file is looked into, and one inside that; deeper ones
 * would be read once more with every level.
 */
const parser = `
const { parentPort, workerData } = require('node:worker_threads')

void import(workerData.parser).then(async ({ default: PostalMime }) => {
  const { from, subject, attachments } = await PostalMime.parse(workerData.source, {
    attachmentEncoding: 'arraybuffer',
    maxRfc822NestingDepth: 2,
  })

  parentPort.postMessage({
    from,
    subject,
    attachments: attachments.map(({ filename, mimeType, content }) => ({ filename, mimeType, content })),
  })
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
    files: mail.attachments.flatMap(({ filename, mimeType, content }) => {
      const bytes = new Uint8Array(content)
      const kind = kindOf(filename ?? '', mimeType, bytes)

      return kind === null || bytes.byteLength === 0
        ? []
        : [{ name: plainFileName(filename ?? `Anhang.${kind}`), bytes, kind }]
    }),
  }
}
