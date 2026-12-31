import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { DocumentKind } from '../model/document.js'
import type {
  DeductionContent,
  DocumentContent,
  IssuerContent,
  LineContent,
} from '../model/document-content.js'
import { cancellationOf, reminderCancellationOf } from './cancellation.js'
import { documentContent, numberedContent } from './document-content.js'
import { dunningClaimOf } from './dunning.js'
import { deductedPart } from './invoice.js'
import { missingDetails } from './mandatory-details.js'
import { RuleError } from '@opengewerk/platform-domain'
import { shippedRules } from './shipped.js'
import { type VatRate, vatRates } from './tax.js'

/**
 * The cancellation of #74. What has to hold is that it takes back exactly what
 * the invoice billed, to the cent, including what a cumulative invoice
 * deducted, and that it says which invoice it takes back.
 */

const rules = shippedRules

const issuer: IssuerContent = {
  name: 'Elektro Nord GmbH',
  street: 'Hafenstraße',
  houseNumber: '12',
  postalCode: '20457',
  city: 'Hamburg',
  country: 'DE',
  phone: null,
  email: null,
  website: null,
  taxNumber: '22/815/08154',
  vatId: null,
  iban: null,
  bic: null,
  bankName: null,
  registerCourt: null,
  registerNumber: null,
  managingDirectors: null,
  logo: null,
  paper: null,
}

function line(
  position: number,
  netCents: number,
  vatRate: VatRate = 'standard',
  quantityMilli = 1000,
): LineContent {
  return {
    kind: 'item',
    position,
    designation: `Position ${String(position)}`,
    description: null,
    quantityMilli,
    unit: 'piece',
    unitPriceCents: netCents,
    priceBase: 1,
    vatRate,
    netCents,
    durability: null,
  }
}

function invoice(
  lines: readonly LineContent[],
  deductions: readonly DeductionContent[] = [],
  kind: DocumentKind = 'final_invoice',
): DocumentContent {
  return documentContent(rules, {
    document: {
      kind,
      number: 'RE-2026-0042',
      documentDate: '2026-09-18',
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
      subject: 'Unterverteilung Werkstatt',
      introText: 'Vielen Dank für Ihren Auftrag.',
      closingText: 'Mit freundlichen Grüßen',
      taxTreatment: 'standard',
    },
    lines,
    issuer,
    recipient: {
      name: 'Familie Berg',
      street: 'Lindenweg',
      houseNumber: '3',
      postalCode: '22301',
      city: 'Hamburg',
      country: 'DE',
      isBusiness: false,
      email: null,
      vatId: null,
      buyerReference: null,
    },
    site: null,
    signature: null,
    cashAccounting: false,
    deductions,
    paymentTermDays: 14,
    instructions: [],
  })
}

/** What a progress invoice billed, as a final invoice deducts it. */
function billedBy(progress: DocumentContent, number: string): DeductionContent {
  return {
    number,
    documentDate: progress.documentDate,
    taxTreatment: progress.taxTreatment,
    billed: progress.billed,
    received: null,
    receivedOn: null,
    discounted: null,
  }
}

const today = { number: 'RE-2026-0050', documentDate: '2026-09-21', issuer } as const

