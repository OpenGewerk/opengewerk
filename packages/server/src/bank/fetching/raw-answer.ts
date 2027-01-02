/**
 * What can still be told of an answer of a bank that the library does not
 * read (#1461). It gives such an answer up as a whole, and with it the code
 * that says the PIN was refused. Only numbers leave here, never a text.
 */

/**
 * Takes a text apart at a sign, but not at one that is escaped or inside of
 * binary data. Where the answer broke off (`cutOff`), binary data that should
 * go on past its end is what is left of it, and not a wrong length.
 */
function split(text: string, separator: string, cutOff = false): string[] {
  const parts: string[] = []
  let start = 0

  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at]

    if (sign === '?') {
      at += 1
    } else if (sign === '@') {
      const length = /^@(\d{1,9})@/.exec(text.slice(at, at + 11))
      const end = length === null ? 0 : at + length[0].length + Number(length[1])

      // A length nothing ends at is a wrong one: what it hides may be the code.
      if (end > 0 && (end === text.length || "'+:".includes(text[end] ?? '?'))) {
        at = end - 1
      } else if (cutOff && end > text.length) {
        break
      }
    } else if (sign === separator) {
      parts.push(text.slice(start, at))
      start = at + 1
    }
  }

  return start < text.length ? [...parts, text.slice(start)] : parts
}

/** The segments, those in the envelope among them. */
const segmentsIn = (text: string, cutOff = false): string[] =>
  split(text, "'", cutOff).flatMap((segment) =>
    segment.startsWith('HNVSD:')
      ? split(segment.slice(segment.indexOf('+') + 1).replace(/^@\d+@/, ''), "'", cutOff)
      : [segment],
  )

/** What every message begins with. */
export const messageStart = 'HNHBK'

/** A body as the message it is, one sign for each byte. Some errors come as they are. */
export const textOf = (body: string): string =>
  body.startsWith(messageStart) ? body : Buffer.from(body, 'base64').toString('latin1')

/** Every code the bank says, about the message and about its orders, also where the answer broke off. */
export const codesIn = (text: string, cutOff = false): number[] =>
  segmentsIn(text, cutOff)
    .filter((segment) => /^HIRM[GS]:/.test(segment))
    .flatMap((segment) => split(segment, '+').slice(1))
    .flatMap((said) => /^(\d{4})(?::|$)/.exec(said)?.[1] ?? [])
    .map(Number)

/**
 * How many booked documents each segment with transactions has. Where a
 * version has them that nobody here knows cannot be told, so of such a one
 * everything counts that comes as binary data.
 */
export const documentsIn = (text: string): number[] =>
  segmentsIn(text)
    .filter((segment) => segment.startsWith('HICAZ:'))
    .map((segment) => {
      const [head = '', ...elements] = split(segment, '+')
      const known = head.split(':')[2] === '1'
      const parts = (known ? elements.slice(2, 3) : elements).flatMap((each) => split(each, ':'))

      return parts.filter((part) => (known ? part !== '' : part.startsWith('@'))).length
    })
