import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { bookingPairs } from './booking-pairs.js'
import type { JournalLine } from './journal.js'

/** A booking as pairs (#352), for whoever reads one account on each side. */

const line = (
  account: string,
  side: JournalLine['side'],
  amountCents: number,
  taxKey: string | null = null,
): JournalLine => ({ account, side, amountCents, taxKey })

describe('a booking as pairs', () => {
  it('sets every line of the longer side against the one of the other', () => {
    expect(
      bookingPairs([
        line('1400', 'debit', 11_900),
        line('8400', 'credit', 10_000, '3'),
        line('1776', 'credit', 1_900),
      ]),
    ).toEqual([
      { debit: '1400', credit: '8400', amountCents: 10_000, taxKey: '3' },
      { debit: '1400', credit: '1776', amountCents: 1_900, taxKey: null },
    ])
  })

  it('has the tax key of whichever side names one', () => {
    expect(
      bookingPairs([
        line('1200', 'debit', 10_000),
        line('1000', 'debit', 1_900),
        line('8400', 'credit', 11_900, '3'),
      ]).map((pair) => pair.taxKey),
    ).toEqual(['3', '3'])
    // What is bought names it on the side of the debit.
    expect(
      bookingPairs([
        line('3400', 'debit', 10_000, '9'),
        line('1576', 'debit', 1_900),
        line('1600', 'credit', 11_900),
      ]).map((pair) => pair.taxKey),
    ).toEqual(['9', null])
  })

  it('moves on every account what the lines of the booking move', () => {
    const amounts = fc.array(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 1, maxLength: 5 })

    fc.assert(
      fc.property(amounts, amounts, (debits, credits) => {
        const missing =
          debits.reduce((sum, each) => sum + each, 0) - credits.reduce((sum, each) => sum + each, 0)
        const lines = [
          ...debits.map((cents, index) => line(`1${String(index)}`, 'debit', cents)),
          ...credits.map((cents, index) => line(`8${String(index)}`, 'credit', cents)),
          ...(missing === 0
            ? []
            : [line('9000', missing > 0 ? 'credit' : 'debit', Math.abs(missing))]),
        ]
        const pairs = bookingPairs(lines)
        const moved = (account: string) =>
          pairs.reduce(
            (sum, pair) =>
              sum +
              (pair.debit === account ? pair.amountCents : 0) -
              (pair.credit === account ? pair.amountCents : 0),
            0,
          )

        expect(pairs.every((pair) => pair.amountCents > 0)).toBe(true)

        for (const each of lines) {
          expect(moved(each.account)).toBe(
            each.side === 'debit' ? each.amountCents : -each.amountCents,
          )
        }
      }),
    )
  })
})
