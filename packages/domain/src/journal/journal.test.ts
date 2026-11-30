import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  isBalanced,
  type JournalEntryDraft,
  journalEntryProblem,
  type JournalLine,
  largestJournalAmountCents,
  periodLabel,
  periodLockProblem,
  periodOf,
  reversalLines,
} from './journal.js'

const debit = (account: string, amountCents: number): JournalLine => ({
  account,
  side: 'debit',
  amountCents,
  taxKey: null,
})

const credit = (account: string, amountCents: number): JournalLine => ({
  account,
  side: 'credit',
  amountCents,
  taxKey: null,
})

/** The bank balance a business starts its books with in SKR03: bank against the carryforward. */
const opening: JournalEntryDraft = {
  kind: 'opening',
  bookedOn: '2026-01-01',
  documentDate: '2026-01-01',
  text: 'Saldovortrag Bank',
  lines: [debit('1200', 1_250_000), credit('9000', 1_250_000)],
}

const none = new Set<string>()

describe('a booking', () => {
  it('goes into the journal with debit and credit equal on accounts the business keeps', () => {
    expect(journalEntryProblem('skr03', opening, none)).toBeNull()
    // The same in SKR04, where the bank is 1800.
    expect(
      journalEntryProblem(
        'skr04',
        { ...opening, lines: [debit('1800', 1_250_000), credit('9000', 1_250_000)] },
        none,
      ),
    ).toBeNull()
  })

  it('is refused where debit and credit differ, by a single cent', () => {
    expect(
      journalEntryProblem(
        'skr03',
        { ...opening, lines: [debit('1200', 1_250_001), credit('9000', 1_250_000)] },
        none,
      ),
    ).toBe('Soll und Haben einer Buchung sind nicht gleich.')
  })

  it('has a line on each side, two at least', () => {
    expect(journalEntryProblem('skr03', { ...opening, lines: [debit('1200', 100)] }, none)).toMatch(
      /mindestens zwei Zeilen/,
    )
    expect(
      journalEntryProblem(
        'skr03',
        { ...opening, lines: [debit('1200', 100), debit('1000', 100)] },
        none,
      ),
    ).toBe('Eine Buchung hat Zeilen im Soll und im Haben.')
  })

  it('books whole cents above nothing, ten places before the decimal point at most', () => {
    for (const amount of [0, -100, 12.5, largestJournalAmountCents + 1]) {
      expect(
        journalEntryProblem(
          'skr03',
          { ...opening, lines: [debit('1200', amount), credit('9000', amount)] },
          none,
        ),
        String(amount),
      ).toMatch(/größer als null/)
    }

    expect(
      journalEntryProblem(
        'skr03',
        {
          ...opening,
          lines: [
            debit('1200', largestJournalAmountCents),
            credit('9000', largestJournalAmountCents),
          ],
        },
        none,
      ),
    ).toBeNull()
  })

  it('goes only on an account OpenGewerk ships on its day or one the business keeps itself', () => {
    // 1210 is a bank account of the chart that OpenGewerk does not ship.
    const second = { ...opening, lines: [debit('1210', 500), credit('9000', 500)] }

    expect(journalEntryProblem('skr03', second, none)).toBe(
      'Ein Konto 1210 führt der Betrieb im SKR03 nicht.',
    )
    expect(journalEntryProblem('skr03', second, new Set(['1210']))).toBeNull()
  })

  it('starts no earlier than the chart in OpenGewerk', () => {
    expect(journalEntryProblem('skr03', { ...opening, bookedOn: '2023-12-31' }, none)).toMatch(
      /beginnt am 2024-01-01/,
    )
  })

  it('needs days of the calendar and a text of its own, without control characters', () => {
    expect(journalEntryProblem('skr03', { ...opening, bookedOn: '2026-02-30' }, none)).toBe(
      'Das Buchungsdatum ist kein Tag des Kalenders.',
    )
    expect(journalEntryProblem('skr03', { ...opening, documentDate: '26-01-01' }, none)).toBe(
      'Das Belegdatum ist kein Tag des Kalenders.',
    )
    expect(journalEntryProblem('skr03', { ...opening, text: '   ' }, none)).toBe(
      'Eine Buchung braucht einen Text.',
    )
    expect(journalEntryProblem('skr03', { ...opening, text: 'Bank\u0000' }, none)).toMatch(
      /Steuerzeichen/,
    )
    // Sixty characters, counted as the database counts them: an emoji is one.
    expect(journalEntryProblem('skr03', { ...opening, text: '🏦'.repeat(60) }, none)).toBeNull()
    expect(journalEntryProblem('skr03', { ...opening, text: 'a'.repeat(61) }, none)).toMatch(
      /höchstens 60 Zeichen/,
    )
  })
})

