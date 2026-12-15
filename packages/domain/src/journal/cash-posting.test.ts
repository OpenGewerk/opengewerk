import type { IsoDate } from '@opengewerk/platform-domain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { cashPosting, taxInGross } from './cash-posting.js'
import { isBalanced, journalEntryProblem } from './journal.js'

/**
 * The lines of the cash book of #336 against what a textbook books for them,
 * in both charts, and for any amount against the sum checks: debit equal to
 * credit, and revenue and tax adding up to what was taken.
 */

const line = { bookedOn: '2026-10-09' as IsoDate, on: '2026-10-09' as IsoDate, number: 21 }

describe('the booking of a line of the cash book', () => {
  it('takes cash without an invoice as revenue and tax out of the gross', () => {
    // 28,56 € gross at 19 %: 24,00 € revenue and 4,56 € tax.
    expect(
      cashPosting('skr03', {
        ...line,
        amountCents: 2_856,
        posting: { kind: 'receipt', tax: 'standard', basisPoints: 1900 },
      }).lines,
    ).toEqual([
      { account: '1000', side: 'debit', amountCents: 2_856, taxKey: null },
      { account: '8400', side: 'credit', amountCents: 2_400, taxKey: null },
      { account: '1776', side: 'credit', amountCents: 456, taxKey: null },
    ])
    // 10,70 € at 7 % in SKR04: 10,00 € revenue, 0,70 € tax.
    expect(
      cashPosting('skr04', {
        ...line,
        amountCents: 1_070,
        posting: { kind: 'receipt', tax: 'reduced', basisPoints: 700 },
      }).lines,
    ).toEqual([
      { account: '1600', side: 'debit', amountCents: 1_070, taxKey: null },
      { account: '4300', side: 'credit', amountCents: 1_000, taxKey: null },
      { account: '3801', side: 'credit', amountCents: 70, taxKey: null },
    ])
  })

  it('books the whole amount as revenue for a small business and a tax-free sale', () => {
    expect(
      cashPosting('skr03', {
        ...line,
        amountCents: 5_000,
        posting: { kind: 'receipt', tax: 'small_business', basisPoints: 1900 },
      }).lines,
    ).toEqual([
      { account: '1000', side: 'debit', amountCents: 5_000, taxKey: null },
      { account: '8192', side: 'credit', amountCents: 5_000, taxKey: null },
    ])
    expect(
      cashPosting('skr03', {
        ...line,
        amountCents: 5_000,
        posting: { kind: 'receipt', tax: 'tax_free', basisPoints: 1900 },
      }).lines.map((entry) => entry.amountCents),
    ).toEqual([5_000, 5_000])
  })

  it('puts private money in and takes it out against the private accounts', () => {
    expect(
      cashPosting('skr03', { ...line, amountCents: 20_000, posting: { kind: 'contribution' } })
        .lines,
    ).toEqual([
      { account: '1000', side: 'debit', amountCents: 20_000, taxKey: null },
      { account: '1890', side: 'credit', amountCents: 20_000, taxKey: null },
    ])
    expect(
      cashPosting('skr03', { ...line, amountCents: 10_000, posting: { kind: 'withdrawal' } }).lines,
    ).toEqual([
      { account: '1800', side: 'debit', amountCents: 10_000, taxKey: null },
      { account: '1000', side: 'credit', amountCents: 10_000, taxKey: null },
    ])
  })

  it('moves money between bank and cash, and from a technician, over money in transit', () => {
    expect(
      cashPosting('skr03', { ...line, amountCents: 30_000, posting: { kind: 'to_bank' } }).lines,
    ).toEqual([
      { account: '1360', side: 'debit', amountCents: 30_000, taxKey: null },
      { account: '1000', side: 'credit', amountCents: 30_000, taxKey: null },
    ])

    for (const kind of ['from_bank', 'handover'] as const) {
      expect(
        cashPosting('skr04', { ...line, amountCents: 18_600, posting: { kind } }).lines,
      ).toEqual([
        { account: '1600', side: 'debit', amountCents: 18_600, taxKey: null },
        { account: '1460', side: 'credit', amountCents: 18_600, taxKey: null },
      ])
    }
  })

  it('names the line and none of the people in its text', () => {
    const draft = cashPosting('skr03', {
      ...line,
      amountCents: 18_600,
      posting: { kind: 'handover' },
    })

    expect(draft.text).toBe('Kassenbuch 21: Bargeld vom Monteur')
    expect(draft.documentDate).toBe('2026-10-09')
  })

  it('is a booking the journal takes, balanced and with tax and revenue adding up, for any amount', () => {
    const kinds = fc.constantFrom(
      { kind: 'receipt', tax: 'standard', basisPoints: 1900 } as const,
      { kind: 'receipt', tax: 'reduced', basisPoints: 700 } as const,
      { kind: 'receipt', tax: 'small_business', basisPoints: 1900 } as const,
      { kind: 'receipt', tax: 'tax_free', basisPoints: 1900 } as const,
      { kind: 'contribution' } as const,
      { kind: 'withdrawal' } as const,
      { kind: 'from_bank' } as const,
      { kind: 'to_bank' } as const,
      { kind: 'handover' } as const,
    )

    fc.assert(
      fc.property(
        kinds,
        fc.integer({ min: 1, max: 2_147_483_647 }),
        fc.constantFrom('skr03', 'skr04'),
        (posting, amountCents, chart) => {
          const draft = cashPosting(chart, { ...line, amountCents, posting })
          const cash = chart === 'skr03' ? '1000' : '1600'
          const onCash = draft.lines.filter((entry) => entry.account === cash)

          expect(isBalanced(draft.lines)).toBe(true)
          expect(journalEntryProblem(chart, draft, new Set())).toBeNull()
          // The cash moves by exactly the amount, the right way.
          expect(onCash).toHaveLength(1)
          expect(onCash[0]?.amountCents).toBe(amountCents)
          expect(onCash[0]?.side).toBe(
            posting.kind === 'withdrawal' || posting.kind === 'to_bank' ? 'credit' : 'debit',
          )
        },
      ),
    )
  })

  it('takes the tax out of a gross amount so that the rest is the net at that rate', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2_147_483_647 }),
        fc.constantFrom(700, 1600, 1900),
        (gross, basisPoints) => {
          const tax = taxInGross(gross, basisPoints)
          const net = gross - tax

          // The tax of the net, rounded, is the tax again, give or take a cent.
          expect(Math.abs(Math.round((net * basisPoints) / 10_000) - tax)).toBeLessThanOrEqual(1)
          expect(tax).toBeGreaterThanOrEqual(0)
          expect(net).toBeGreaterThan(0)
        },
      ),
    )
  })
})
