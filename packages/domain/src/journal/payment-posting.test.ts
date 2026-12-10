import type { IsoDate } from '@opengewerk/platform-domain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { BilledAmount, RateTotal } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { isBalanced, journalEntryProblem } from './journal.js'
import { accountFor } from '../chart/chart.js'
import {
  allocationBookingOf,
  allocationPosting,
  bookedTaxationOf,
  cashDiscountPosting,
  combinedPosting,
  paymentBookingText,
  receiptPosting,
  refundPosting,
  splitOf,
} from './payment-posting.js'

/**
 * The payments of #327 against cases a textbook writes down, and for any
 * amounts against the sum checks: debit equal to credit, and the parts of an
 * invoice its payments pay add up to what it billed, rate by rate, however
 * the money came in.
 */

const basisPoints: Readonly<Record<VatRate, number>> = { standard: 1900, reduced: 700, zero: 0 }

function rate(
  rate: VatRate,
  netCents: number,
  taxCents = Math.round((netCents * basisPoints[rate]) / 10_000),
): RateTotal {
  return {
    rate,
    basisPoints: basisPoints[rate],
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
  }
}

function amount(byRate: readonly RateTotal[]): BilledAmount {
  const netCents = byRate.reduce((sum, each) => sum + each.netCents, 0)
  const taxCents = byRate.reduce((sum, each) => sum + each.taxCents, 0)

  return { netCents, taxCents, grossCents: netCents + taxCents, byRate }
}

const booked = { bookedOn: '2026-10-05', documentDate: '2026-10-05', text: 'Zahlung RE-2026-0240' }

/** Splits one after the other, each against the ones before it. */
function splitsOf(billed: BilledAmount, amounts: readonly number[]): BilledAmount[] {
  const splits: BilledAmount[] = []

  for (const each of amounts) {
    splits.push(splitOf(billed, splits, each))
  }

  return splits
}

function sumOf(splits: readonly BilledAmount[], which: VatRate, field: 'netCents' | 'taxCents') {
  return splits.reduce(
    (sum, split) => sum + (split.byRate.find((entry) => entry.rate === which)?.[field] ?? 0),
    0,
  )
}

describe('the part of an invoice a payment pays', () => {
  const invoice = amount([rate('standard', 174_700, 33_193)])

  it('is the share of what came in, and the last one takes what is left to the cent', () => {
    const [first, second] = splitsOf(invoice, [100_000, 107_893])

    expect(first).toMatchObject({ netCents: 84_034, taxCents: 15_966, grossCents: 100_000 })
    expect(second).toMatchObject({ netCents: 90_666, taxCents: 17_227, grossCents: 107_893 })
  })

  it('of an invoice with two rates keeps each rate whole once it is paid', () => {
    const mixed = amount([rate('standard', 100_000), rate('reduced', 50_000)])
    const splits = splitsOf(mixed, [33_333, 33_333, mixed.grossCents - 66_666])

    expect(sumOf(splits, 'standard', 'taxCents')).toBe(19_000)
    expect(sumOf(splits, 'reduced', 'taxCents')).toBe(3_500)
    expect(sumOf(splits, 'standard', 'netCents')).toBe(100_000)
    expect(sumOf(splits, 'reduced', 'netCents')).toBe(50_000)
  })

  it('adds up to what the invoice billed, rate by rate, for any payments that pay it', () => {
    const rates = fc.subarray(['standard', 'reduced', 'zero'] as const, { minLength: 1 })

    fc.assert(
      fc.property(
        rates,
        fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 3, maxLength: 3 }),
        fc.array(fc.integer({ min: 1, max: 1_000 }), { minLength: 1, maxLength: 8 }),
        (chosen, nets, weights) => {
          const billed = amount(chosen.map((each, index) => rate(each, nets[index] ?? 1)))
          const total = weights.reduce((sum, weight) => sum + weight, 0)
          // The payments in the proportion of the weights, the last one the rest.
          const parts = weights.map((weight) => Math.floor((billed.grossCents * weight) / total))
          parts[parts.length - 1] =
            billed.grossCents - parts.slice(0, -1).reduce((sum, part) => sum + part, 0)
          const splits = splitsOf(
            billed,
            parts.filter((part) => part > 0),
          )

          for (const entry of billed.byRate) {
            expect(sumOf(splits, entry.rate, 'netCents')).toBe(entry.netCents)
            expect(sumOf(splits, entry.rate, 'taxCents')).toBe(entry.taxCents)
          }

          for (const split of splits) {
            expect(split.netCents + split.taxCents).toBe(split.grossCents)
          }
        },
      ),
    )
  })
})

