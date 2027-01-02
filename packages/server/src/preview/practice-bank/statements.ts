import { createHash, randomInt } from 'node:crypto'

import { type CamtEntry, camtStatement } from '../../bank/test-camt.js'

/**
 * The made up transactions of the practice bank, as a bank writes them:
 * CAMT.052 in version 8, one report, each transaction with a number of the
 * bank of 19 digits at the entry and in its details, and the balance before
 * and after. Each time it is asked the document is another file, with a number
 * and a moment of its own.
 */

export interface Writing {
  readonly iban: string
  /** From this day on, or every transaction there is. */
  readonly from: string | null
  /** The numbers of the bank: the same with every fetch, others each time, or only those an entry names. */
  readonly references: 'same' | 'new' | 'own'
  readonly balances: 'right' | 'wrong' | 'none'
  readonly quote: '"' | "'"
}

/** Before the first transaction there is. */
const beginning = 1_250_000

/** 19 digits, which do not begin with a zero. */
function numberOf(entry: CamtEntry, place: string, references: 'same' | 'new'): string {
  const from =
    references === 'new'
      ? String(randomInt(2 ** 47))
      : JSON.stringify([place, entry.on, entry.cents, entry.name, entry.purpose])
  const digits = BigInt(`0x${createHash('sha256').update(from).digest('hex').slice(0, 24)}`)

  return `2${String(digits).padStart(18, '0').slice(-18)}`
}

const booked = (entry: CamtEntry): boolean => (entry.status ?? 'BOOK') === 'BOOK'

const sumOf = (entries: readonly CamtEntry[]): number =>
  entries.filter(booked).reduce((sum, entry) => sum + entry.cents, 0)

/** One document with what of its transactions was asked for, or null where that is none. */
export function statementOf(
  entries: readonly CamtEntry[],
  place: string,
  { iban, from, references, balances, quote }: Writing,
): Uint8Array | null {
  const asked = entries.filter((entry) => from === null || entry.on >= from)

  if (asked.length === 0) {
    return null
  }

  const numbered = entries.map((entry, index) => {
    const reference =
      references === 'own' || (references === 'same' && entry.reference !== undefined)
        ? entry.reference
        : numberOf(entry, `${place}/${String(index)}`, references)

    return reference === undefined ? entry : { ...entry, reference, ownReference: reference }
  })
  const openingCents =
    beginning + sumOf(entries.filter((entry) => from !== null && entry.on < from))

  return Buffer.from(
    camtStatement(
      iban,
      numbered.filter((entry) => from === null || entry.on >= from),
      {
        report: true,
        bank: 'Übungsbank',
        messageId: `UEBUNG-${String(randomInt(2 ** 47))}`,
        madeAt: new Date().toISOString(),
        quote,
        ...(balances === 'none'
          ? {}
          : {
              balances: {
                openingCents,
                closingCents: openingCents + sumOf(asked) + (balances === 'wrong' ? 100 : 0),
              },
            }),
      },
    ),
    'utf8',
  )
}
