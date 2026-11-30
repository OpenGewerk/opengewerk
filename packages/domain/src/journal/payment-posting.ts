import type { IsoDate } from '@opengewerk/platform-domain'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import type { DocumentKind, TaxTreatment } from '../model/document.js'
import { type BilledAmount, receivedShare } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { type JournalEntryDraft, type JournalLine, journalTextLength } from './journal.js'

/**
 * How the payments of #327 book into the journal of #321.
 *
 * The money that comes in books on its own, bank to receivables, for the
 * whole amount: what no invoice takes stays on receivables as the customer's
 * credit (decided by Moritz on 30.11.2026), as a debtor in credit does at
 * DATEV. Each allocation to an invoice then books what the invoice still
 * needs from it, which is often nothing: an invoice under accrual accounting
 * booked its tax with the work. A refund books receivables to bank.
 *
 * Every booking here is one of its own, so that reversing a payment reverses
 * each of them exactly.
 */

/**
 * The part of an invoice an allocation pays, net and tax by rate, so that
 * the parts of one invoice add up to what it billed once it is paid in full:
 * what all its allocations then pay (`receivedShare` of the sum), less what
 * the others already pay. Worked out once, when the allocation is made, and
 * kept with it.
 */
export function splitOf(
  billed: BilledAmount,
  others: readonly BilledAmount[],
  amountCents: number,
): BilledAmount {
  const before = others.reduce((sum, other) => sum + other.grossCents, 0)
  const after = before + amountCents
  const target = after >= billed.grossCents ? billed : receivedShare(billed, after)
  const ofRate = (amount: BilledAmount, rate: VatRate) =>
    amount.byRate.find((entry) => entry.rate === rate)

  const byRate = target.byRate.map((entry) => {
    const taken = others.reduce(
      (sum, other) => {
        const found = ofRate(other, entry.rate)

        return {
          net: sum.net + (found?.netCents ?? 0),
          tax: sum.tax + (found?.taxCents ?? 0),
          gross: sum.gross + (found?.grossCents ?? 0),
        }
      },
      { net: 0, tax: 0, gross: 0 },
    )

    return {
      ...entry,
      netCents: entry.netCents - taken.net,
      taxCents: entry.taxCents - taken.tax,
      grossCents: entry.grossCents - taken.gross,
    }
  })
  const takenNet = others.reduce((sum, other) => sum + other.netCents, 0)
  const takenTax = others.reduce((sum, other) => sum + other.taxCents, 0)

  return {
    netCents: target.netCents - takenNet,
    taxCents: target.taxCents - takenTax,
    grossCents: amountCents,
    byRate,
  }
}

/**
 * What an allocation books (#327):
 *
 * - `tax`: the invoice booked its tax on the account for tax not due yet,
 *   which a payment makes due. So does every invoice under cash accounting,
 *   and a progress invoice either way, which asks for money before the work
 *   (section 13 (1) no. 1 a sentence 4 UStG). The share of the tax this
 *   allocation pays moves to the tax that is due.
 * - `revenue`: the invoice has no booking, issued before the business chose
 *   its chart. Under cash accounting and for a progress invoice the revenue
 *   arises with the payment, so it books here: from receivables, where the
 *   money came in, to revenue and the tax that is due. The final invoice that
 *   takes such a progress invoice off does not book that part again (#322).
 * - `none`: nothing to book. The invoice booked its revenue and its tax with
 *   the work, or, issued before the chart under accrual accounting, its
 *   receivable comes with the opening of the books (#324): the money stays
 *   on receivables against it. So does an invoice without tax.
 */
export const allocationBookings = ['tax', 'revenue', 'none'] as const

export type AllocationBooking = (typeof allocationBookings)[number]

export function allocationBookingOf(document: {
  readonly kind: DocumentKind
  readonly taxTreatment: TaxTreatment
  /** Whether the invoice has a booking in the journal. */
  readonly booked: boolean
  /** Whether the business was taxed on what it received on the day of the work. */
  readonly cashAccounting: boolean
}): AllocationBooking {
  const withPayment = document.cashAccounting || document.kind === 'progress_invoice'

  if (!document.booked) {
    return withPayment ? 'revenue' : 'none'
  }

  return withPayment && document.taxTreatment === 'standard' ? 'tax' : 'none'
}