describe('a cancellation', () => {
  it('turns every figure round and names the invoice it takes back', () => {
    const progress = invoice([line(1, 40_000)], [], 'progress_invoice')
    const original = invoice(
      [line(1, 100_000), line(2, 20_000, 'reduced')],
      [billedBy(progress, 'RE-2026-0041')],
    )
    const storno = cancellationOf(original, { ...today, issuer: { ...issuer, city: 'Lübeck' } })

    expect(storno).toMatchObject({
      kind: 'cancellation_invoice',
      number: 'RE-2026-0050',
      documentDate: '2026-09-21',
      corrects: { kind: 'final_invoice', number: 'RE-2026-0042', documentDate: '2026-09-18' },
      // The work it concerns stays that invoice's work.
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
      subject: 'Unterverteilung Werkstatt',
      introText: null,
      closingText: null,
    })
    expect(storno.issuer.city).toBe('Lübeck')
    expect(storno.recipient).toEqual(original.recipient)
    expect(storno.notes).toEqual(original.notes)

    expect(
      storno.lines.map((one) => [one.quantityMilli, one.unitPriceCents, one.netCents]),
    ).toEqual([
      [-1000, 100_000, -100_000],
      [-1000, 20_000, -20_000],
    ])
    expect(storno.totals.grossCents).toBe(-original.totals.grossCents)
    expect(storno.deductions[0]?.number).toBe('RE-2026-0041')
    expect(storno.deductions[0]?.billed.grossCents).toBe(-progress.billed.grossCents)
    expect(storno.billed.grossCents).toBe(-original.billed.grossCents)

    // The invoice asked to be paid by a day. The cancellation asks for nothing,
    // and it does not carry the invoice's due date along as if it did.
    expect(original.paymentTerm).toEqual({ days: 14, dueOn: '2026-10-02', cashDiscounts: [] })
    expect(storno.paymentTerm).toBeNull()
    // Nothing to transfer either: it gives back (#1466).
    const issued = numberedContent(original, 'RE-2026-0042', true)

    expect(issued.transfer?.reference).toBe('RE-2026-0042')
    expect(cancellationOf(issued, today).transfer).toBeNull()
  })

  it('gives back the cash discount granted on a progress invoice with it (#1226)', () => {
    const progress = invoice([line(1, 40_000)], [], 'progress_invoice')
    const discount = progress.billed.byRate[0]
    const discounted = {
      netCents: 800,
      taxCents: 152,
      grossCents: 952,
      byRate: discount ? [{ ...discount, netCents: 800, taxCents: 152, grossCents: 952 }] : [],
    }
    const deduction = {
      ...billedBy(progress, 'RE-2026-0041'),
      received: progress.billed,
      discounted,
    }
    const storno = cancellationOf(invoice([line(1, 100_000)], [deduction]), today)
    const back = storno.deductions[0]

    expect(back?.discounted?.grossCents).toBe(-952)
    expect(back?.discounted?.byRate[0]?.taxCents).toBe(-152)
    expect(back ? deductedPart(back).grossCents : null).toBe(-deductedPart(deduction).grossCents)
  })

  it('takes back exactly what was billed, whatever the invoice and its deductions', () => {
    const amount = fc.integer({ min: -2_000_000, max: 20_000_000 })
    const rate: fc.Arbitrary<VatRate> = fc.constantFrom(...vatRates)
    const lines = fc.array(fc.tuple(amount, rate), { minLength: 1, maxLength: 8 })

    fc.assert(
      fc.property(lines, lines, (earlier, later) => {
        const progress = invoice(
          earlier.map(([net, which], index) => line(index + 1, net, which)),
          [],
          'progress_invoice',
        )
        const original = invoice(
          later.map(([net, which], index) => line(index + 1, net, which)),
          [billedBy(progress, 'RE-2026-0001')],
        )
        const storno = cancellationOf(original, today)

        for (const pick of [
          (content: DocumentContent) => content.billed.netCents,
          (content: DocumentContent) => content.billed.taxCents,
          (content: DocumentContent) => content.billed.grossCents,
          (content: DocumentContent) => content.totals.grossCents,
          (content: DocumentContent) => content.lines.reduce((sum, one) => sum + one.netCents, 0),
        ]) {
          expect(pick(original) + pick(storno)).toBe(0)
        }

        for (const [index, entry] of original.billed.byRate.entries()) {
          expect(entry.taxCents + (storno.billed.byRate[index]?.taxCents ?? 0)).toBe(0)
        }
      }),
    )
  })

  it('is made out of an issued invoice and out of nothing else', () => {
    const quote = invoice([line(1, 1000)], [], 'quote')
    const draft = { ...invoice([line(1, 1000)]), number: null }
    const cancellation = cancellationOf(invoice([line(1, 1000)]), today)

    expect(() => cancellationOf(quote, today)).toThrow(RuleError)
    expect(() => cancellationOf(draft, today)).toThrow(RuleError)
    // A cancellation of a cancellation would bring back an invoice that is in
    // the books as cancelled.
    expect(() => cancellationOf(cancellation, today)).toThrow(RuleError)
  })
})

