import PostalMime from 'postal-mime'

import { answering } from '../apart-child.js'
import { isPdf } from '../purchase/is-pdf.js'
import type { ParsedMail } from './read-mail.js'

/**
 * Takes a mail apart, in a process of its own: anybody can send one that
 * takes the parser seconds or gigabytes, and nobody else is to wait for it.
 *
 * A forwarded mail is looked into, and one inside that, whether it stands in
 * the mail or hangs on it as a file; deeper ones would be read once more with
 * every level. The parser hands each of them over closed, so that they are
 * counted in one place. Not the mail a bounce gives back: it is one of the
 * business itself, with the invoice it sent to somebody.
 */
const deepest = 2

/**
 * More than anybody attaches. The parser counts anew in each mail inside
 * another, and all of them together would be handed over to the server at once.
 */
const mostParts = 1_000

let parts = 0

/** Encrypted or signed as a whole, and the one Outlook packs its files into. */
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

/** The first line of a mail, as of any header. */
const header = /^[!-9;-~]+:/

/** Whether a file is a mail; by its name alone, as some programs attach one, a PDF may be called so as well. */
const isMail = (filename: string | null, mimeType: string, content: Uint8Array) =>
  mimeType === 'message/rfc822' ||
  (/\.eml$/i.test(filename ?? '') &&
    // A mail may write of a PDF at its beginning and is none.
    (!isPdf(content) || header.test(new TextDecoder('latin1').decode(content.subarray(0, 100)))))

async function read(source: Uint8Array, depth: number): Promise<Omit<ParsedMail, 'tooMany'>> {
  const mail = await PostalMime.parse(source, {
    attachmentEncoding: 'arraybuffer',
    maxRfc822NestingDepth: 0,
  })
  const bounced =
    mail.headers.some(
      ({ key, value }) => key === 'content-type' && /^\s*multipart\/report\b/i.test(value),
    ) || mail.attachments.some(({ mimeType }) => reports.has(mimeType))
  const attachments: ParsedMail['attachments'][number][] = []
  let leftOut = false
  let sealed = mail.attachments.some(({ mimeType }) => envelopes.has(mimeType))

  for (const { filename, mimeType, content } of mail.attachments) {
    parts += 1

    if (parts > mostParts) {
      break
    }

    const bytes = new Uint8Array(content as ArrayBuffer)

    if (!isMail(filename, mimeType, bytes)) {
      attachments.push({ filename, mimeType, content: bytes })
    } else if (!bounced) {
      const inside = depth < deepest ? await read(bytes, depth + 1).catch(() => null) : null

      attachments.push(...(inside?.attachments ?? []))
      leftOut ||= inside === null || inside.leftOut
      sealed ||= inside?.sealed === true
    }
  }

  return { from: mail.from, subject: mail.subject, attachments, leftOut, sealed }
}

answering(async ({ source }: { readonly source: Uint8Array }): Promise<ParsedMail> => {
  const mail = await read(source, 0)

  return { ...mail, tooMany: parts > mostParts }
})