describe('what an allocation books', () => {
  it('is the tax for an invoice that booked it as not due: under cash accounting, and a progress invoice either way', () => {
    const of = (
      kind: 'final_invoice' | 'progress_invoice',
      cashAccounting: boolean,
      booked = true,
    ) => allocationBookingOf({ kind, taxTreatment: 'standard', booked, cashAccounting })

    expect(of('final_invoice', true)).toBe('tax')
    expect(of('progress_invoice', false)).toBe('tax')
    expect(of('final_invoice', false)).toBe('none')
  })

  it('is the revenue for an invoice from before the chart, where it arises with the payment', () => {
    expect(
      allocationBookingOf({
        kind: 'progress_invoice',
        taxTreatment: 'standard',
        booked: false,
        cashAccounting: false,
      }),
    ).toBe('revenue')
    expect(
      allocationBookingOf({
        kind: 'final_invoice',
        taxTreatment: 'standard',
        booked: false,
        cashAccounting: true,
      }),
    ).toBe('revenue')
    expect(
      allocationBookingOf({
        kind: 'final_invoice',
        taxTreatment: 'standard',
        booked: false,
        cashAccounting: false,
      }),
    ).toBe('none')
  })

  it('is nothing for an invoice without tax, even under cash accounting', () => {
    for (const taxTreatment of ['small_business', 'reverse_charge'] as const) {
      expect(
        allocationBookingOf({
          kind: 'final_invoice',
          taxTreatment,
          booked: true,
          cashAccounting: true,
        }),
      ).toBe('none')
    }
  })
})

describe('the bookings of a payment', () => {
  it('bring the money in on the bank against receivables, and a refund the other way', () => {
    expect(receiptPosting('skr03', { ...booked, amountCents: 300_000 }).lines).toEqual([
      { account: '1200', side: 'debit', amountCents: 300_000, taxKey: null },
      { account: '1400', side: 'credit', amountCents: 300_000, taxKey: null },
    ])
    expect(refundPosting('skr04', { ...booked, amountCents: 5_000 }).lines).toEqual([
      { account: '1200', side: 'debit', amountCents: 5_000, taxKey: null },
      { account: '1800', side: 'credit', amountCents: 5_000, taxKey: null },
    ])
  })

  it('move the tax a payment pays from not due to due, rate by rate', () => {
    const split = amount([rate('standard', 10_000), rate('reduced', 5_000)])

    expect(
      allocationPosting('skr03', { ...booked, booking: 'tax', taxTreatment: 'standard', split })
        ?.lines,
    ).toEqual([
      { account: '1766', side: 'debit', amountCents: 1_900, taxKey: null },
      { account: '1776', side: 'credit', amountCents: 1_900, taxKey: null },
      { account: '1761', side: 'debit', amountCents: 350, taxKey: null },
      { account: '1771', side: 'credit', amountCents: 350, taxKey: null },
    ])
  })

  it('book the revenue of an invoice from before the chart out of receivables', () => {
    const split = amount([rate('standard', 10_000)])

    expect(
      allocationPosting('skr03', { ...booked, booking: 'revenue', taxTreatment: 'standard', split })
        ?.lines,
    ).toEqual([
      { account: '1400', side: 'debit', amountCents: 11_900, taxKey: null },
      { account: '8400', side: 'credit', amountCents: 10_000, taxKey: null },
      { account: '1776', side: 'credit', amountCents: 1_900, taxKey: null },
    ])
    expect(
      allocationPosting('skr03', {
        ...booked,
        booking: 'revenue',
        taxTreatment: 'small_business',
        split: amount([rate('zero', 10_000)]),
      })?.lines,
    ).toEqual([
      { account: '1400', side: 'debit', amountCents: 10_000, taxKey: null },
      { account: '8192', side: 'credit', amountCents: 10_000, taxKey: null },
    ])
  })

  it('book the claim of a reminder from before the chart out of receivables, without VAT (#328)', () => {
    const claim = { netCents: 4_480, taxCents: 0, grossCents: 4_480, byRate: [] }

    expect(
      allocationPosting('skr03', {
        ...booked,
        booking: 'revenue',
        taxTreatment: 'standard',
        split: claim,
      })?.lines,
    ).toEqual([
      { account: '1400', side: 'debit', amountCents: 4_480, taxKey: null },
      { account: '2650', side: 'credit', amountCents: 4_480, taxKey: null },
    ])
    // A refund takes it back the other way round.
    expect(
      allocationPosting('skr04', {
        ...booked,
        booking: 'revenue',
        taxTreatment: 'standard',
        split: { netCents: -4_480, taxCents: 0, grossCents: -4_480, byRate: [] },
      })?.lines,
    ).toEqual([
      { account: '1200', side: 'credit', amountCents: 4_480, taxKey: null },
      { account: '7100', side: 'debit', amountCents: 4_480, taxKey: null },
    ])
  })

  it('book nothing where an allocation books nothing, or the tax is nothing', () => {
    const split = amount([rate('standard', 10_000)])

    expect(
      allocationPosting('skr03', { ...booked, booking: 'none', taxTreatment: 'standard', split }),
    ).toBeNull()
    expect(
      allocationPosting('skr03', {
        ...booked,
        booking: 'tax',
        taxTreatment: 'standard',
        split: amount([rate('zero', 10_000)]),
      }),
    ).toBeNull()
  })

  it('name no customer and carry no control character', () => {
    expect(paymentBookingText('Zahlung RE-2026\u0007-0240\n')).toBe('Zahlung RE-2026 -0240')
    expect([...paymentBookingText(`Zahlung ${'9'.repeat(80)}`)]).toHaveLength(60)
  })

  it('have debit equal to credit and go into the journal as they are, for any amounts', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('skr03', 'skr04'),
        fc.constantFrom('tax', 'revenue'),
        fc.constantFrom('standard', 'small_business', 'reverse_charge'),
        fc.integer({ min: 1, max: 50_000_000 }),
        fc.integer({ min: 0, max: 50_000_000 }),
        (chart, booking, taxTreatment, standard, reduced) => {
          const split = amount(
            [rate('standard', standard), rate('reduced', reduced)].filter(
              (entry) => entry.grossCents > 0,
            ),
          )
          const draft = allocationPosting(chart, { ...booked, booking, taxTreatment, split })

          if (draft !== null) {
            expect(isBalanced(draft.lines)).toBe(true)
            expect(journalEntryProblem(chart, draft, new Set())).toBeNull()
          }

          for (const posting of [receiptPosting, refundPosting]) {
            const money = posting(chart, { ...booked, amountCents: standard })

            expect(isBalanced(money.lines)).toBe(true)
            expect(journalEntryProblem(chart, money, new Set())).toBeNull()
          }
        },
      ),
    )
  })
})

