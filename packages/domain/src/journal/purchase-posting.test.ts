import type { IsoDate } from '@opengewerk/platform-domain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import {
  type IncomingPosition,
  type IncomingTax,
  incomingTaxes,
  incomingTotals,
  type OwnTax,
  ownTaxes,
  proposedAccount,
} from '../purchase/incoming-invoice.js'
import { isBalanced, journalEntryProblem, type JournalLine } from './journal.js'
import {
  discountShares,
  ownTaxDay,
  ownTaxesByRule,
  purchaseBookingDay,
  purchasePaymentPosting,
  purchasePosting,
} from './purchase-posting.js'

/**
 * The booking of an incoming invoice and of its payment (#338), against cases
 * a textbook writes down, and for any amounts against the sum checks: debit
 * equal to credit, payables hold what the invoice asks for and nothing once it
 * is paid, and a discount takes back its share of the tax.
 */

const day = '2026-10-05'
const booked = { bookedOn: day, documentDate: '2026-10-02', number: 'R-4711' } as const
const usual = { creditNote: false, deducts: true, rates: { standard: 1900, reduced: 700 } } as const

const part = (
  tax: IncomingTax,
  netCents: number,
  taxCents = 0,
  account = proposedAccount('skr03', tax, day),
): IncomingPosition => ({ account, tax, netCents, taxCents, jobId: null })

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

describe('the day an incoming invoice is booked on', () => {
  it('is the first on which the supply is made and the invoice is there', () => {
    const invoice = { issuedOn: '2026-09-30', suppliedOn: '2026-09-28', receivedOn: '2026-10-02' }

    expect(purchaseBookingDay(invoice)).toBe('2026-10-02')
    expect(purchaseBookingDay({ ...invoice, suppliedOn: '2026-10-14' })).toBe('2026-10-14')
    expect(purchaseBookingDay({ ...invoice, suppliedOn: null, receivedOn: '2026-09-30' })).toBe(
      '2026-09-30',
    )
  })
})

describe('the day the tax under section 13b arises', () => {
  const on = (issuedOn: string, suppliedOn: string | null) =>
    ownTaxDay({ issuedOn, suppliedOn } as Parameters<typeof ownTaxDay>[0], 'reverse_charge')

  it('is the one of the invoice, whenever it came', () => {
    expect(on('2026-09-28', '2026-09-25')).toBe('2026-09-28')
    expect(on('2026-09-28', null)).toBe('2026-09-28')
  })

  it('is no later than the end of the month after the supply', () => {
    expect(on('2026-10-31', '2026-09-01')).toBe('2026-10-31')
    expect(on('2026-11-02', '2026-09-25')).toBe('2026-10-31')
    expect(on('2027-03-15', '2026-12-31')).toBe('2027-01-31')
    expect(on('2028-03-15', '2028-01-10')).toBe('2028-02-29')
  })

  it('is the one of the supply where the invoice was written before it', () => {
    expect(on('2026-09-28', '2026-10-14')).toBe('2026-10-14')
  })
})

