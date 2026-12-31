import type { JournalLine } from './journal.js'

/** A part of a booking with one account on each side. */
export interface BookingPair {
  readonly debit: string
  readonly credit: string
  readonly amountCents: number
  readonly taxKey: string | null
}

/**
 * A booking as pairs of one account in debit and one in credit (#352), the
 * way DATEV and the contract with the hub of a tax firm write one. A booking
 * has as many pairs as its longer side has lines, or a few more where both
 * sides have several; together they move on each account what its lines do.
 */
export function bookingPairs(lines: readonly JournalLine[]): readonly BookingPair[] {
  const left = lines.map((line) => ({ ...line, left: line.amountCents }))
  const debits = left.filter((line) => line.side === 'debit')
  const credits = left.filter((line) => line.side === 'credit')
  const pairs: BookingPair[] = []

  for (const line of debits.length > credits.length ? debits : credits) {
    const others = line.side === 'debit' ? credits : debits

    for (const other of others) {
      const amountCents = Math.min(line.left, other.left)

      if (amountCents <= 0) {
        continue
      }

      const [debit, credit] = line.side === 'debit' ? [line, other] : [other, line]

      line.left -= amountCents
      other.left -= amountCents
      pairs.push({
        debit: debit.account,
        credit: credit.account,
        amountCents,
        taxKey: line.taxKey ?? other.taxKey,
      })
    }
  }

  return pairs
}
