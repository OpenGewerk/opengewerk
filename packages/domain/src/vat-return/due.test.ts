import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import { postingOfDocument } from '../journal/document-posting.js'
import { reversalLines } from '../journal/journal.js'
import {
  allocationPosting,
  cashDiscountPosting,
  combinedPosting,
} from '../journal/payment-posting.js'
import { purchasePaymentPosting, purchasePosting } from '../journal/purchase-posting.js'
import type { BilledAmount } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { vatAmountsOf, type VatBooking, type VatSource, withoutTaxOf } from './due.js'

/**
 * The single cases behind the property in `journal/books.test.ts`: payments
 * after the work, progress invoices from before the journal, corrections,
 * refunds, suppliers, and a booking no source fits.
 */

const on = '2026-03-10' as IsoDate
const rates = { standard: 1900, reduced: 700 }
const basisPoints: Readonly<Record<VatRate, number>> = { standard: 1900, reduced: 700, zero: 0 }

function amount(
  nets: Partial<Record<VatRate, number>>,
  taxes: Partial<Record<VatRate, number>> = {},
) {
  const byRate = (Object.entries(nets) as [VatRate, number][]).map(([rate, netCents]) => {
    const taxCents = taxes[rate] ?? Math.round((netCents * basisPoints[rate]) / 10_000)

    return {
      rate,
      basisPoints: basisPoints[rate],
      netCents,
      taxCents,
      grossCents: netCents + taxCents,
    }
  })
  const netCents = byRate.reduce((sum, each) => sum + each.netCents, 0)
  const taxCents = byRate.reduce((sum, each) => sum + each.taxCents, 0)

  return { netCents, taxCents, grossCents: netCents + taxCents, byRate } satisfies BilledAmount
}

const minus = (billed: BilledAmount) =>
  amount(
    Object.fromEntries(billed.byRate.map((each) => [each.rate, -each.netCents])),
    Object.fromEntries(billed.byRate.map((each) => [each.rate, -each.taxCents])),
  )

/** A booking with lines by purpose, credit counted up. */
function booking(
  moved: Partial<Record<AccountPurpose, number>>,
  source: VatSource | null = null,
  chart: Chart = 'skr03',
): VatBooking {
  return {
    bookedOn: on,
    lines: (Object.entries(moved) as [AccountPurpose, number][]).map(([purpose, cents]) => ({
      account: accountFor(chart, purpose, on).number,
      side: cents > 0 ? 'credit' : 'debit',
      amountCents: Math.abs(cents),
    })),
    source,
    reversal: false,
  }
}

const reversed = (original: VatBooking): VatBooking => ({
  ...original,
  lines: reversalLines(original.lines.map((line) => ({ ...line, taxKey: null }))),
  reversal: true,
})
const due = (...bookings: VatBooking[]) => vatAmountsOf('skr03', rates, bookings, [], 0)

/** A final invoice under accrual accounting, with what it takes off. */
function finalInvoice(
  totals: BilledAmount,
  deductions: readonly {
    readonly number: string
    readonly billed: BilledAmount
    readonly received: BilledAmount | null
    readonly discounted?: BilledAmount
  }[],
  options: {
    readonly outsideJournal?: readonly string[]
    readonly late?: readonly BilledAmount[]
    readonly receivedByWork?: Readonly<Record<string, BilledAmount | null>>
    readonly taxTreatment?: 'standard' | 'reverse_charge'
  } = {},
): VatBooking {
  const document = {
    kind: 'final_invoice',
    number: 'RE-0009',
    documentDate: on,
    serviceFrom: on,
    serviceUntil: on,
    supplyOn: null,
    taxTreatment: options.taxTreatment ?? 'standard',
    recipient: { name: 'Familie Berg', isBusiness: false, country: 'DE' },
    totals: { ...totals, taxNote: null },
    deductions: deductions.map((each) => ({
      ...each,
      taxTreatment: options.taxTreatment ?? 'standard',
    })),
    dunning: null,
  } as never
  const draft = postingOfDocument('skr03', document, {
    cashAccounting: false,
    bookedOn: on,
    outsideJournal: options.outsideJournal ?? [],
    receivedByWork: options.receivedByWork ?? {},
  })

  return {
    bookedOn: on,
    lines: draft?.lines ?? [],
    source: {
      kind: 'document',
      document,
      cashAccounting: false,
      outsideJournal: options.outsideJournal ?? [],
      late: options.late ?? [],
    },
    reversal: false,
  }
}