describe('the booking of an incoming invoice', () => {
  it('puts the expense and the tax to deduct against payables, rate by rate', () => {
    expect(
      purchasePosting('skr03', {
        ...booked,
        ...usual,
        positions: [part('standard', 100_000, 19_000), part('reduced', 5_000, 350)],
      }),
    ).toEqual({
      kind: 'regular',
      bookedOn: day,
      documentDate: '2026-10-02',
      text: 'Eingangsrechnung R-4711',
      lines: [
        debit('3400', 100_000),
        debit('1576', 19_000),
        credit('1600', 124_350),
        debit('3300', 5_000),
        debit('1571', 350),
      ],
    })
  })

  it('books the tax of section 13b on both sides, and owes the subcontractor the net', () => {
    expect(
      purchasePosting('skr04', {
        ...booked,
        ...usual,
        positions: [part('reverse_charge', 2_000_000, 0, '5920')],
      }).lines,
    ).toEqual([
      debit('5920', 2_000_000),
      debit('1407', 380_000),
      credit('3837', 380_000),
      credit('3300', 2_000_000),
    ])
  })

  it('deducts the tax an invoice shows only with all it has to show, and that of section 13b always', () => {
    const positions = [part('reverse_charge', 10_000), part('standard', 1_000, 190)]

    expect(
      purchasePosting('skr03', { ...booked, ...usual, positions, withheld: true }).lines,
    ).toEqual([
      debit('3120', 10_000),
      debit('1577', 1_900),
      credit('1787', 1_900),
      credit('1600', 11_190),
      debit('3400', 1_190),
    ])
  })

  it('books the tax of section 13b on its own where it arises on another day', () => {
    const positions = [part('reverse_charge', 10_000), part('standard', 1_000, 190)]
    const of = (asked: boolean, deducts: boolean) =>
      purchasePosting('skr03', {
        ...booked,
        ...usual,
        deducts,
        positions,
        asked,
        owed: asked ? [] : ['reverse_charge'],
      })

    expect(of(true, true).lines).toEqual([
      debit('3120', 10_000),
      credit('1600', 11_190),
      debit('3400', 1_000),
      debit('1576', 190),
    ])
    expect(of(false, true)).toMatchObject({
      text: 'Steuer nach § 13b UStG zu R-4711',
      lines: [debit('1577', 1_900), credit('1787', 1_900)],
    })
    // A small business deducts none: the tax it owes is part of what it bought.
    expect(of(false, false).lines).toEqual([debit('3120', 1_900), credit('1787', 1_900)])
  })

  it('books goods from the EU with the tax of their rate on both sides, and a service as section 13b (#1325)', () => {
    const of = (tax: IncomingTax, account: string, deducts = true) =>
      purchasePosting('skr03', {
        ...booked,
        ...usual,
        deducts,
        positions: [part(tax, 10_000, 0, account)],
      }).lines

    expect(of('eu_standard', '3425')).toEqual([
      debit('3425', 10_000),
      debit('1574', 1_900),
      credit('1774', 1_900),
      credit('1600', 10_000),
    ])
    expect(of('eu_reduced', '3420')).toEqual([
      debit('3420', 10_000),
      debit('1572', 700),
      credit('1772', 700),
      credit('1600', 10_000),
    ])
    expect(of('eu_service', '3123')).toEqual([
      debit('3123', 10_000),
      debit('1577', 1_900),
      credit('1787', 1_900),
      credit('1600', 10_000),
    ])
    // A small business owes it all the same, as part of what the goods cost.
    expect(of('eu_standard', '3425', false)).toEqual([
      debit('3425', 11_900),
      credit('1774', 1_900),
      credit('1600', 10_000),
    ])
    expect(
      purchasePosting('skr03', {
        ...booked,
        ...usual,
        positions: [part('eu_standard', 10_000, 0, '3425')],
        asked: false,
      }).text,
    ).toBe('Erwerbsteuer zu R-4711')
  })

  it('books the tax on imports to deduct, also beside an invoice whose own tax is not (#1473)', () => {
    const positions = [
      part('none', 4_000, 0, '3850'),
      part('import', 0, 20_000),
      part('standard', 1_000, 190),
    ]
    const of = (options: { deducts?: boolean; withheld?: boolean; creditNote?: boolean }) =>
      purchasePosting('skr03', { ...booked, ...usual, positions, ...options }).lines

    expect(of({})).toEqual([
      debit('3850', 4_000),
      credit('1600', 25_190),
      debit('1588', 20_000),
      debit('3400', 1_000),
      debit('1576', 190),
    ])
    expect(of({ withheld: true })).toEqual([
      debit('3850', 4_000),
      credit('1600', 25_190),
      debit('1588', 20_000),
      debit('3400', 1_190),
    ])
    // Given back by the customs office.
    expect(of({ creditNote: true })).toContainEqual(credit('1588', 20_000))
    // To a small business it is part of what the goods cost.
    expect(of({ deducts: false })).toEqual([
      debit('3850', 4_000),
      credit('1600', 25_190),
      debit('3100', 20_000),
      debit('3400', 1_190),
    ])
    expect(
      purchasePosting('skr04', { ...booked, ...usual, positions: [part('import', 0, 500, '5900')] })
        .lines,
    ).toEqual([debit('1433', 500), credit('3300', 500)])
  })

  it('books the taxes of goods and of a service on one invoice each by itself (#1349)', () => {
    const positions = [
      part('eu_standard', 10_000, 0, '3425'),
      part('eu_service', 5_000, 0, '3123'),
      part('reverse_charge', 1_000),
    ]
    const of = (asked: boolean, owed: readonly OwnTax[]) =>
      purchasePosting('skr03', { ...booked, ...usual, positions, asked, owed })

    expect(of(false, ownTaxesByRule.service)).toMatchObject({
      text: 'Steuer nach § 13b UStG zu R-4711',
      lines: [debit('1577', 950), credit('1787', 950)],
    })
    expect(of(false, ['eu_standard'])).toMatchObject({
      text: 'Erwerbsteuer zu R-4711',
      lines: [debit('1574', 1_900), credit('1774', 1_900)],
    })
    // The one that arises with the invoice stays with what the supplier asks for.
    expect(of(true, ownTaxesByRule.service).lines).toEqual([
      debit('3425', 10_000),
      credit('1600', 16_000),
      debit('3123', 5_000),
      debit('1577', 950),
      credit('1787', 950),
      debit('3120', 1_000),
    ])
    expect([...ownTaxesByRule.service, ...ownTaxesByRule.others].sort()).toEqual(
      [...ownTaxes].sort(),
    )
  })

  it('owes the tax of a service from the EU with the service, whenever it was billed (#1325)', () => {
    const days = { issuedOn: '2026-11-04' as IsoDate, suppliedOn: '2026-10-31' as IsoDate }

    expect(ownTaxDay(days, 'eu_service')).toBe('2026-10-31')

    // Of goods, those without a tax included, and of building work it is the invoice.
    for (const tax of [...ownTaxesByRule.others, 'eu_zero'] as const) {
      expect(ownTaxDay(days, tax)).toBe('2026-11-04')
    }
  })

  it('makes the tax part of the expense for a small business, which deducts none', () => {
    const small = { ...booked, ...usual, deducts: false }

    expect(
      purchasePosting('skr03', { ...small, positions: [part('standard', 10_000, 1_900)] }).lines,
    ).toEqual([debit('3400', 11_900), credit('1600', 11_900)])
    // What it owes itself under section 13b it owes all the same.
    expect(
      purchasePosting('skr03', { ...small, positions: [part('reverse_charge', 10_000)] }).lines,
    ).toEqual([debit('3120', 11_900), credit('1787', 1_900), credit('1600', 10_000)])
  })

  it('books an invoice without tax on its account alone', () => {
    expect(
      purchasePosting('skr03', { ...booked, ...usual, positions: [part('none', 8_000)] }).lines,
    ).toEqual([debit('3100', 8_000), credit('1600', 8_000)])
  })

  it('turns a credit note round', () => {
    const credited = purchasePosting('skr03', {
      ...booked,
      ...usual,
      creditNote: true,
      positions: [part('standard', 10_000, 1_900)],
    })

    expect(credited.lines).toEqual([
      credit('3400', 10_000),
      credit('1576', 1_900),
      debit('1600', 11_900),
    ])
    expect(credited.text).toBe('Gutschrift des Lieferanten R-4711')
  })

  it('writes a text the journal takes, whatever the supplier calls the invoice', () => {
    const { text } = purchasePosting('skr03', {
      ...booked,
      ...usual,
      number: `R\u0007 1\t${'9'.repeat(80)}`,
      positions: [part('none', 1)],
    })

    expect(text).toMatch(/^Eingangsrechnung R 1 9+$/)
    expect([...text]).toHaveLength(60)
  })
})

