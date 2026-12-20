import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { type Chart, charts, type TaxGroup, taxGroupOf, taxGroups } from '../chart/chart.js'
import type { DocumentKind, TaxTreatment } from '../model/document.js'
import type { BilledAmount } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { cashPosting } from './cash-posting.js'
import {
  bookedDocumentKinds,
  type BookedDocumentKind,
  postingOfDocument,
  type PostedContent,
} from './document-posting.js'
import type { JournalEntryDraft } from './journal.js'
import {
  allocationBookingOf,
  allocationPosting,
  cashDiscountPosting,
  receiptPosting,
  splitOf,
} from './payment-posting.js'
import data from './reference-cases.json' with { type: 'json' }

/**
 * The bookings against cases of others (#323, Feature-Gliederung 4.8): what
 * a handbook, a trade paper or the law says stands on the accounts in the
 * end. The cases are data with their source, as the rule packages carry
 * theirs (`reference-cases.json`), and go through the same functions an
 * issued document and a payment go through.
 */

interface Step {
  readonly on: string
  readonly document?: string
  readonly taxTreatment?: string
  readonly netCents?: number
  readonly rates?: readonly {
    readonly rate: string
    readonly netCents: number
    readonly taxCents: number
  }[]
  /** The steps of the progress invoices this one takes off. */
  readonly takesOff?: readonly number[]
  readonly reminder?: {
    readonly feeCents: number
    readonly interestCents: number
    readonly flatSumCents: number
  }
  /** The step of the document a payment pays. */
  readonly pays?: number
  readonly amountCents?: number
  readonly discountCents?: number
  readonly cash?: string
  readonly tax?: string
}

interface ReferenceCase {
  readonly key: string
  readonly title: string
  readonly source: { readonly kind: string; readonly title: string; readonly url: string }
  readonly cashAccounting: boolean
  readonly steps: readonly Step[]
  readonly balances: Readonly<Record<Chart, Readonly<Record<string, number>>>>
  readonly booksOn?: Readonly<Record<Chart, Readonly<Record<string, string>>>> & {
    readonly reason: string
  }
}

const cases = data.cases as unknown as readonly ReferenceCase[]

interface Issued {
  readonly kind: DocumentKind
  readonly taxTreatment: TaxTreatment
  readonly number: string
  readonly on: IsoDate
  /** The whole of the document, and what is left of it without the progress invoices. */
  readonly whole: BilledAmount
  readonly own: BilledAmount
  readonly splits: BilledAmount[]
}

function billed(step: Step): BilledAmount {
  const byRate = (step.rates ?? []).map(({ rate, netCents, taxCents }) => ({
    rate: rate as VatRate,
    basisPoints: rate === 'standard' ? 1900 : rate === 'reduced' ? 700 : 0,
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
  }))
  const netCents = byRate.reduce((sum, each) => sum + each.netCents, step.netCents ?? 0)
  const taxCents = byRate.reduce((sum, each) => sum + each.taxCents, 0)

  return { netCents, taxCents, grossCents: netCents + taxCents, byRate }
}

function less(whole: BilledAmount, parts: readonly BilledAmount[]): BilledAmount {
  return parts.reduce((left, part) => {
    const byRate = left.byRate.map((each) => {
      const taken = part.byRate.find((one) => one.rate === each.rate)

      return {
        ...each,
        netCents: each.netCents - (taken?.netCents ?? 0),
        taxCents: each.taxCents - (taken?.taxCents ?? 0),
        grossCents: each.grossCents - (taken?.grossCents ?? 0),
      }
    })

    return {
      netCents: left.netCents - part.netCents,
      taxCents: left.taxCents - part.taxCents,
      grossCents: left.grossCents - part.grossCents,
      byRate,
    }
  }, whole)
}