describe('the mandatory details of a cancellation', () => {
  it('ask for the invoice it takes back, and not for the time of the work', () => {
    const storno = cancellationOf(invoice([line(1, 100_000)]), today)

    expect(missingDetails(rules, storno)).toEqual([])

    const unnamed = { ...storno, corrects: null, serviceFrom: null, serviceUntil: null }

    expect(missingDetails(rules, unnamed).map((one) => one.detail)).toEqual(['corrected_invoice'])
  })
})

describe('the cancellation of a reminder (#1261)', () => {
  // The first Mahnung of the board "Mahnung stornieren": 14 days of interest
  // at 10,52 % on 1.142,00 € and the flat 40,00 € towards a business.
  function reminder(): DocumentContent {
    const dunning = {
      levelPosition: 2,
      levelName: '1. Mahnung',
      payUntil: '2026-10-16',
      invoices: [
        {
          number: 'RE-2026-0219',
          documentDate: '2026-09-05',
          dueOn: '2026-09-19',
          openCents: 114200,
          defaultSince: '2026-09-25',
          defaultBy: 'MA-2026-0004',
          interestDays: 14,
          basisPoints: 1052,
          interestCents: 461,
          flatSumCents: 4000,
        },
      ],
      feeCents: 0,
      interestCents: 461,
      flatSumCents: 4000,
      openCents: 118661,
    } as const satisfies DocumentContent['dunning']
    const claim = dunningClaimOf(dunning)
    const base = invoice([], [], 'dunning_notice')

    return {
      ...base,
      number: 'MA-2026-0007',
      documentDate: '2026-10-09',
      dunning,
      totals: { ...base.totals, ...claim },
      billed: claim,
    }
  }

  const later = { number: 'MA-2026-0009', documentDate: '2026-10-12', issuer } as const

  it('turns round what the reminder asked for on top and names the reminder', () => {
    const original = reminder()
    const cancellation = reminderCancellationOf(original, later)

    expect(cancellation.kind).toBe('dunning_cancellation')
    expect(cancellation.number).toBe('MA-2026-0009')
    expect(cancellation.corrects).toEqual({
      kind: 'dunning_notice',
      number: 'MA-2026-0007',
      documentDate: '2026-10-09',
    })
    expect(cancellation.billed).toEqual({
      netCents: -4461,
      taxCents: 0,
      grossCents: -4461,
      byRate: [],
    })
    expect(cancellation.totals.grossCents).toBe(-4461)
    expect(cancellation.dunning).toMatchObject({
      feeCents: 0,
      interestCents: -461,
      flatSumCents: -4000,
      openCents: -4461,
    })
    expect(cancellation.paymentTerm).toBeNull()

    // The reminder was paid by its number, for the invoice and what it asked for on top (#1466);
    // its cancellation asks for no money.
    const issued = numberedContent(original, 'MA-2026-0007', true)

    expect(issued.transfer).toEqual({ reference: 'MA-2026-0007', amountCents: 118661, code: true })
    expect(reminderCancellationOf(issued, later).transfer).toBeNull()
  })

  it('gives back nothing of what the invoices still asked for', () => {
    const [named] = reminderCancellationOf(reminder(), later).dunning?.invoices ?? []

    expect(named).toMatchObject({
      number: 'RE-2026-0219',
      openCents: 114200,
      interestCents: -461,
      flatSumCents: -4000,
    })
  })

  it('is made out of an issued reminder and out of nothing else', () => {
    expect(() => reminderCancellationOf(invoice([line(1, 1000)]), later)).toThrow(RuleError)
    expect(() => reminderCancellationOf({ ...reminder(), number: null }, later)).toThrow(RuleError)
    expect(() => reminderCancellationOf({ ...reminder(), dunning: null }, later)).toThrow(RuleError)
    // The cancellation of an invoice does not take a reminder either.
    expect(() => cancellationOf(reminder(), later)).toThrow(RuleError)
  })
})