describe('the payment of an incoming invoice', () => {
  const invoice = [part('standard', 100_000, 19_000)]

  it('settles payables out of the bank or the cash', () => {
    const pay = (from: 'bank' | 'cash') =>
      purchasePaymentPosting('skr03', {
        ...booked,
        ...usual,
        positions: invoice,
        amountCents: 119_000,
        discountCents: 0,
        from,
      }).lines

    expect(pay('bank')).toEqual([debit('1600', 119_000), credit('1200', 119_000)])
    expect(pay('cash')).toEqual([debit('1600', 119_000), credit('1000', 119_000)])
  })

  it('takes the discount off the expense and off the tax that was deducted', () => {
    expect(
      purchasePaymentPosting('skr03', {
        ...booked,
        ...usual,
        positions: invoice,
        amountCents: 116_620,
        discountCents: 2_380,
        from: 'bank',
      }).lines,
    ).toEqual([
      debit('1600', 119_000),
      credit('1200', 116_620),
      credit('3400', 2_000),
      credit('1576', 380),
    ])
  })

  it('takes the discount off both sides of the tax under section 13b', () => {
    expect(
      purchasePaymentPosting('skr03', {
        ...booked,
        ...usual,
        positions: [part('reverse_charge', 100_000)],
        amountCents: 98_000,
        discountCents: 2_000,
        from: 'bank',
      }).lines,
    ).toEqual([
      debit('1600', 100_000),
      credit('1200', 98_000),
      credit('3120', 2_000),
      credit('1577', 380),
      debit('1787', 380),
    ])
  })

  it('brings the money of a credit note in', () => {
    expect(
      purchasePaymentPosting('skr03', {
        ...booked,
        ...usual,
        creditNote: true,
        positions: invoice,
        amountCents: 119_000,
        discountCents: 0,
        from: 'bank',
      }).lines,
    ).toEqual([credit('1600', 119_000), debit('1200', 119_000)])
  })
})