describe('the base of a final invoice under accrual accounting', () => {
  // 33,33 € net at 19 %, of which 6,33 € tax, and 10,00 € paid of it.
  const billed = amount({ standard: 3_333 })
  const paid = amount({ standard: 840 }, { standard: 160 })
  const totals = amount({ standard: 100_000 })

  it('is the whole work less what was paid before it', () => {
    const { turnover, outputTaxCents } = due(
      finalInvoice(totals, [{ number: 'AR-1', billed, received: paid }]),
    )

    expect(turnover).toEqual({ turnover_standard: 100_000 - 840 })
    expect(outputTaxCents).toBe(19_000 - 160)
  })

  it('takes a payment after the work along, whose tax it moved to the work', () => {
    const later = amount({ standard: 1_681 }, { standard: 319 })
    const received = amount({ standard: 840 + 1_681 }, { standard: 160 + 319 })
    const { turnover, outputTaxCents } = due(
      finalInvoice(totals, [{ number: 'AR-1', billed, received }], {
        late: [later],
        receivedByWork: { 'AR-1': paid },
      }),
    )

    expect(turnover).toEqual({ turnover_standard: 100_000 - 840 })
    expect(outputTaxCents).toBe(19_000 - 160)
  })

  it('leaves out what came in on a progress invoice from before the journal', () => {
    const { turnover, outputTaxCents } = due(
      finalInvoice(totals, [{ number: 'AR-1', billed, received: paid }], {
        outsideJournal: ['AR-1'],
      }),
    )

    expect(turnover).toEqual({ turnover_standard: 100_000 - 840 })
    expect(outputTaxCents).toBe(19_000 - 160)
  })

  it('leaves it out at 0 % too, where no tax would show it', () => {
    const zero = amount({ zero: 30_000 })

    expect(
      due(
        finalInvoice(
          amount({ zero: 100_000 }),
          [{ number: 'AR-1', billed: zero, received: null }],
          {
            outsideJournal: ['AR-1'],
          },
        ),
      ).turnover,
    ).toEqual({ turnover_zero: 70_000 })
    // In the journal it is not paid yet, so the final invoice has all of it.
    expect(
      due(
        finalInvoice(amount({ zero: 100_000 }), [{ number: 'AR-1', billed: zero, received: null }]),
      ).turnover,
    ).toEqual({ turnover_zero: 100_000 })
  })

  it('is less a cash discount granted on a progress invoice', () => {
    const discounted = amount({ standard: 17 }, { standard: 3 })

    expect(
      due(finalInvoice(totals, [{ number: 'AR-1', billed, received: paid, discounted }])).turnover,
    ).toEqual({ turnover_standard: 100_000 - 840 - 17 })
  })

  it('is there where tax was booked as due, though the booking is noted as taxed when paid', () => {
    const invoice = finalInvoice(totals, [])
    const source = { ...invoice.source, cashAccounting: true } as VatSource

    expect(due({ ...invoice, source })).toMatchObject({
      turnover: { turnover_standard: 100_000 },
      outputTaxCents: 19_000,
    })
  })

  it('goes back with its cancellation', () => {
    const invoice = finalInvoice(totals, [{ number: 'AR-1', billed, received: paid }])

    expect(due(invoice, reversed(invoice))).toMatchObject({
      turnover: { turnover_standard: 0 },
      outputTaxCents: 0,
    })
    expect(due(reversed(invoice)).turnover).toEqual({ turnover_standard: -99_160 })
  })

  it('counts work under section 13b whole, whatever was billed before', () => {
    const net = (netCents: number): BilledAmount => ({
      netCents,
      taxCents: 0,
      grossCents: netCents,
      byRate: [],
    })

    expect(
      due(
        finalInvoice(net(50_000), [{ number: 'AR-1', billed: net(20_000), received: null }], {
          taxTreatment: 'reverse_charge',
        }),
      ).turnover,
    ).toEqual({ reverse_charge_supplier: 50_000 })
    expect(
      due(
        booking(
          { revenue_reverse_charge: 20_000 },
          {
            kind: 'document',
            document: {
              kind: 'progress_invoice',
              taxTreatment: 'reverse_charge',
              totals: { ...net(20_000), taxNote: null },
              deductions: [],
            } as never,
            cashAccounting: false,
            outsideJournal: [],
            late: [],
          },
        ),
      ).turnover,
    ).toEqual({})
  })
})