describe('an opening booking', () => {
  it('goes on balances and their carryforward, and not on revenue or expenses', () => {
    // 8400 Erlöse 19 % and 4200 Raumkosten start every year at nothing.
    for (const account of ['8400', '4200']) {
      expect(
        journalEntryProblem(
          'skr03',
          { ...opening, lines: [debit('1200', 100), credit(account, 100)] },
          new Set([account]),
        ),
        account,
      ).toMatch(/keine Eröffnungsbuchung/)
    }
  })

  it('goes against 9000, and bank against cash is no opening', () => {
    // Bank and cash: 1200 and 1000 in SKR03, 1800 and 1600 in SKR04.
    for (const [chart, bank, cash] of [
      ['skr03', '1200', '1000'],
      ['skr04', '1800', '1600'],
    ] as const) {
      expect(
        journalEntryProblem(
          chart,
          { ...opening, lines: [debit(bank, 100), credit(cash, 100)] },
          none,
        ),
        chart,
      ).toBe('Eine Eröffnungsbuchung geht gegen 9000 Saldenvorträge.')
    }

    expect(journalEntryProblem('skr03', opening, none)).toBeNull()
  })

  it('carries no tax key', () => {
    expect(
      journalEntryProblem(
        'skr03',
        { ...opening, lines: [{ ...debit('1200', 100), taxKey: '3' }, credit('9000', 100)] },
        none,
      ),
    ).toBe('Eine Eröffnungsbuchung trägt keinen Steuerschlüssel.')
  })

  it('is no rule for a regular booking, which books revenue as well', () => {
    expect(
      journalEntryProblem(
        'skr03',
        { ...opening, kind: 'regular', lines: [debit('1200', 119), credit('8400', 119)] },
        none,
      ),
    ).toBeNull()
  })
})

describe('a reversal', () => {
  it('turns every line of the booking round, so that both together come to nothing', () => {
    const lines = [debit('1200', 1_190), credit('8400', 1_000), credit('1776', 190)]
    const reversed = reversalLines(lines)

    expect(reversed).toEqual([credit('1200', 1_190), debit('8400', 1_000), debit('1776', 190)])
    expect(isBalanced(reversed)).toBe(true)
  })
})

describe('a month of the journal', () => {
  it('is the month a day is written in', () => {
    expect(periodOf('2026-03-31')).toEqual({ year: 2026, month: 3 })
    expect(periodLabel({ year: 2026, month: 3 })).toBe('März 2026')
  })

  it('is closed only once it is over', () => {
    expect(periodLockProblem({ year: 2026, month: 2 }, '2026-03-01')).toBeNull()
    expect(periodLockProblem({ year: 2025, month: 12 }, '2026-01-01')).toBeNull()
    expect(periodLockProblem({ year: 2026, month: 3 }, '2026-03-31')).toMatch(/noch nicht vorbei/)
    expect(periodLockProblem({ year: 2026, month: 4 }, '2026-03-15')).toMatch(/noch nicht vorbei/)
    expect(periodLockProblem({ year: 2027, month: 1 }, '2026-03-15')).toMatch(/noch nicht vorbei/)
  })

  it('is a year and a number from 1 to 12', () => {
    for (const period of [
      { year: 2026, month: 0 },
      { year: 2026, month: 13 },
      { year: 2026, month: 1.5 },
      { year: 1999, month: 5 },
    ]) {
      expect(periodLockProblem(period, '2026-06-01'), JSON.stringify(period)).toMatch(/1 bis 12/)
    }
  })
})

/**
 * The checks the concept asks of the booking logic (section 4.8 of the
 * feature outline): the sum check and debit equal to credit, for any amounts
 * and not only the examples above.
 */
describe('the books, for any amounts', () => {
  const amount = fc.integer({ min: 1, max: 1_000_000_000 })
  const side = fc.constantFrom<JournalLine['side']>('debit', 'credit')
  const line = fc.record({
    account: fc.constantFrom('1000', '1200', '9000'),
    side,
    amountCents: amount,
    taxKey: fc.constant(null),
  })
  const sumOf = (lines: readonly JournalLine[], wanted: JournalLine['side']) =>
    lines.filter((each) => each.side === wanted).reduce((sum, each) => sum + each.amountCents, 0)

  it('call lines balanced exactly when their debit and their credit add up to the same', () => {
    // Small amounts, so that sums a cent apart come up often.
    const near = fc.record({
      account: fc.constantFrom('1000', '1200', '9000'),
      side,
      amountCents: fc.integer({ min: 1, max: 20 }),
      taxKey: fc.constant(null),
    })

    fc.assert(
      fc.property(fc.array(near, { maxLength: 12 }), (lines) => {
        expect(isBalanced(lines)).toBe(sumOf(lines, 'debit') === sumOf(lines, 'credit'))
      }),
    )
  })

  it('leave nothing on any account once a booking and its reversal are added up', () => {
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 12 }), (lines) => {
        const reversed = reversalLines(lines)
        const balance = new Map<string, number>()

        for (const each of [...lines, ...reversed]) {
          const signed = each.side === 'debit' ? each.amountCents : -each.amountCents

          balance.set(each.account, (balance.get(each.account) ?? 0) + signed)
        }

        expect([...balance.values()].every((sum) => sum === 0)).toBe(true)
        expect(reversalLines(reversed)).toEqual(lines)
        expect(isBalanced(reversed)).toBe(isBalanced(lines))
      }),
    )
  })

  it('take any opening whose debit equals its credit, and none a single cent off', () => {
    const balances = fc.array(
      fc.record({ account: fc.constantFrom('1000', '1200'), amountCents: amount }),
      { minLength: 1, maxLength: 10 },
    )

    fc.assert(
      fc.property(balances, (each) => {
        const total = each.reduce((sum, balance) => sum + balance.amountCents, 0)
        const draft = (carried: number): JournalEntryDraft => ({
          ...opening,
          lines: [
            ...each.map((balance) => debit(balance.account, balance.amountCents)),
            credit('9000', carried),
          ],
        })

        expect(journalEntryProblem('skr03', draft(total), none)).toBeNull()
        expect(journalEntryProblem('skr03', draft(total + 1), none)).toBe(
          'Soll und Haben einer Buchung sind nicht gleich.',
        )
      }),
    )
  })
})