describe('incoming invoices and their payments, for any amounts', () => {
  const shown: Readonly<Partial<Record<IncomingTax, number>>> = { standard: 1900, reduced: 700 }
  const positions = (chart: Chart) =>
    fc.array(
      fc
        .record({
          tax: fc.constantFrom<IncomingTax>(...incomingTaxes),
          netCents: fc.integer({ min: 1, max: 50_000_000 }),
        })
        .map(({ tax, netCents }) => ({
          account: proposedAccount(chart, tax, day),
          tax,
          netCents,
          taxCents: Math.round((netCents * (shown[tax] ?? 0)) / 10_000),
          jobId: null,
        })),
      { minLength: 1, maxLength: 6 },
    )
  const any = fc.constantFrom<Chart>('skr03', 'skr04').chain((chart) =>
    fc.record({
      chart: fc.constant(chart),
      positions: positions(chart),
      creditNote: fc.boolean(),
      deducts: fc.boolean(),
      discount: fc.integer({ min: 0, max: 1_000 }),
    }),
  )

  it('balance, and leave nothing on payables once the invoice is paid with its discount', () => {
    fc.assert(
      fc.property(any, ({ chart, positions, creditNote, deducts, discount }) => {
        const { grossCents } = incomingTotals(positions)
        const discountCents = creditNote ? 0 : Math.round((grossCents * discount) / 10_000)
        const options = { ...booked, creditNote, deducts, rates: { standard: 1900, reduced: 700 } }
        const entries = [
          purchasePosting(chart, { ...options, positions }),
          purchasePaymentPosting(chart, {
            ...options,
            positions,
            amountCents: grossCents - discountCents,
            discountCents,
            from: 'bank',
          }),
        ]
        const balance = (purpose: AccountPurpose) =>
          entries
            .flatMap((entry) => entry.lines)
            .filter((line) => line.account === accountFor(chart, purpose, day).number)
            .reduce(
              (sum, line) => sum + (line.side === 'debit' ? line.amountCents : -line.amountCents),
              0,
            )

        // Booked on three days, the parts are the whole.
        const apart = [
          { asked: true, owed: [] },
          { asked: false, owed: ownTaxesByRule.service },
          { asked: false, owed: ownTaxesByRule.others },
        ].flatMap((which) => purchasePosting(chart, { ...options, ...which, positions }).lines)
        const sums = (lines: readonly JournalLine[]) =>
          Object.fromEntries(
            [...new Set(lines.map((line) => line.account))]
              .sort()
              .map((account) => [
                account,
                lines
                  .filter((line) => line.account === account)
                  .reduce(
                    (sum, line) =>
                      sum + (line.side === 'debit' ? line.amountCents : -line.amountCents),
                    0,
                  ),
              ]),
          )

        expect(sums(apart)).toEqual(sums(entries[0]?.lines ?? []))

        for (const entry of entries) {
          expect(isBalanced(entry.lines)).toBe(true)
          expect(journalEntryProblem(chart, entry, new Set())).toBeNull()
        }

        expect(balance('payables')).toBe(0)

        // What the business owes itself and what it deducts of it are one amount.
        for (const [input, output] of [
          ['input_vat_reverse_charge', 'output_vat_reverse_charge'],
          ['input_vat_acquisition_standard', 'output_vat_acquisition_standard'],
          ['input_vat_acquisition_reduced', 'output_vat_acquisition_reduced'],
        ] as const) {
          expect(deducts ? balance(input) + balance(output) : balance(input)).toBe(0)
        }

        if (!deducts) {
          expect(balance('input_vat_standard')).toBe(0)
          expect(balance('input_vat_reduced')).toBe(0)
        }
      }),
    )
  })

  it('share a discount out to the cent', () => {
    fc.assert(
      fc.property(positions('skr03'), fc.integer({ min: 0, max: 100_000 }), (each, cents) => {
        const shares = discountShares(each, cents)

        expect(incomingTotals(shares).grossCents).toBe(cents)
        expect(shares.every((share) => share.netCents >= 0 && share.taxCents >= 0)).toBe(true)
      }),
    )
  })

  it('share a few cents among many parts without taking any from one', () => {
    const parts = Array.from({ length: 5 }, () => part('none', 1_000))

    expect(discountShares(parts, 3).map((share) => share.netCents)).toEqual([1, 0, 1, 0, 1])
  })
})