describe('the base of a payment', () => {
  const split = amount({ standard: 841 }, { standard: 159 })
  const invoice = (how: 'tax' | 'revenue', part: BilledAmount, discount?: BilledAmount) =>
    combinedPosting(
      allocationPosting('skr03', {
        bookedOn: on,
        documentDate: on,
        text: 'Zahlung',
        booking: how,
        taxTreatment: 'standard',
        split: part,
      }),
      discount === undefined
        ? null
        : cashDiscountPosting('skr03', {
            bookedOn: on,
            documentDate: on,
            text: 'Skonto',
            invoiceBooked: true,
            cashAccounting: true,
            taxTreatment: 'standard',
            split: discount,
          }),
    )
  const allocation = (candidates: readonly BilledAmount[]): VatSource => ({
    kind: 'allocation',
    booking: 'tax',
    progress: false,
    candidates,
  })

  it('is the part of the invoice it pays, and not worked out from the tax', () => {
    // 1,59 € of tax would be 8,37 € of work.
    expect(
      due({
        bookedOn: on,
        lines: invoice('tax', split)?.lines ?? [],
        source: allocation([split]),
        reversal: false,
      }).turnover,
    ).toEqual({ turnover_standard: 841 })
  })

  it('is not lessened by a discount whose tax was never due', () => {
    const discount = amount({ standard: 1_000 })

    expect(
      due({
        bookedOn: on,
        lines: invoice('tax', split, discount)?.lines ?? [],
        source: allocation([split, minus(discount)]),
        reversal: false,
      }),
    ).toMatchObject({ turnover: { turnover_standard: 841 }, outputTaxCents: 159 })
  })

  it('goes back with a refund, by the part given back', () => {
    const back = minus(split)

    expect(
      due({
        bookedOn: on,
        lines: invoice('tax', back)?.lines ?? [],
        source: allocation([back]),
        reversal: false,
      }),
    ).toMatchObject({ turnover: { turnover_standard: -841 }, outputTaxCents: -159 })
  })

  it('is worked out from the tax where no source fits', () => {
    expect(
      due({
        bookedOn: on,
        lines: invoice('tax', split)?.lines ?? [],
        source: allocation([amount({ standard: 5_000 })]),
        reversal: false,
      }).turnover,
    ).toEqual({ turnover_standard: 837 })
  })

  it('counts without tax as well, at 0 % and where the cents round to nothing', () => {
    const paid = amount({ zero: 90_000, standard: 1_000, reduced: 3 })

    expect(withoutTaxOf(paid, null)).toEqual({ zero: 90_000, reduced: 3 })
    expect(withoutTaxOf(paid, amount({ zero: 40_000 }))).toEqual({ zero: 50_000, reduced: 3 })
    expect(withoutTaxOf(null, amount({ zero: 40_000 }))).toEqual({ zero: -40_000 })
    expect(
      vatAmountsOf('skr03', rates, [], [{ zero: 90_000 }, { zero: -5_000, reduced: 3 }], 0)
        .turnover,
    ).toEqual({ turnover_zero: 85_000, turnover_reduced: 3 })
  })
})

describe('a Rechnungskorrektur', () => {
  it('lessens the base where the tax went with the work, and not where it waits for a payment', () => {
    const lessened = { revenue_standard: -1_000, revenue_zero: -500 }
    const correction = (withPayment: boolean): VatSource => ({
      kind: 'correction',
      withPayment,
      progress: false,
    })

    expect(
      due(booking({ ...lessened, output_vat_standard: -190 }, correction(false))).turnover,
    ).toEqual({ turnover_standard: -1_000, turnover_zero: -500 })
    expect(
      due(booking({ ...lessened, output_vat_not_due_standard: -190 }, correction(true))).turnover,
    ).toEqual({})
  })

  it('lessens work under section 13b, but for a progress invoice, which was never entered', () => {
    const of = (progress: boolean) =>
      due(
        booking(
          { revenue_reverse_charge: -2_000 },
          { kind: 'correction', withPayment: progress, progress },
        ),
      ).turnover

    expect(of(false)).toEqual({ reverse_charge_supplier: -2_000 })
    expect(of(true)).toEqual({})
  })
})