const revenueOf: Readonly<Record<VatRate, AccountPurpose>> = {
  standard: 'revenue_standard',
  reduced: 'revenue_reduced',
  zero: 'revenue_zero',
}

const dueVatOf: Readonly<Record<VatRate, AccountPurpose | null>> = {
  standard: 'output_vat_standard',
  reduced: 'output_vat_reduced',
  zero: null,
}

const notDueVatOf: Readonly<Record<VatRate, AccountPurpose | null>> = {
  standard: 'output_vat_not_due_standard',
  reduced: 'output_vat_not_due_reduced',
  zero: null,
}

/**
 * A text for a booking of a payment: never a name, since a booking is never
 * changed or removed and a name would outlast the erasure of the customer.
 * Without control characters, which would make the booking refused, and not
 * longer than the journal takes.
 */
export function paymentBookingText(text: string): string {
  return [...text.replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, journalTextLength).join('').trim()
}

/** Debit less credit per account, turned into lines; null when nothing is left. */
function linesOf(balance: ReadonlyMap<string, number>): JournalLine[] | null {
  const lines: JournalLine[] = [...balance.entries()]
    .filter(([, cents]) => cents !== 0)
    .map(([number, cents]) => ({
      account: number,
      side: cents > 0 ? 'debit' : 'credit',
      amountCents: Math.abs(cents),
      taxKey: null,
    }))

  return lines.length === 0 ? null : lines
}

interface Booked {
  readonly bookedOn: IsoDate
  readonly documentDate: IsoDate
  readonly text: string
}

function draft(booked: Booked, lines: JournalLine[] | null): JournalEntryDraft | null {
  return lines === null
    ? null
    : {
        kind: 'regular',
        bookedOn: booked.bookedOn,
        documentDate: booked.documentDate,
        text: paymentBookingText(booked.text),
        lines,
      }
}

/** The money coming in, on the account it came in on, against receivables. */
export function receiptPosting(
  chart: Chart,
  booked: Booked & { readonly amountCents: number },
): JournalEntryDraft {
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, booked.bookedOn).number
  const balance = new Map<string, number>([
    [account('bank'), booked.amountCents],
    [account('receivables'), -booked.amountCents],
  ])

  return draft(booked, linesOf(balance)) as JournalEntryDraft
}

/** A refund of a credit: receivables against the account it goes out of. */
export function refundPosting(
  chart: Chart,
  booked: Booked & { readonly amountCents: number },
): JournalEntryDraft {
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, booked.bookedOn).number
  const balance = new Map<string, number>([
    [account('receivables'), booked.amountCents],
    [account('bank'), -booked.amountCents],
  ])

  return draft(booked, linesOf(balance)) as JournalEntryDraft
}

/**
 * What an allocation to an invoice books, by `allocationBookingOf`, or null
 * when it books nothing.
 */
export function allocationPosting(
  chart: Chart,
  booked: Booked & {
    readonly booking: AllocationBooking
    readonly taxTreatment: TaxTreatment
    readonly split: BilledAmount
  },
): JournalEntryDraft | null {
  if (booked.booking === 'none') {
    return null
  }

  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, booked.bookedOn).number
  const balance = new Map<string, number>()
  const add = (number: string, cents: number) => {
    balance.set(number, (balance.get(number) ?? 0) + cents)
  }

  if (booked.booking === 'tax') {
    for (const entry of booked.split.byRate) {
      const notDue = notDueVatOf[entry.rate]
      const due = dueVatOf[entry.rate]

      if (notDue !== null && due !== null) {
        add(account(notDue), entry.taxCents)
        add(account(due), -entry.taxCents)
      }
    }

    return draft(booked, linesOf(balance))
  }

  add(account('receivables'), booked.split.grossCents)

  if (booked.taxTreatment === 'standard') {
    for (const entry of booked.split.byRate) {
      const due = dueVatOf[entry.rate]

      add(account(revenueOf[entry.rate]), -entry.netCents)

      if (due !== null) {
        add(account(due), -entry.taxCents)
      } else {
        add(account(revenueOf[entry.rate]), -entry.taxCents)
      }
    }
  } else {
    add(
      account(
        booked.taxTreatment === 'small_business'
          ? 'revenue_small_business'
          : 'revenue_reverse_charge',
      ),
      -booked.split.grossCents,
    )
  }

  return draft(booked, linesOf(balance))
}
