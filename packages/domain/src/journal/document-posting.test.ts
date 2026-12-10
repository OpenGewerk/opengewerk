import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { DeductionContent } from '../model/document-content.js'
import type { BilledAmount, RateTotal } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { bookingDayOf, postingOfDocument, type PostedContent } from './document-posting.js'
import { isBalanced, journalEntryProblem, type JournalLine } from './journal.js'

/**
 * The booking of an issued document (#322) against cases a textbook writes
 * down, and for any amounts against the sum check: debit equal to credit, and
 * the progress invoices and the final invoice together book exactly what the
 * work was worth.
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

function deduction(
  billed: BilledAmount,
  received: BilledAmount | null,
  number = 'AR-2026-001',
): DeductionContent {
  return {
    number,
    documentDate: '2026-09-15',
    taxTreatment: 'standard',
    billed,
    received,
    receivedOn: received === null ? null : '2026-09-30',
    discounted: null,
  }
}

const nothing = amount([])

function invoice(
  over: Partial<PostedContent> & { readonly byRate?: readonly RateTotal[] } = {},
): PostedContent & { readonly kind: 'final_invoice' } {
  const { byRate = [rate('standard', 100_000)], ...rest } = over
  const totals = amount(byRate)

  return {
    kind: 'final_invoice',
    number: 'RE-2026-014',
    documentDate: '2026-11-03',
    serviceFrom: '2026-10-01',
    serviceUntil: '2026-10-31',
    taxTreatment: 'standard',
    recipient: {
      name: 'Familie Berg',
      isBusiness: false,
      street: 'Lindenweg',
      houseNumber: '3',
      postalCode: '22301',
      city: 'Hamburg',
      country: 'DE',
    } as PostedContent['recipient'],
    totals: { ...totals, taxNote: null },
    deductions: [],
    supplyOn: null,
    ...rest,
  } as PostedContent & { readonly kind: 'final_invoice' }
}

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

describe('the day a document is booked on', () => {
  it('is the day of the work under accrual accounting and the date of the invoice under cash accounting', () => {
    expect(bookingDayOf(invoice(), false)).toBe('2026-10-31')
    expect(bookingDayOf(invoice({ serviceUntil: null }), false)).toBe('2026-10-01')
    expect(bookingDayOf(invoice({ serviceFrom: null, serviceUntil: null }), false)).toBe(
      '2026-11-03',
    )
    expect(bookingDayOf(invoice(), true)).toBe('2026-11-03')
  })

  it('is the day of the supply the document names, where it names one, under accrual accounting', () => {
    expect(bookingDayOf(invoice({ supplyOn: '2026-10-05' }), false)).toBe('2026-10-05')
    expect(bookingDayOf(invoice({ supplyOn: '2026-10-05' }), true)).toBe('2026-11-03')
  })

  it('is the date of a progress invoice either way, which asks for a payment before the work', () => {
    expect(bookingDayOf(invoice({ kind: 'progress_invoice' }), false)).toBe('2026-11-03')
  })
})

describe('an invoice', () => {
  it('books receivables against revenue and tax due under accrual accounting, SKR03', () => {
    const posting = postingOfDocument('skr03', invoice(), {
      cashAccounting: false,
      bookedOn: '2026-10-31',
    })

    expect(posting).toEqual({
      kind: 'regular',
      bookedOn: '2026-10-31',
      documentDate: '2026-11-03',
      text: 'Rechnung RE-2026-014',
      lines: [debit('1400', 119_000), credit('8400', 100_000), credit('1776', 19_000)],
    })
  })

  it('keeps the tax on the account for tax not due yet under cash accounting', () => {
    expect(
      postingOfDocument('skr03', invoice(), { cashAccounting: true, bookedOn: '2026-11-03' })
        ?.lines,
    ).toEqual([debit('1400', 119_000), credit('8400', 100_000), credit('1766', 19_000)])
  })

  it('books each rate on its own accounts, and the zero rate for photovoltaics without tax', () => {
    const lines = postingOfDocument(
      'skr04',
      invoice({
        byRate: [rate('standard', 100_000), rate('reduced', 20_000), rate('zero', 500_000)],
      }),
      { cashAccounting: false, bookedOn: '2026-10-31' },
    )?.lines

    expect(lines).toEqual([
      debit('1200', 640_400),
      credit('4400', 100_000),
      credit('3806', 19_000),
      credit('4300', 20_000),
      credit('3801', 1_400),
      credit('4290', 500_000),
    ])
  })

  it('books no tax as a small business or under section 13b, each on its own revenue', () => {
    const small = invoice({ taxTreatment: 'small_business', byRate: [] })
    const reverse = invoice({ taxTreatment: 'reverse_charge', byRate: [] })
    const net = { ...amount([]), netCents: 80_000, grossCents: 80_000, taxNote: null }

    expect(
      postingOfDocument(
        'skr03',
        { ...small, totals: net },
        {
          cashAccounting: false,
          bookedOn: '2026-10-31',
        },
      )?.lines,
    ).toEqual([debit('1400', 80_000), credit('8192', 80_000)])
    expect(
      postingOfDocument(
        'skr03',
        { ...reverse, totals: net },
        {
          cashAccounting: false,
          bookedOn: '2026-10-31',
        },
      )?.lines,
    ).toEqual([debit('1400', 80_000), credit('8337', 80_000)])
  })
})

describe('a reminder of the Mahnwesen (#328)', () => {
  const reminder = (feeCents: number, interestCents: number, flatSumCents: number) =>
    ({
      ...invoice({ byRate: [] }),
      kind: 'dunning_notice',
      number: 'MA-2026-0007',
      documentDate: '2026-10-09',
      serviceFrom: null,
      serviceUntil: null,
      dunning: {
        levelPosition: 2,
        levelName: '1. Mahnung',
        payUntil: '2026-10-16',
        invoices: [],
        feeCents,
        interestCents,
        flatSumCents,
        openCents: 114_200 + feeCents + interestCents + flatSumCents,
      },
    }) as unknown as PostedContent & { readonly kind: 'dunning_notice' }

  it('books its fee, interest and flat sum against the receivable, without VAT, on its date', () => {
    for (const cashAccounting of [false, true]) {
      expect(
        postingOfDocument('skr03', reminder(500, 461, 4_000), {
          cashAccounting,
          bookedOn: '2026-10-09',
        }),
      ).toEqual({
        kind: 'regular',
        bookedOn: '2026-10-09',
        documentDate: '2026-10-09',
        text: 'Mahnung MA-2026-0007',
        lines: [debit('1400', 4_961), credit('2650', 4_961)],
      })
    }

    expect(
      postingOfDocument('skr04', reminder(500, 461, 4_000), {
        cashAccounting: false,
        bookedOn: '2026-10-09',
      })?.lines,
    ).toEqual([debit('1200', 4_961), credit('7100', 4_961)])
    // Not on the supply of the invoices it names, which lies before it.
    expect(
      bookingDayOf(
        { ...reminder(0, 0, 0), serviceFrom: '2026-09-01', serviceUntil: '2026-09-30' } as never,
        false,
      ),
    ).toBe('2026-10-09')
  })

  it('books nothing where it asks for nothing on top of the invoices', () => {
    expect(
      postingOfDocument('skr03', reminder(0, 0, 0), {
        cashAccounting: false,
        bookedOn: '2026-10-09',
      }),
    ).toBeNull()
  })
})

describe('a progress invoice and the final invoice', () => {
  it('books the progress invoice with its tax not due, which its payment moves', () => {
    const first = invoice({ kind: 'progress_invoice', byRate: [rate('standard', 30_000)] })

    expect(
      postingOfDocument('skr03', first as never, { cashAccounting: false, bookedOn: '2026-09-15' }),
    ).toMatchObject({
      text: 'Abschlagsrechnung RE-2026-014',
      lines: [debit('1400', 35_700), credit('8400', 30_000), credit('1766', 5_700)],
    })
  })

  it('books what the work adds to the progress invoices, and the tax still owed on them falls due', () => {
    const billed = amount([rate('standard', 30_000)])

    // Nothing came in on the progress invoice: its whole tax falls due with
    // the final work.
    expect(
      postingOfDocument('skr03', invoice({ deductions: [deduction(billed, nothing)] }), {
        cashAccounting: false,
        bookedOn: '2026-10-31',
      }),
    ).toMatchObject({
      text: 'Schlussrechnung RE-2026-014',
      lines: [
        debit('1400', 83_300),
        credit('8400', 70_000),
        credit('1776', 19_000),
        debit('1766', 5_700),
      ],
    })

    // Paid in full: its tax falls due with the payment (#327), not with the
    // final work.
    expect(
      postingOfDocument('skr03', invoice({ deductions: [deduction(billed, billed)] }), {
        cashAccounting: false,
        bookedOn: '2026-10-31',
      })?.lines,
    ).toEqual([debit('1400', 83_300), credit('8400', 70_000), credit('1776', 13_300)])

    // Under cash accounting the tax stays not due until the money comes.
    expect(
      postingOfDocument('skr03', invoice({ deductions: [deduction(billed, nothing)] }), {
        cashAccounting: true,
        bookedOn: '2026-11-03',
      })?.lines,
    ).toEqual([debit('1400', 83_300), credit('8400', 70_000), credit('1766', 13_300)])
  })

  it('books what is still owed on a progress invoice from before the chart, and takes off only what came in on it', () => {
    const billed = amount([rate('standard', 30_000)])
    const outside = {
      cashAccounting: false,
      bookedOn: '2026-10-31',
      outsideJournal: ['AR-2026-001'],
    }

    // Nothing came in: the final invoice asks for the whole work, and books it
    // with its tax due, moving nothing from tax not due, where it never was.
    expect(
      postingOfDocument('skr03', invoice({ deductions: [deduction(billed, nothing)] }), outside)
        ?.lines,
    ).toEqual([debit('1400', 119_000), credit('8400', 100_000), credit('1776', 19_000)])

    // A part came in before the journal: that part stays outside it.
    expect(
      postingOfDocument(
        'skr03',
        invoice({ deductions: [deduction(billed, amount([rate('standard', 10_000)]))] }),
        outside,
      )?.lines,
    ).toEqual([debit('1400', 107_100), credit('8400', 90_000), credit('1776', 17_100)])
  })

  it('names the document and not the customer, whose name would outlast its erasure in the journal', () => {
    const draft = postingOfDocument('skr03', invoice(), {
      cashAccounting: false,
      bookedOn: '2026-10-31',
    })

    expect(draft?.text).toBe('Rechnung RE-2026-014')
    expect(draft?.text).not.toContain('Berg')
  })

  it('writes a text the journal takes, whatever control character the number carries', () => {
    for (const number of [
      `RE-2026${String.fromCharCode(0x85)}014`,
      `RE-2026-014${String.fromCharCode(0x7f)}`,
    ]) {
      const draft = postingOfDocument('skr03', invoice({ number }), {
        cashAccounting: false,
        bookedOn: '2026-10-31',
      })

      expect(draft?.text).toMatch(/^Rechnung RE-2026[ -]014$/)
      expect(journalEntryProblem('skr03', draft!, new Set())).toBeNull()
    }
  })

  it('books nothing where the work adds nothing and no tax falls due', () => {
    const billed = amount([rate('standard', 100_000)])

    expect(
      postingOfDocument('skr03', invoice({ deductions: [deduction(billed, billed)] }), {
        cashAccounting: false,
        bookedOn: '2026-10-31',
      }),
    ).toBeNull()
  })
})

describe('the booking of a document, for any amounts', () => {
  const rates = fc.subarray(['standard', 'reduced', 'zero'] as const, { minLength: 1 })
  const cents = fc.integer({ min: 1, max: 50_000_000 })

  it('has debit equal to credit and goes into the journal as it is', () => {
    fc.assert(
      fc.property(
        rates,
        fc.array(cents, { minLength: 3, maxLength: 3 }),
        fc.boolean(),
        fc.constantFrom('skr03', 'skr04'),
        (chosen, nets, cash, chart) => {
          const content = invoice({
            byRate: chosen.map((each, index) => rate(each, nets[index] ?? 1)),
          })
          const draft = postingOfDocument(chart, content, {
            cashAccounting: cash,
            bookedOn: '2026-10-31',
          })

          expect(draft).not.toBeNull()
          expect(isBalanced(draft?.lines ?? [])).toBe(true)
          expect(journalEntryProblem(chart, draft!, new Set())).toBeNull()
        },
      ),
    )
  })

  /**
   * A progress invoice with no booking, from before the chart, adds nothing to
   * receivables but what is still owed on it, which the final invoice books;
   * what came in on it stays outside the journal, as it came in there.
   */
  it('books on receivables exactly what the work is worth, the progress invoices and the final one together', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            net: fc.integer({ min: 1, max: 1_000_000 }),
            booked: fc.boolean(),
            share: fc.integer({ min: 0, max: 100 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.boolean(),
        (steps, rest, cash) => {
          const progress = steps.map((step, index) => ({
            ...step,
            number: `AR-2026-00${String(index + 1)}`,
            billed: amount([rate('standard', step.net)]),
            received: step.booked
              ? nothing
              : amount([rate('standard', Math.floor((step.net * step.share) / 100))]),
          }))
          const whole = rate(
            'standard',
            steps.reduce((sum, step) => sum + step.net, rest),
            progress.reduce((sum, each) => sum + each.billed.taxCents, 0) +
              Math.round((rest * 1900) / 10_000),
          )
          const receivables = (lines: readonly JournalLine[] | undefined) =>
            (lines ?? [])
              .filter((line) => line.account === '1400')
              .reduce((sum, line) => sum + (line.side === 'debit' ? 1 : -1) * line.amountCents, 0)
          const bookedProgress = progress
            .filter((each) => each.booked)
            .map(
              (each) =>
                postingOfDocument(
                  'skr03',
                  invoice({ kind: 'progress_invoice', byRate: each.billed.byRate }) as never,
                  { cashAccounting: cash, bookedOn: '2026-09-15' },
                )?.lines,
            )
          const final = postingOfDocument(
            'skr03',
            invoice({
              byRate: [whole],
              deductions: progress.map((each) =>
                deduction(each.billed, each.received, each.number),
              ),
            }),
            {
              cashAccounting: cash,
              bookedOn: '2026-10-31',
              outsideJournal: progress.filter((each) => !each.booked).map((each) => each.number),
            },
          )
          const outsideBefore = progress
            .filter((each) => !each.booked)
            .reduce((sum, each) => sum + each.received.grossCents, 0)

          expect(
            [...bookedProgress, final?.lines].reduce((sum, lines) => sum + receivables(lines), 0),
          ).toBe(whole.grossCents - outsideBefore)
          expect(isBalanced(final?.lines ?? [])).toBe(true)
        },
      ),
    )
  })
})