describe('what suppliers bill', () => {
  const positions = [
    { account: '4400', tax: 'standard', netCents: 10_000, taxCents: 1_900 },
    { account: '4400', tax: 'reduced', netCents: 1_000, taxCents: 70 },
    { account: '3100', tax: 'reverse_charge', netCents: 20_003, taxCents: 0 },
  ] as never
  const options = {
    deducts: true,
    rates: { standard: 1900, reduced: 700 },
    creditNote: false,
  } as const
  const booked = { bookedOn: on, documentDate: on, number: 'L-1' }
  const purchase = (lines: VatBooking['lines'], net: number, reversal = false): VatBooking => ({
    bookedOn: on,
    lines,
    source: { kind: 'purchase', own: [{ tax: 'reverse_charge', netCents: net }] },
    reversal,
  })

  it('brings the input tax, and under section 13b the base, the tax and its deduction', () => {
    const { lines } = purchasePosting('skr03', { ...booked, ...options, positions })

    expect(due(purchase(lines, 20_003))).toMatchObject({
      turnover: {},
      outputTaxCents: 0,
      recipient: { netCents: 20_003, taxCents: 3_801 },
      inputTaxCents: 1_970,
      recipientInputTaxCents: 3_801,
    })
  })

  it('brings goods from the EU at the zero rate with their base and no tax (#1347)', () => {
    const zero = [{ account: '3100', tax: 'eu_zero', netCents: 30_050, taxCents: 0 }] as never
    const { lines } = purchasePosting('skr03', { ...booked, ...options, positions: zero })
    const at = (reversal: boolean): VatBooking => ({
      bookedOn: on,
      lines,
      source: { kind: 'purchase', own: [{ tax: 'eu_zero', netCents: 30_050 }] },
      reversal,
    })

    expect(due(at(false))).toMatchObject({
      acquired: { standard: 0, reduced: 0, zero: 30_050 },
      outputTaxCents: 0,
      inputTaxCents: 0,
      acquiredInputTaxCents: 0,
    })
    // Cancelled, it is taken back.
    expect(due(at(true)).acquired.zero).toBe(-30_050)
  })

  it('leaves a small business the tax under section 13b, and no deduction', () => {
    const { lines } = purchasePosting('skr03', {
      ...booked,
      ...options,
      deducts: false,
      positions,
    })

    expect(due(purchase(lines, 20_003))).toMatchObject({
      recipient: { netCents: 20_003, taxCents: 3_801 },
      inputTaxCents: 0,
      recipientInputTaxCents: 0,
    })
  })

  it('takes input tax back with a cash discount, and all of it with a cancellation', () => {
    const { lines } = purchasePosting('skr03', { ...booked, ...options, positions })
    const payment = purchasePaymentPosting('skr03', {
      ...booked,
      ...options,
      positions: [{ account: '4400', tax: 'standard', netCents: 10_000, taxCents: 1_900 }] as never,
      amountCents: 11_662,
      from: 'bank',
      discountCents: 238,
    })

    expect(due(purchase(payment.lines, 0)).inputTaxCents).toBe(-38)
    expect(due(reversed(purchase(lines, 20_003)))).toMatchObject({
      recipient: { netCents: -20_003, taxCents: -3_801 },
      inputTaxCents: -1_970,
      recipientInputTaxCents: -3_801,
    })
  })
})

