import type { IsoDate } from '@opengewerk/platform-domain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { accountFor, type AccountPurpose, accountPurposes, type Chart } from '../chart/chart.js'
import type { DocumentKind, TaxTreatment } from '../model/document.js'
import { type BilledAmount, type RateTotal } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import {
  type ByRateNet,
  vatAmountsOf,
  type VatBooking,
  type VatSource,
  withoutTaxOf,
} from '../vat-return/due.js'
import type { ReturnedTurnover } from '../vat-return/vat-return.js'
import { cashPosting, taxInGross } from './cash-posting.js'
import {
  type BookedDocumentKind,
  postingOfDocument,
  type PostedContent,
} from './document-posting.js'
import {
  isBalanced,
  journalEntryProblem,
  type JournalEntryDraft,
  reversalLines,
} from './journal.js'
import {
  allocationBookingOf,
  allocationPosting,
  cashDiscountPosting,
  combinedPosting,
  receiptPosting,
  refundPosting,
  splitOf,
} from './payment-posting.js'

/**
 * The books of a whole business, for any mix of what it does (#323,
 * Feature-Gliederung 4.8): invoices of every kind and taxation, progress
 * invoices with their final one, payments in parts, cash discounts, refunds,
 * reminders, the cash, and what of it is cancelled again. The tests beside
 * each posting look at one booking; here the sums over all of them have to be
 * the ones the documents and the payments add up to, worked out on their own
 * and not from the journal:
 *
 * - the trial balance: debit and credit over all accounts are the same,
 * - the tax on the accounts is the tax of the documents, due and not due yet,
 *   and fits the revenue it belongs to,
 * - the VAT return (#342) has the base of every tax that fell due, to the cent,
 * - receivables, bank and cash hold what is owed and what came in,
 * - a cancelled job leaves nothing on any account.
 */

const basisPoints: Readonly<Record<VatRate, number>> = { standard: 1900, reduced: 700, zero: 0 }