describe('what a cash discount books (#329)', () => {
  const split = amount([rate('standard', 2_000), rate('reduced', 1_000)])
  const discount = {
    ...booked,
    invoiceBooked: true,
    cashAccounting: false,
    taxTreatment: 'standard' as const,
    split,
  }

  it('lessens the revenue and the tax due, rate by rate, against receivables', () => {
    expect(cashDiscountPosting('skr03', discount)?.lines).toEqual([
      { account: '1400', side: 'credit', amountCents: 3_450, taxKey: null },
      { account: '8400', side: 'debit', amountCents: 2_000, taxKey: null },
      { account: '1776', side: 'debit', amountCents: 380, taxKey: null },
      { account: '8300', side: 'debit', amountCents: 1_000, taxKey: null },
      { account: '1771', side: 'debit', amountCents: 70, taxKey: null },
    ])
  })

  it('takes the tax off where it never falls due under cash accounting', () => {
    expect(cashDiscountPosting('skr04', { ...discount, cashAccounting: true })?.lines).toEqual([
      { account: '1200', side: 'credit', amountCents: 3_450, taxKey: null },
      { account: '4400', side: 'debit', amountCents: 2_000, taxKey: null },
      { account: '3816', side: 'debit', amountCents: 380, taxKey: null },
      { account: '4300', side: 'debit', amountCents: 1_000, taxKey: null },
      { account: '3811', side: 'debit', amountCents: 70, taxKey: null },
    ])
  })

  it('lessens the one revenue of an invoice without tax by the gross', () => {
    const plain = amount([rate('standard', 3_000, 0)])

    expect(
      cashDiscountPosting('skr03', { ...discount, taxTreatment: 'small_business', split: plain })
        ?.lines,
    ).toEqual([
      { account: '1400', side: 'credit', amountCents: 3_000, taxKey: null },
      { account: '8192', side: 'debit', amountCents: 3_000, taxKey: null },
    ])
    expect(
      cashDiscountPosting('skr03', { ...discount, taxTreatment: 'reverse_charge', split: plain })
        ?.lines,
    ).toEqual([
      { account: '1400', side: 'credit', amountCents: 3_000, taxKey: null },
      { account: '8337', side: 'debit', amountCents: 3_000, taxKey: null },
    ])
  })

  it('books nothing for an invoice without a booking of its own under cash accounting, nor for nothing', () => {
    expect(
      cashDiscountPosting('skr03', { ...discount, invoiceBooked: false, cashAccounting: true }),
    ).toBeNull()
    expect(cashDiscountPosting('skr03', { ...discount, split: amount([]) })).toBeNull()
  })

  it('corrects the tax due of an invoice from before the journal under accrual accounting', () => {
    // Its tax fell due before the journal; the correction falls into the
    // period of the payment, section 17 (1) UStG.
    expect(cashDiscountPosting('skr03', { ...discount, invoiceBooked: false })?.lines).toEqual(
      cashDiscountPosting('skr03', discount)?.lines,
    )
    expect(cashDiscountPosting('skr03', { ...discount, invoiceBooked: false })).not.toBeNull()
  })

  it('goes into the booking of its allocation, account by account', () => {
    const payment = allocationPosting('skr03', {
      ...booked,
      booking: 'tax',
      taxTreatment: 'standard',
      split: amount([rate('standard', 10_000)]),
    })
    const granted = cashDiscountPosting('skr03', {
      ...discount,
      cashAccounting: true,
      split: amount([rate('standard', 200)]),
      text: 'Zahlung RE-2026-0240 mit Skonto',
    })
    const both = combinedPosting(payment, granted)

    expect(both?.text).toBe('Zahlung RE-2026-0240 mit Skonto')
    expect(both?.lines).toEqual([
      { account: '1766', side: 'debit', amountCents: 1_938, taxKey: null },
      { account: '1776', side: 'credit', amountCents: 1_900, taxKey: null },
      { account: '1400', side: 'credit', amountCents: 238, taxKey: null },
      { account: '8400', side: 'debit', amountCents: 200, taxKey: null },
    ])
    expect(both && isBalanced(both.lines)).toBe(true)
    expect(combinedPosting(payment, null)).toBe(payment)
    expect(combinedPosting(null, granted)).toBe(granted)
    expect(combinedPosting(null, null)).toBeNull()
  })

  it('balances for any split, under either accounting', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.boolean(),
        (standard, reduced, cash) => {
          const drafted = cashDiscountPosting('skr04', {
            ...discount,
            cashAccounting: cash,
            split: amount([rate('standard', standard), rate('reduced', reduced)]),
          })

          return (
            drafted !== null &&
            isBalanced(drafted.lines) &&
            journalEntryProblem('skr04', drafted, new Set()) === null
          )
        },
      ),
    )
  })
})