describe('what the business buys in the EU (#1325)', () => {
  const options = {
    deducts: true,
    rates: { standard: 1900, reduced: 700 },
    creditNote: false,
  } as const
  const positions = [
    { account: '3425', tax: 'eu_standard', netCents: 100_050, taxCents: 0 },
    { account: '3420', tax: 'eu_reduced', netCents: 20_000, taxCents: 0 },
    { account: '3123', tax: 'eu_service', netCents: 5_900, taxCents: 0 },
    { account: '3120', tax: 'reverse_charge', netCents: 30_000, taxCents: 0 },
  ] as never
  const bought = (deducts: boolean): VatBooking => ({
    bookedOn: on,
    lines: purchasePosting('skr03', {
      ...options,
      bookedOn: on,
      documentDate: on,
      number: 'E-1',
      deducts,
      positions,
    }).lines,
    source: {
      kind: 'purchase',
      own: [
        { tax: 'eu_standard', netCents: 100_050 },
        { tax: 'eu_reduced', netCents: 20_000 },
        { tax: 'eu_service', netCents: 5_900 },
        { tax: 'reverse_charge', netCents: 30_000 },
      ],
    },
    reversal: false,
  })

  it('goes to lines of its own by kind and rate, with the tax to deduct', () => {
    const result = due(bought(true))

    expect(result).toMatchObject({
      outputTaxCents: 0,
      acquired: { standard: 100_050, reduced: 20_000, zero: 0 },
      acquiredInputTaxCents: 19_010 + 1_400,
      service: { netCents: 5_900, taxCents: 1_121 },
      recipient: { netCents: 30_000, taxCents: 5_700 },
      recipientInputTaxCents: 1_121 + 5_700,
      inputTaxCents: 0,
    })
    expect(result.unplaced).toEqual({})
  })

  it('takes the tax on imports apart from that of invoices (#1473)', () => {
    const customs = (deducts: boolean): VatBooking => ({
      bookedOn: on,
      lines: purchasePosting('skr03', {
        ...options,
        bookedOn: on,
        documentDate: on,
        number: 'Z-1',
        deducts,
        positions: [
          { account: '3100', tax: 'import', netCents: 0, taxCents: 12_345 },
          { account: '3400', tax: 'standard', netCents: 10_000, taxCents: 1_900 },
        ] as never,
      }).lines,
      source: { kind: 'purchase', own: [] },
      reversal: false,
    })

    expect(due(customs(true))).toMatchObject({ importInputTaxCents: 12_345, inputTaxCents: 1_900 })
    expect(due(customs(false))).toMatchObject({ importInputTaxCents: 0, inputTaxCents: 0 })
  })

  it('leaves a small business the tax, and goes back with a cancellation', () => {
    expect(due(bought(false))).toMatchObject({
      acquired: { standard: 100_050, reduced: 20_000, zero: 0 },
      acquiredInputTaxCents: 0,
      service: { netCents: 5_900, taxCents: 1_121 },
      recipient: { netCents: 30_000, taxCents: 5_700 },
      recipientInputTaxCents: 0,
    })
    // 59,50 € at 19 % ends on half a cent, which a cancellation has to take back the same way.
    const half = {
      ...bought(true),
      source: {
        kind: 'purchase',
        own: [
          { tax: 'eu_service', netCents: 5_950 },
          { tax: 'reverse_charge', netCents: 30_000 },
        ],
      },
    } as const

    expect(due(half, reversed(half)).service).toEqual({ netCents: 0, taxCents: 0 })
    expect(due(bought(true), reversed(bought(true)))).toMatchObject({
      acquired: { standard: 0, reduced: 0, zero: 0 },
      acquiredInputTaxCents: 0,
      service: { netCents: 0, taxCents: 0 },
      recipient: { netCents: 0, taxCents: 0 },
    })
  })
})

describe('services and work under section 13b on one invoice', () => {
  it('have the tax each was booked with, position by position', () => {
    // At 3 cents each books 1 cent: together the services are 2, and 19 % of their sum would be 1.
    const positions = [
      { account: '3123', tax: 'eu_service', netCents: 3, taxCents: 0 },
      { account: '3123', tax: 'eu_service', netCents: 3, taxCents: 0 },
      { account: '3120', tax: 'reverse_charge', netCents: 3, taxCents: 0 },
    ] as const
    const { lines } = purchasePosting('skr03', {
      deducts: true,
      rates: { standard: 1900, reduced: 700 },
      creditNote: false,
      bookedOn: on,
      documentDate: on,
      number: 'E-2',
      positions: positions.map((position) => ({ ...position, jobId: null })),
    })

    expect(
      due({
        bookedOn: on,
        lines,
        source: {
          kind: 'purchase',
          own: positions.map(({ tax, netCents }) => ({ tax, netCents })),
        },
        reversal: false,
      }),
    ).toMatchObject({
      service: { netCents: 6, taxCents: 2 },
      recipient: { netCents: 3, taxCents: 1 },
    })
  })
})

describe('what the return has no field for on its own', () => {
  it('is named by its group, tax free cash receipts as an example', () => {
    expect(due(booking({ cash: -4_000, revenue_tax_free: 4_000 })).unplaced).toEqual({
      tax_free: 4_000,
    })
  })
})