function rateOf(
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

function amountOf(byRate: readonly RateTotal[]): BilledAmount {
  const netCents = byRate.reduce((sum, each) => sum + each.netCents, 0)
  const taxCents = byRate.reduce((sum, each) => sum + each.taxCents, 0)

  return { netCents, taxCents, grossCents: netCents + taxCents, byRate }
}

/** An amount of a document without tax: net is gross, and no rate at all. */
function untaxed(netCents: number): BilledAmount {
  return { netCents, taxCents: 0, grossCents: netCents, byRate: [] }
}

function taxOf(amount: BilledAmount, rate: VatRate): number {
  return amount.byRate.find((each) => each.rate === rate)?.taxCents ?? 0
}

function document(
  kind: BookedDocumentKind,
  on: IsoDate,
  taxTreatment: TaxTreatment,
  billed: BilledAmount,
  rest: Partial<PostedContent> = {},
): PostedContent & { readonly kind: BookedDocumentKind } {
  return {
    kind,
    number: 'RE-0001',
    documentDate: on,
    serviceFrom: on,
    serviceUntil: on,
    supplyOn: null,
    taxTreatment,
    recipient: { name: 'Familie Berg', isBusiness: false, country: 'DE' } as never,
    totals: { ...billed, taxNote: null },
    deductions: [],
    dunning: null,
    ...rest,
  } as PostedContent & { readonly kind: BookedDocumentKind }
}

/** What the documents and payments of the business add up to, beside the journal. */
interface Owed {
  receivables: number
  bank: number
  cash: number
  transit: number
  /** Net of everything earned, by the account it goes on. */
  revenue: Map<AccountPurpose, number>
  /** Tax that is due, and tax that waits for a payment, by rate. */
  due: Map<VatRate, number>
  notDue: Map<VatRate, number>
  /** How often a tax was rounded to the cent, by rate. */
  rounded: Map<VatRate, number>
  /** Net of what belongs into a VAT return, by its group (#342). */
  returned: Map<ReturnedTurnover, number>
}

function nothingOwed(): Owed {
  return {
    receivables: 0,
    bank: 0,
    cash: 0,
    transit: 0,
    revenue: new Map(),
    due: new Map(),
    notDue: new Map(),
    rounded: new Map(),
    returned: new Map(),
  }
}

function grow<Key>(map: Map<Key, number>, key: Key, by: number): void {
  map.set(key, (map.get(key) ?? 0) + by)
}

const revenueOfRate: Readonly<Record<VatRate, AccountPurpose>> = {
  standard: 'revenue_standard',
  reduced: 'revenue_reduced',
  zero: 'revenue_zero',
}

const returnedAs: Readonly<Record<VatRate, ReturnedTurnover>> = {
  standard: 'turnover_standard',
  reduced: 'turnover_reduced',
  zero: 'turnover_zero',
}

function revenueOfTreatment(treatment: Exclude<TaxTreatment, 'standard'>): AccountPurpose {
  return treatment === 'small_business' ? 'revenue_small_business' : 'revenue_reverse_charge'
}

/** Debit less credit per purpose: an account may change its number with the year. */
class Ledger {
  readonly balance = new Map<AccountPurpose, number>()
  debit = 0
  credit = 0

  constructor(readonly chart: Chart) {}

  book(draft: JournalEntryDraft | null): void {
    if (draft === null) {
      return
    }

    expect(journalEntryProblem(this.chart, draft, new Set())).toBeNull()
    expect(isBalanced(draft.lines)).toBe(true)
    this.add(draft)
  }

  reverse(draft: JournalEntryDraft): void {
    this.add({ ...draft, lines: reversalLines(draft.lines) })
  }

  private add(draft: JournalEntryDraft): void {
    for (const line of draft.lines) {
      const purpose = accountPurposes.find((each) => {
        try {
          return accountFor(this.chart, each, draft.bookedOn).number === line.account
        } catch {
          return false
        }
      })

      if (purpose === undefined) {
        throw new Error(`No purpose has the account ${line.account}`)
      }

      grow(this.balance, purpose, line.side === 'debit' ? line.amountCents : -line.amountCents)
      this.debit += line.side === 'debit' ? line.amountCents : 0
      this.credit += line.side === 'credit' ? line.amountCents : 0
    }
  }

  on(purpose: AccountPurpose): number {
    return this.balance.get(purpose) ?? 0
  }

  /** The same read from the credit, where tax and revenue stand; nothing is 0, not -0. */
  owing(purpose: AccountPurpose): number {
    return 0 - this.on(purpose)
  }
}

/** The group of work the business owes no tax for, entered as a whole. */
function wholeAs(treatment: TaxTreatment): ReturnedTurnover {
  return treatment === 'small_business' ? 'small_business' : 'reverse_charge_supplier'
}

function negative(amount: BilledAmount): BilledAmount {
  return amountOf(
    amount.byRate.map((each) => ({
      ...each,
      netCents: -each.netCents,
      taxCents: -each.taxCents,
      grossCents: -each.grossCents,
    })),
  )
}

interface Job {
  readonly on: IsoDate
  readonly kind: 'final_invoice' | 'partial_invoice' | 'recurring_invoice'
  readonly taxTreatment: TaxTreatment
  readonly rates: readonly VatRate[]
  readonly nets: readonly number[]
  /** Progress invoices before it, each with the parts of it that came in, in percent. */
  readonly progress: readonly { readonly net: number; readonly paid: number }[]
  /** The parts of the invoice that come in, in thousandths of what is still open. */
  readonly payments: readonly number[]
  /** The last payment takes a cash discount, in basis points. */
  readonly discount: number
  /** What comes in on top without an invoice, and goes back in part. */
  readonly extra: number
  readonly refunded: number
  readonly cancelled: boolean
}

/**
 * Whether what is paid or granted on an invoice so far carries the tax of each
 * rate in its proportion, worked out here and not by what splits it: to less
 * than a cent, so that a share that comes out even is met exactly.
 */
function inProportion(billed: BilledAmount, parts: readonly BilledAmount[]): void {
  const settled = parts.reduce((sum, part) => sum + part.grossCents, 0)

  for (const { rate, taxCents } of billed.byRate) {
    const taken = parts
      .flatMap((part) => part.byRate)
      .filter((each) => each.rate === rate)
      .reduce((sum, each) => sum + each.taxCents, 0)

    expect(Math.abs(taken - (taxCents * settled) / billed.grossCents)).toBeLessThan(1)
  }
}

/** Books a job, and returns what it books with what it adds to what is owed. */
function bookedJob(chart: Chart, cashAccounting: boolean, job: Job) {
  const drafts: JournalEntryDraft[] = []
  const sources: (VatSource | null)[] = []
  const withoutTax: ByRateNet[] = []
  const owed = nothingOwed()
  const standard = job.taxTreatment === 'standard'
  const booked = { bookedOn: job.on, documentDate: job.on, text: 'Zahlung' }
  const book = (draft: JournalEntryDraft | null, source: VatSource | null = null) => {
    if (draft !== null) {
      drafts.push(draft)
      sources.push(source)
    }
  }
  const billedFor = (nets: readonly number[]): BilledAmount =>
    standard
      ? amountOf(job.rates.map((rate, index) => rateOf(rate, nets[index] ?? 1)))
      : untaxed(nets.slice(0, job.rates.length).reduce((sum, net) => sum + net, 0))

  // What came in on an invoice: the money, and the tax it makes due.
  const pay = (
    kind: DocumentKind,
    billed: BilledAmount,
    others: readonly BilledAmount[],
    cents: number,
  ): BilledAmount => {
    const split = splitOf(billed, others, cents)

    inProportion(billed, [...others, split])

    const withPayment = cashAccounting || kind === 'progress_invoice'
    const booking = allocationBookingOf({
      kind,
      taxTreatment: job.taxTreatment,
      booked: true,
      cashAccounting,
    })

    book(receiptPosting(chart, { ...booked, amountCents: cents }))
    book(
      allocationPosting(chart, {
        ...booked,
        booking,
        taxTreatment: job.taxTreatment,
        split,
      }),
      {
        kind: 'allocation',
        booking,
        progress: kind === 'progress_invoice',
        candidates: [split],
      },
    )

    if (booking === 'tax') {
      withoutTax.push(withoutTaxOf(split, null))
    }
    owed.bank += cents
    owed.receivables -= cents

    if (standard && withPayment) {
      for (const each of split.byRate) {
        grow(owed.due, each.rate, each.taxCents)
        grow(owed.notDue, each.rate, -each.taxCents)
        grow(owed.returned, returnedAs[each.rate], each.netCents)
      }
    }

    return split
  }

  // The progress invoices, each on one rate, with their payments before the work.
  const progress = (standard ? job.progress : []).map((each, index) => {
    const billed = amountOf([rateOf(job.rates[0] ?? 'standard', each.net)])
    const paid = Math.floor((billed.grossCents * each.paid) / 100)

    const invoice = document('progress_invoice', job.on, 'standard', billed, {
      number: `AR-${String(index + 1)}`,
    })

    book(postingOfDocument(chart, invoice, { cashAccounting, bookedOn: job.on }), {
      kind: 'document',
      document: invoice,
      cashAccounting,
      outsideJournal: [],
      late: [],
    })
    owed.receivables += billed.grossCents

    for (const rate of billed.byRate) {
      grow(owed.notDue, rate.rate, rate.taxCents)
      grow(owed.revenue, revenueOfRate[rate.rate], rate.netCents)
      grow(owed.rounded, rate.rate, 1)
    }

    const received = paid > 0 ? pay('progress_invoice', billed, [], paid) : null

    return { number: `AR-${String(index + 1)}`, billed, received }
  })

  // The invoice over the whole of the work, of which the progress invoices go off.
  const rest = billedFor(job.nets)
  const whole = standard
    ? amountOf(
        rest.byRate.map((entry, index) => {
          const before = index === 0 ? progress : []

          return rateOf(
            entry.rate,
            before.reduce((sum, each) => sum + each.billed.netCents, entry.netCents),
            before.reduce((sum, each) => sum + each.billed.taxCents, entry.taxCents),
          )
        }),
      )
    : rest
  const kind = progress.length > 0 ? 'final_invoice' : job.kind

  const invoice = document(kind, job.on, job.taxTreatment, whole, {
    deductions: progress.map((each) => ({
      number: each.number,
      documentDate: job.on,
      taxTreatment: 'standard',
      billed: each.billed,
      received: each.received,
      receivedOn: each.received === null ? null : job.on,
      discounted: null,
    })) as never,
  })

  book(postingOfDocument(chart, invoice, { cashAccounting, bookedOn: job.on }), {
    kind: 'document',
    document: invoice,
    cashAccounting,
    outsideJournal: [],
    late: [],
  })
  owed.receivables += rest.grossCents

  if (standard) {
    for (const entry of rest.byRate) {
      grow(owed.revenue, revenueOfRate[entry.rate], entry.netCents)
      grow(cashAccounting ? owed.notDue : owed.due, entry.rate, entry.taxCents)
      grow(owed.rounded, entry.rate, 1)

      if (!cashAccounting) {
        grow(owed.returned, returnedAs[entry.rate], entry.netCents)
      }
    }

    // With the work, all tax of the progress invoices is due under accrual accounting.
    if (!cashAccounting) {
      for (const each of progress) {
        for (const rate of each.billed.byRate) {
          const open =
            rate.taxCents - (each.received === null ? 0 : taxOf(each.received, rate.rate))

          grow(owed.due, rate.rate, open)
          grow(owed.notDue, rate.rate, -open)
          grow(
            owed.returned,
            returnedAs[rate.rate],
            rate.netCents - (each.received?.byRate[0]?.netCents ?? 0),
          )
        }
      }
    }
  } else {
    grow(owed.revenue, revenueOfTreatment(job.taxTreatment as never), rest.netCents)
    grow(owed.returned, wholeAs(job.taxTreatment), rest.netCents)
  }

  // Its payments, against what is left of it without the progress invoices.
  const splits: BilledAmount[] = []
  const openNow = () => rest.grossCents - splits.reduce((sum, split) => sum + split.grossCents, 0)

  for (const [index, part] of job.payments.entries()) {
    const cents = Math.floor((openNow() * part) / 1000)
    const granted =
      index === job.payments.length - 1 && part === 1000
        ? Math.floor((cents * job.discount) / 10_000)
        : 0

    if (cents - granted <= 0) {
      continue
    }

    splits.push(pay(kind, rest, splits, cents - granted))

    if (granted > 0) {
      const discount = splitOf(rest, splits, granted)

      splits.push(discount)
      inProportion(rest, splits)
      book(
        combinedPosting(
          null,
          cashDiscountPosting(chart, {
            ...booked,
            invoiceBooked: true,
            cashAccounting,
            taxTreatment: job.taxTreatment,
            split: discount,
          }),
        ),
        {
          kind: 'allocation',
          booking: allocationBookingOf({
            kind,
            taxTreatment: job.taxTreatment,
            booked: true,
            cashAccounting,
          }),
          progress: false,
          candidates: [negative(discount)],
        },
      )
      owed.receivables -= granted

      if (standard) {
        for (const entry of discount.byRate) {
          grow(owed.revenue, revenueOfRate[entry.rate], -entry.netCents)
          grow(cashAccounting ? owed.notDue : owed.due, entry.rate, -entry.taxCents)
          grow(owed.rounded, entry.rate, 2)

          if (!cashAccounting) {
            grow(owed.returned, returnedAs[entry.rate], -entry.netCents)
          }
        }
      } else {
        grow(owed.revenue, revenueOfTreatment(job.taxTreatment as never), -granted)
        grow(owed.returned, wholeAs(job.taxTreatment), -granted)
      }
    }
  }

  // Money no invoice takes is the credit of the customer, until it goes back.
  if (job.extra > 0) {
    book(receiptPosting(chart, { ...booked, amountCents: job.extra }))
    owed.bank += job.extra
    owed.receivables -= job.extra

    const back = Math.floor((job.extra * job.refunded) / 100)

    if (back > 0) {
      book(refundPosting(chart, { ...booked, amountCents: back }))
      owed.bank -= back
      owed.receivables += back
    }
  }

  return { drafts, sources, withoutTax, owed }
}

const days = fc
  .record({
    year: fc.constantFrom(2024, 2025, 2026),
    month: fc.integer({ min: 1, max: 12 }),
    day: fc.integer({ min: 1, max: 28 }),
  })
  .map(
    ({ year, month, day }) =>
      `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` as IsoDate,
  )

const cents = fc.integer({ min: 1, max: 5_000_000 })

const jobs: fc.Arbitrary<Job> = fc.record({
  on: days,
  kind: fc.constantFrom('final_invoice', 'partial_invoice', 'recurring_invoice'),
  taxTreatment: fc.constantFrom('standard', 'standard', 'small_business', 'reverse_charge'),
  rates: fc.subarray(['standard', 'reduced', 'zero'] as const, { minLength: 1 }),
  nets: fc.array(cents, { minLength: 3, maxLength: 3 }),
  progress: fc.array(fc.record({ net: cents, paid: fc.integer({ min: 0, max: 100 }) }), {
    maxLength: 3,
  }),
  payments: fc.array(fc.constantFrom(1, 250, 333, 500, 1000), { maxLength: 4 }),
  discount: fc.constantFrom(0, 200, 300),
  extra: fc.constantFrom(0, 0, 1, 4711),
  refunded: fc.integer({ min: 0, max: 100 }),
  cancelled: fc.boolean(),
})

const reminders = fc.record({
  on: days,
  feeCents: fc.integer({ min: 0, max: 500 }),
  interestCents: fc.integer({ min: 0, max: 50_000 }),
  flatSumCents: fc.constantFrom(0, 4000),
})

const cashLines = fc.record({
  on: days,
  amountCents: cents,
  posting: fc.constantFrom(
    { kind: 'receipt', tax: 'standard', basisPoints: 1900 },
    { kind: 'receipt', tax: 'reduced', basisPoints: 700 },
    { kind: 'receipt', tax: 'small_business', basisPoints: 0 },
    { kind: 'receipt', tax: 'tax_free', basisPoints: 0 },
    { kind: 'contribution' },
    { kind: 'withdrawal' },
    { kind: 'from_bank' },
    { kind: 'to_bank' },
  ) as fc.Arbitrary<Parameters<typeof cashPosting>[1]['posting']>,
})

const business = fc.record({
  chart: fc.constantFrom<Chart>('skr03', 'skr04'),
  cashAccounting: fc.boolean(),
  jobs: fc.array(jobs, { maxLength: 8 }),
  reminders: fc.array(reminders, { maxLength: 3 }),
  cash: fc.array(cashLines, { maxLength: 8 }),
})

type Business = typeof business extends fc.Arbitrary<infer Value> ? Value : never

function booksOf({ chart, cashAccounting, jobs, reminders, cash }: Business) {
  const ledger = new Ledger(chart)
  const owed = nothingOwed()
  const bookings: VatBooking[] = []
  const withoutTax: ByRateNet[] = []
  const merge = (from: Owed) => {
    owed.receivables += from.receivables
    owed.bank += from.bank

    for (const which of ['revenue', 'due', 'notDue', 'rounded', 'returned'] as const) {
      for (const [key, value] of from[which] as Map<never, number>) {
        grow(owed[which] as Map<never, number>, key, value)
      }
    }
  }

  for (const job of jobs) {
    const booked = bookedJob(chart, cashAccounting, job)

    for (const [index, draft] of booked.drafts.entries()) {
      ledger.book(draft)
      bookings.push({ ...draft, source: booked.sources[index] ?? null, reversal: false })
    }

    withoutTax.push(...booked.withoutTax)

    if (job.cancelled) {
      for (const [index, draft] of booked.drafts.entries()) {
        ledger.reverse(draft)
        bookings.push({
          ...draft,
          lines: reversalLines(draft.lines),
          source: booked.sources[index] ?? null,
          reversal: true,
        })
      }

      withoutTax.push(
        ...booked.withoutTax.map((part) =>
          Object.fromEntries(Object.entries(part).map(([rate, cents]) => [rate, -cents])),
        ),
      )
    } else {
      merge(booked.owed)
    }
  }

  for (const reminder of reminders) {
    const { on, ...claim } = reminder
    const sum = claim.feeCents + claim.interestCents + claim.flatSumCents

    const notice = document('dunning_notice', on, 'standard', untaxed(0), {
      dunning: claim as never,
    })
    const draft = postingOfDocument(chart, notice, { cashAccounting, bookedOn: on })

    ledger.book(draft)

    if (draft !== null) {
      bookings.push({
        ...draft,
        source: {
          kind: 'document',
          document: notice,
          cashAccounting,
          outsideJournal: [],
          late: [],
        },
        reversal: false,
      })
    }

    owed.receivables += sum
    grow(owed.revenue, 'interest_income', sum)
  }

  for (const [index, line] of cash.entries()) {
    const { posting, on, amountCents } = line

    const draft = cashPosting(chart, { posting, bookedOn: on, on, number: index + 1, amountCents })

    ledger.book(draft)
    bookings.push({ ...draft, source: null, reversal: false })
    owed.cash +=
      posting.kind === 'withdrawal' || posting.kind === 'to_bank' ? -amountCents : amountCents

    if (posting.kind === 'from_bank' || posting.kind === 'to_bank') {
      owed.transit += posting.kind === 'to_bank' ? amountCents : -amountCents
    }

    if (posting.kind === 'receipt') {
      if (posting.tax === 'standard' || posting.tax === 'reduced') {
        const tax = taxInGross(amountCents, posting.basisPoints)

        // To the nearest cent of what the rate makes of the gross.
        expect(
          Math.abs(tax - (amountCents * posting.basisPoints) / (10_000 + posting.basisPoints)),
        ).toBeLessThanOrEqual(0.5)
        grow(owed.due, posting.tax, tax)
        grow(owed.revenue, revenueOfRate[posting.tax], amountCents - tax)
        grow(owed.returned, returnedAs[posting.tax], amountCents - tax)
        // Worked out of the gross, the net is off by up to half a cent as well.
        grow(owed.rounded, posting.tax, 2)
      } else {
        grow(
          owed.revenue,
          posting.tax === 'small_business' ? 'revenue_small_business' : 'revenue_tax_free',
          amountCents,
        )

        if (posting.tax === 'small_business') {
          grow(owed.returned, 'small_business', amountCents)
        }
      }
    }
  }

  const returned = vatAmountsOf(
    chart,
    { standard: basisPoints.standard, reduced: basisPoints.reduced },
    bookings,
    withoutTax,
    0,
  )

  return { ledger, owed, returned }
}

describe('the books of a whole business, for anything it does (#323)', () => {
  const runs = { numRuns: 300 }

  it('hold the same in debit and credit over all accounts', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger } = booksOf(each)

        expect(ledger.debit).toBe(ledger.credit)
        expect([...ledger.balance.values()].reduce((sum, value) => sum + value, 0)).toBe(0)
      }),
      runs,
    )
  })

  it('hold the tax of the documents, due and not due yet, rate by rate', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger, owed } = booksOf(each)

        for (const rate of ['standard', 'reduced'] as const) {
          expect(ledger.owing(`output_vat_${rate}`)).toBe(owed.due.get(rate) ?? 0)
          expect(ledger.owing(`output_vat_not_due_${rate}`)).toBe(owed.notDue.get(rate) ?? 0)
        }

        // Under accrual accounting no finished job leaves tax that waits.
        if (!each.cashAccounting) {
          expect([...owed.notDue.values()].every((value) => value === 0)).toBe(true)
        }
      }),
      runs,
    )
  })

  it('hold no tax that waits for a payment once every invoice is paid, not a cent of rounding', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger } = booksOf({
          ...each,
          cashAccounting: true,
          jobs: each.jobs.map((job) => ({
            ...job,
            progress: job.progress.map((step) => ({ ...step, paid: 100 })),
            payments: [...job.payments, 1000],
          })),
        })

        expect(ledger.owing('output_vat_not_due_standard')).toBe(0)
        expect(ledger.owing('output_vat_not_due_reduced')).toBe(0)
      }),
      runs,
    )
  })

  it('hold a tax that fits the revenue it belongs to, but for the cents of rounding', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger, owed } = booksOf(each)

        for (const rate of ['standard', 'reduced'] as const) {
          const tax =
            ledger.owing(`output_vat_${rate}`) + ledger.owing(`output_vat_not_due_${rate}`)
          const expected = (ledger.owing(revenueOfRate[rate]) * basisPoints[rate]) / 10_000

          expect(Math.abs(tax - expected)).toBeLessThanOrEqual(
            (owed.rounded.get(rate) ?? 0) * 0.5 + 1e-6,
          )
        }
      }),
      runs,
    )
  })

  it('hold the revenue on the account of its taxation', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger, owed } = booksOf(each)

        for (const purpose of accountPurposes) {
          if (purpose.startsWith('revenue_') || purpose === 'interest_income') {
            expect([purpose, ledger.owing(purpose)]).toEqual([
              purpose,
              owed.revenue.get(purpose) ?? 0,
            ])
          }
        }
      }),
      runs,
    )
  })

  it('give the VAT return the base of every tax that fell due, to the cent (#342)', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger, owed, returned } = booksOf(each)
        const nonZero = (map: Iterable<readonly [string, number]>) =>
          Object.fromEntries([...map].filter(([, value]) => value !== 0))

        expect(nonZero(Object.entries(returned.turnover))).toEqual(nonZero(owed.returned))
        expect(returned.outputTaxCents).toBe(
          ledger.owing('output_vat_standard') + ledger.owing('output_vat_reduced'),
        )
        expect(returned.unplaced.tax_free ?? 0).toBe(owed.revenue.get('revenue_tax_free') ?? 0)
      }),
      runs,
    )
  })

  it('hold on receivables what is still owed, and on bank, cash and transit what came in', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger, owed } = booksOf(each)

        expect({
          receivables: ledger.on('receivables'),
          bank: ledger.on('bank'),
          cash: ledger.on('cash'),
          transit: ledger.on('transit'),
        }).toEqual({
          receivables: owed.receivables,
          bank: owed.bank,
          cash: owed.cash,
          transit: owed.transit,
        })
      }),
      runs,
    )
  })

  it('hold nothing of what was cancelled', () => {
    fc.assert(
      fc.property(business, (each) => {
        const { ledger } = booksOf({
          ...each,
          jobs: each.jobs.map((job) => ({ ...job, cancelled: true })),
          reminders: [],
          cash: [],
        })

        expect([...ledger.balance.values()].filter((value) => value !== 0)).toEqual([])
      }),
      runs,
    )
  })
})