/**
 * How an invoice was taxed, read off its own booking (#1228): a line on tax
 * due says agreed, a credit on tax not due says received, and a debit on tax
 * not due alone says neither, as a final invoice under either can leave it.
 */
describe('the taxation a booking of an invoice shows', () => {
  const on = '2026-09-15' as IsoDate
  const account = (purpose: Parameters<typeof accountFor>[1]) =>
    accountFor('skr03', purpose, on).number
  const line = (
    purpose: Parameters<typeof accountFor>[1],
    side: 'debit' | 'credit',
  ): { account: string; side: 'debit' | 'credit'; bookedOn: IsoDate } => ({
    account: account(purpose),
    side,
    bookedOn: on,
  })

  it('is agreed with a line on tax due, also beside the move of progress invoices', () => {
    expect(bookedTaxationOf('skr03', [line('output_vat_standard', 'credit')])).toBe(false)
    expect(
      bookedTaxationOf('skr03', [
        line('output_vat_not_due_standard', 'debit'),
        line('output_vat_standard', 'credit'),
      ]),
    ).toBe(false)
    expect(bookedTaxationOf('skr03', [line('output_vat_reduced', 'debit')])).toBe(false)
  })

  it('is received with a credit on tax not due', () => {
    expect(bookedTaxationOf('skr03', [line('output_vat_not_due_standard', 'credit')])).toBe(true)
    expect(bookedTaxationOf('skr03', [line('output_vat_not_due_reduced', 'credit')])).toBe(true)
  })

  it('does not tell with a debit on tax not due alone, nor without a line on tax', () => {
    expect(bookedTaxationOf('skr03', [line('output_vat_not_due_standard', 'debit')])).toBeNull()
    expect(
      bookedTaxationOf('skr03', [line('receivables', 'debit'), line('revenue_standard', 'credit')]),
    ).toBeNull()
    expect(bookedTaxationOf('skr03', [])).toBeNull()
  })
})
