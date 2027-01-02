/**
 * The messages of FinTS 3.0 as the practice bank reads and writes them: only
 * what it takes to answer a client that signs in, asks for its account and its
 * transactions, and signs out.
 *
 * The parameters of the bank and the shape of its answers follow the
 * anonymized recordings of a bank at Atruvia in the tests of phpFinTS
 * (https://github.com/nemiah/phpFinTS, Tests/Unit/Integration/Atruvia, MIT
 * License, Copyright (c) 2016 Nemiah GmbH and contributors). Everything that
 * names somebody, an account or a transaction is made up.
 *
 * Text is held in Latin-1, one sign for each byte, so that a length is the
 * length of the text.
 */

export interface AskedSegment {
  readonly id: string
  readonly number: number
  /** What stands between the plus signs, as it came. */
  readonly elements: readonly string[]
}

/** Takes a text apart at a sign, but not at one that is escaped or inside of binary data. */
export function split(text: string, separator: string): string[] {
  const parts: string[] = []
  let start = 0

  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at]

    if (sign === '?') {
      at += 1
    } else if (sign === '@') {
      const length = /^@(\d+)@/.exec(text.slice(at, at + 14))

      if (length !== null) {
        at += length[0].length + Number(length[1]) - 1
      }
    } else if (sign === separator) {
      parts.push(text.slice(start, at))
      start = at + 1
    }
  }

  if (start < text.length) {
    parts.push(text.slice(start))
  }

  return parts
}

/** A text without the signs that keep its own signs apart from those of the format. */
export const plain = (text: string | undefined): string => (text ?? '').replaceAll(/\?(.)/gs, '$1')

/** A text as it stands in a message, in Latin-1. */
export const escaped = (text: string): string =>
  Buffer.from(text, 'latin1')
    .toString('latin1')
    .replaceAll(/[?+:'@]/g, '?$&')

/** Bytes as they stand in a message, behind their number. */
export function binary(bytes: Uint8Array | string): string {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('latin1')

  return `@${String(text.length)}@${text}`
}

function segmentsIn(text: string): AskedSegment[] {
  return split(text, "'").map((segment) => {
    const [head = '', ...elements] = split(segment, '+')
    const [id = '', number = '0'] = split(head, ':')

    return { id, number: Number(number), elements }
  })
}

export interface AskedMessage {
  /** The length the message says it has, and the one it has. */
  readonly saidLength: number
  readonly length: number
  readonly dialog: string
  readonly number: number
  /** The number its end repeats. */
  readonly endNumber: number
  readonly user: string
  readonly pin: string
  /** The segments between head and end, without those that sign and seal. */
  readonly orders: readonly AskedSegment[]
}

/** Reads a message, or null where it is none. */
export function readMessage(text: string): AskedMessage | null {
  const outer = segmentsIn(text)
  const head = outer[0]
  const end = outer.at(-1)

  if (head?.id !== 'HNHBK' || end?.id !== 'HNHBS') {
    return null
  }

  const sealed = outer.find((segment) => segment.id === 'HNVSD')?.elements[0]
  const inner = sealed === undefined ? outer.slice(1, -1) : segmentsIn(sealed.replace(/^@\d+@/, ''))
  const signature = inner.find((segment) => segment.id === 'HNSHK')
  const signed = inner.find((segment) => segment.id === 'HNSHA')

  return {
    saidLength: Number(head.elements[0]),
    length: text.length,
    dialog: plain(head.elements[2]),
    number: Number(head.elements[3]),
    endNumber: Number(end.elements[0]),
    user: plain(split(signature?.elements[10] ?? '', ':')[2]),
    pin: plain(split(signed?.elements[2] ?? '', ':')[0]),
    orders: inner.filter((segment) => !/^HN/.test(segment.id)),
  }
}

/** What a bank says about a message or an order: a code, a sentence and what goes with it. */
export interface Said {
  readonly code: number
  readonly text: string
  readonly with?: readonly string[]
}

const saying = ({ code, text, with: also = [] }: Said): string =>
  [String(code).padStart(4, '0'), '', escaped(text.slice(0, 80)), ...also.map(escaped)].join(':')

/** A segment of an answer: without its number, which it gets by its place. */
export interface AnswerSegment {
  readonly id: string
  readonly version: number
  /** The segment of the request it answers. */
  readonly to?: number
  readonly content: string
}

/** What the bank says about the whole message. */
export const aboutMessage = (...said: readonly Said[]): AnswerSegment => ({
  id: 'HIRMG',
  version: 2,
  content: said.map(saying).join('+'),
})

/** What it says about one order of it. */
export const aboutOrder = (to: number, ...said: readonly Said[]): AnswerSegment => ({
  id: 'HIRMS',
  version: 2,
  to,
  content: said.map(saying).join('+'),
})

const written = (segment: AnswerSegment, number: number): string =>
  `${segment.id}:${String(number)}:${String(segment.version)}` +
  `${segment.to === undefined ? '' : `:${String(segment.to)}`}+${segment.content}'`

/** Puts an answer into its envelope, sealed as banks do it, with the numbers of what it answers. */
export function writeMessage(
  answered: { readonly dialog: string; readonly number: number },
  segments: readonly AnswerSegment[],
): string {
  // The first two numbers are those of the head and of the signature.
  const body = segments.map((segment, index) => written(segment, index + 3)).join('')
  const number = String(answered.number)
  const sealed =
    "HNVSK:998:3+PIN:1+998+1+2::0+1+2:2:13:@8@00000000:5:1+280:12030000:bank:V:0:0+0'" +
    `HNVSD:999:1+${binary(body)}'`
  const end = `HNHBS:${String(segments.length + 3)}:1+${number}'`
  const head = (length: number) =>
    `HNHBK:1:3+${String(length).padStart(12, '0')}+300+${escaped(answered.dialog)}+${number}` +
    `+${escaped(answered.dialog)}:${number}'`

  return head(head(0).length + sealed.length + end.length) + sealed + end
}

/** The bank code of the practice bank, and the account of its one customer there. */
export const practiceBankCode = '12030000'

/** The version of its parameters, which a client that has them sends along. */
export const parametersVersion = 936

const camt = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001'

/** What the bank says of itself, its orders and the ways to approve them. */
export function bankParameters(
  to: number,
  maxDays: number,
  /** Whether it has transactions as CAMT for anybody. */
  knowsCamt: boolean,
): AnswerSegment[] {
  const of = (id: string, version: number, content: string): AnswerSegment => ({
    id,
    version,
    to,
    content,
  })

  return [
    of('HIBPA', 3, `${String(parametersVersion)}+280:${practiceBankCode}+Übungsbank+1+1+300+1000`),
    ...(knowsCamt
      ? [
          of(
            'HICAZS',
            1,
            `1+1+1+${String(maxDays)}:N:N:${escaped(`${camt}.02`)}:${escaped(`${camt}.08`)}`,
          ),
        ]
      : []),
    of('HIKAZS', 7, `1+1+1+${String(maxDays)}:J:N`),
    of('HISPAS', 1, '1+1+1+J:J:N:sepade?:xsd?:pain.001.001.09_GBIC_4.xsd'),
    of(
      'HITANS',
      7,
      '1+1+1+N:N:0:946:2:DECOUPLED:Decoupled::Freigabe per App:::TAN:2048:J:1:N:0:2:N:J:00:0:N:1:150:2:2:J:J',
    ),
    of('HIPINS', 1, `1+1+0+5:20:6:Kennung::HKTAN:N:HKKAZ:J:HKSPA:N${knowsCamt ? ':HKCAZ:J' : ''}`),
  ]
}