/** The balance of every account a case books on: debit above nothing, credit below. */
function balancesOf(chart: Chart, reference: ReferenceCase): ReadonlyMap<string, number> {
  const { cashAccounting } = reference
  const balances = new Map<string, number>()
  const issued = new Map<number, Issued>()
  const book = (draft: JournalEntryDraft | null) => {
    for (const line of draft?.lines ?? []) {
      balances.set(
        line.account,
        (balances.get(line.account) ?? 0) +
          (line.side === 'debit' ? line.amountCents : -line.amountCents),
      )
    }
  }

  for (const [index, step] of reference.steps.entries()) {
    const on = step.on as IsoDate

    if (step.document !== undefined || step.reminder !== undefined) {
      const kind = (step.document ?? 'dunning_notice') as BookedDocumentKind
      const taxTreatment = (step.taxTreatment ?? 'standard') as TaxTreatment
      const taken = (step.takesOff ?? []).map((each) => issued.get(each) as Issued)
      const whole = billed(step)
      const claim =
        step.reminder === undefined
          ? 0
          : step.reminder.feeCents + step.reminder.interestCents + step.reminder.flatSumCents
      const own =
        step.reminder === undefined
          ? less(
              whole,
              taken.map((each) => each.whole),
            )
          : { netCents: claim, taxCents: 0, grossCents: claim, byRate: [] }

      issued.set(index, {
        kind,
        taxTreatment,
        number: `R-${String(index)}`,
        on,
        whole,
        own,
        splits: [],
      })
      book(
        postingOfDocument(
          chart,
          {
            kind,
            number: `R-${String(index)}`,
            documentDate: on,
            serviceFrom: on,
            serviceUntil: on,
            supplyOn: null,
            taxTreatment,
            recipient: { name: 'Kunde', isBusiness: true, country: 'DE' },
            totals: { ...whole, taxNote: null },
            deductions: taken.map((each) => ({
              number: each.number,
              documentDate: each.on,
              taxTreatment: 'standard',
              billed: each.whole,
              received: each.splits[0] ?? null,
              receivedOn: each.on,
              discounted: null,
            })),
            dunning: step.reminder ?? null,
          } as unknown as PostedContent & { readonly kind: BookedDocumentKind },
          { cashAccounting, bookedOn: on },
        ),
      )
    } else if (step.pays !== undefined) {
      const paid = issued.get(step.pays) as Issued
      const booked = { bookedOn: on, documentDate: on, text: 'Zahlung' }
      const split = splitOf(paid.own, paid.splits, step.amountCents ?? 0)

      paid.splits.push(split)
      book(receiptPosting(chart, { ...booked, amountCents: step.amountCents ?? 0 }))
      book(
        allocationPosting(chart, {
          ...booked,
          booking: allocationBookingOf({
            kind: paid.kind,
            taxTreatment: paid.taxTreatment,
            booked: true,
            cashAccounting,
          }),
          taxTreatment: paid.taxTreatment,
          split,
        }),
      )

      if (step.discountCents !== undefined) {
        const discount = splitOf(paid.own, paid.splits, step.discountCents)

        paid.splits.push(discount)
        book(
          cashDiscountPosting(chart, {
            ...booked,
            invoiceBooked: true,
            cashAccounting,
            taxTreatment: paid.taxTreatment,
            split: discount,
          }),
        )
      }
    } else {
      book(
        cashPosting(chart, {
          posting: {
            kind: step.cash,
            tax: step.tax,
            basisPoints: step.tax === 'standard' ? 1900 : step.tax === 'reduced' ? 700 : 0,
          } as Parameters<typeof cashPosting>[1]['posting'],
          bookedOn: on,
          on,
          number: index + 1,
          amountCents: step.amountCents ?? 0,
        }),
      )
    }
  }

  return balances
}

/** What the source says, with the accounts OpenGewerk books together put together. */
function expectedOf(chart: Chart, reference: ReferenceCase): ReadonlyMap<string, number> {
  const expected = new Map<string, number>()

  for (const [account, cents] of Object.entries(reference.balances[chart])) {
    const on = reference.booksOn?.[chart][account] ?? account

    expected.set(on, (expected.get(on) ?? 0) + cents)
  }

  return expected
}

describe('the bookings against reference cases (#323)', () => {
  for (const reference of cases) {
    it.each(charts)(`${reference.key}: ${reference.title}, %s`, (chart) => {
      const balances = balancesOf(chart, reference)

      for (const [account, cents] of expectedOf(chart, reference)) {
        expect([account, balances.get(account) ?? 0]).toEqual([account, cents])
      }
    })
  }

  it('name a source each, and say whether its amounts are the ones of the source', () => {
    for (const { key, source, title } of cases) {
      expect(source.url, key).toMatch(/^https:\/\/[^\s]+$/)
      expect(source.title.length, key).toBeGreaterThan(10)
      expect(title.length, key).toBeGreaterThan(10)
      expect(['worked', 'rule'], key).toContain(source.kind)
    }

    expect(new Set(cases.map((each) => each.key)).size).toBe(cases.length)
  })

  it('say why, wherever OpenGewerk books on another account than the source', () => {
    for (const { key, booksOn } of cases) {
      if (booksOn !== undefined) {
        expect(booksOn.reason.length, key).toBeGreaterThan(40)
      }
    }
  })

  it('hold one at least for every kind of document that books, and for every tax group', () => {
    const steps = cases.flatMap((each) => each.steps)
    const kinds = new Set(
      steps.map((step) => (step.reminder === undefined ? step.document : 'dunning_notice')),
    )
    const groups = new Set<TaxGroup>(
      steps.flatMap((step) => [
        ...(step.document !== undefined && step.taxTreatment !== undefined
          ? [taxGroupOf('standard', step.taxTreatment as TaxTreatment)]
          : []),
        ...(step.rates ?? []).map(({ rate }) => taxGroupOf(rate as VatRate, 'standard')),
        ...(step.tax === 'tax_free' ? (['tax_free'] as const) : []),
      ]),
    )

    expect(bookedDocumentKinds.filter((kind) => !kinds.has(kind))).toEqual([])
    expect(taxGroups.filter((group) => !groups.has(group))).toEqual([])
  })
})
