import type { IsoDate } from '@opengewerk/platform-domain'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import { closesProgressInvoices, type DocumentKind } from '../model/document.js'
import type { DeductionContent, DocumentContent } from '../model/document-content.js'
import { supplyDateOf } from '../rules/e-invoice.js'
import { type BilledAmount, deductedPart } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import { documentKindLabel } from '../model/value-words.js'
import { type JournalEntryDraft, type JournalLine, journalTextLength } from './journal.js'

/**
 * The kinds whose issue books into the journal (#322). A cancellation books
 * no booking of its own: it reverses the booking of the invoice it cancels.
 * A credit note comes with the correction of an invoice (#330), which decides
 * how it reduces what was booked.
 */
export const bookedDocumentKinds = [
  'final_invoice',
  'progress_invoice',
  'partial_invoice',
  'recurring_invoice',
  // A reminder's fee, interest and flat sum (#328): a claim without VAT.
  'dunning_notice',
] as const satisfies readonly DocumentKind[]

export type BookedDocumentKind = (typeof bookedDocumentKinds)[number]

export function isBookedDocument(kind: DocumentKind): kind is BookedDocumentKind {
  return (bookedDocumentKinds as readonly DocumentKind[]).includes(kind)
}

/** What a document books by, from its frozen content and nothing worked out again. */
export type PostedContent = Pick<
  DocumentContent,
  | 'kind'
  | 'number'
  | 'documentDate'
  | 'serviceFrom'
  | 'serviceUntil'
  | 'supplyOn'
  | 'taxTreatment'
  | 'recipient'
  | 'totals'
  | 'deductions'
  | 'dunning'
>

/**
 * The day a document is booked on, before a closed month moves it (decided by
 * Moritz on 30.11.2026). Under accrual accounting the day of the work, when
 * the tax arises (section 13 (1) no. 1 a sentence 1 UStG); under cash
 * accounting the date of the invoice. A progress invoice asks for a payment
 * before the work is done, and its tax arises with that payment (sentence 4):
 * it is booked on its date either way.
 */
export function bookingDayOf(content: PostedContent, cashAccounting: boolean): IsoDate {
  // A reminder asks for its claim on its own date (#328); it is no supply.
  return cashAccounting || content.kind === 'progress_invoice' || content.kind === 'dunning_notice'
    ? content.documentDate
    : supplyDateOf(content)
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

/** Net and tax of one rate in an amount, nothing where the rate does not occur. */
function rateOf(amount: BilledAmount, rate: VatRate): { net: number; tax: number } {
  const found = amount.byRate.find((each) => each.rate === rate)

  return { net: found?.netCents ?? 0, tax: found?.taxCents ?? 0 }
}

/**
 * The booking a document makes when it is issued (#322), on the day it is
 * booked, or null where it books nothing at all.
 *
 * It books what this document adds: its total less what the progress
 * invoices it takes off booked when they were issued, each with its whole
 * billed amount. Receivables in the debit, the revenue of each rate and its
 * tax in the credit. A progress invoice asks for a payment before the work,
 * and the tax on it falls due with that payment: it stays on the account for
 * tax not due yet, like every invoice under cash accounting, until the
 * payment moves it (#327). With the final work under accrual accounting the
 * tax of what the progress invoices billed and has not come in falls due as
 * well, as `received` on each deduction says.
 *
 * A progress invoice issued before the business chose its chart has no
 * booking (`outsideJournal`). What came in on it belongs to the time before
 * the journal and is taken off, as the final invoice takes it off
 * (section 14 (5) UStG); what did not is owed with this document and booked
 * with it, revenue and tax as the rest of the work. None of its tax is moved:
 * it never came onto the account for tax not due.
 *
 * Under section 19 and section 13b no tax is shown, and the revenue goes on
 * its own account without a line of tax.
 */
export function postingOfDocument(
  chart: Chart,
  content: PostedContent & { readonly kind: BookedDocumentKind },
  options: {
    readonly cashAccounting: boolean
    readonly bookedOn: IsoDate
    /**
     * The numbers of the progress invoices taken off that have no booking in
     * the journal, issued before the business chose its chart.
     */
    readonly outsideJournal?: readonly string[]
    /**
     * By number, what came in on each progress invoice by the day of the work
     * (#327), where that is less than `received`. Under accrual accounting
     * the tax of the whole work arises on that day; what came in after it
     * was no payment in advance, and its tax falls due here with the work,
     * while the bookings of those payments are reversed.
     */
    readonly receivedByWork?: Readonly<Record<string, BilledAmount | null>>
    /**
     * By number, the cash discount granted with what came in by the day of
     * the work (#1226), beside `receivedByWork`. A discount granted with a
     * later payment is reversed with the booking of that payment, and this
     * document books it again, against the tax due with the work.
     */
    readonly discountedByWork?: Readonly<Record<string, BilledAmount | null>>
  },
): JournalEntryDraft | null {
  const {
    cashAccounting,
    bookedOn,
    outsideJournal = [],
    receivedByWork = {},
    discountedByWork = {},
  } = options
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, bookedOn).number
  // Debit less credit, per account, in the order the accounts first come up.
  const balance = new Map<string, number>()
  const add = (number: string, cents: number) => {
    balance.set(number, (balance.get(number) ?? 0) + cents)
  }

  // A reminder (#328): its fee, the default interest and the flat sum are a
  // claim of their own, against the receivable and without VAT, whatever the
  // taxation of the business. No supply, no revenue by rate.
  if (content.kind === 'dunning_notice') {
    const claim =
      content.dunning === null
        ? 0
        : content.dunning.feeCents + content.dunning.interestCents + content.dunning.flatSumCents

    add(account('receivables'), claim)
    add(account('interest_income'), -claim)

    return entryOf(content, bookedOn, balance)
  }

  // What a progress invoice taken off booked already: its whole billed
  // amount, or where it has no booking, what came in on it before.
  const bookedBefore = (deduction: DeductionContent): BilledAmount =>
    outsideJournal.includes(deduction.number) ? deductedPart(deduction) : deduction.billed
  const billedBefore = (rate: VatRate) =>
    content.deductions.reduce(
      (sum, deduction) => {
        const each = rateOf(bookedBefore(deduction), rate)

        return { net: sum.net + each.net, tax: sum.tax + each.tax }
      },
      { net: 0, tax: 0 },
    )
  const taxNotDue = cashAccounting || content.kind === 'progress_invoice'

  if (content.taxTreatment === 'standard') {
    for (const rate of ['standard', 'reduced', 'zero'] as const) {
      const total = rateOf(content.totals, rate)
      const before = billedBefore(rate)
      const net = total.net - before.net
      const tax = total.tax - before.tax
      const vat = (taxNotDue ? notDueVatOf : dueVatOf)[rate]

      add(account('receivables'), net + tax)
      add(account(revenueOf[rate]), -net)

      if (vat !== null) {
        add(account(vat), -tax)
      }
    }
  } else {
    const net =
      content.totals.netCents -
      content.deductions.reduce((sum, deduction) => sum + bookedBefore(deduction).netCents, 0)

    add(account('receivables'), net)
    add(
      account(
        content.taxTreatment === 'small_business'
          ? 'revenue_small_business'
          : 'revenue_reverse_charge',
      ),
      -net,
    )
  }

  // The final work under accrual accounting: what the progress invoices
  // billed of tax and has not come in falls due now.
  if (
    content.taxTreatment === 'standard' &&
    !cashAccounting &&
    content.kind !== 'progress_invoice'
  ) {
    for (const deduction of content.deductions) {
      if (outsideJournal.includes(deduction.number)) {
        continue
      }

      const byWork =
        deduction.number in receivedByWork ? receivedByWork[deduction.number] : deduction.received
      // A discount granted on it took its tax off the tax not due (#1226).
      const discounted = deduction.discounted ?? null
      const discountedBefore =
        deduction.number in discountedByWork ? discountedByWork[deduction.number] : discounted

      for (const rate of ['standard', 'reduced', 'zero'] as const) {
        const billed = rateOf(deduction.billed, rate).tax
        const received = byWork === null || byWork === undefined ? 0 : rateOf(byWork, rate).tax
        const before =
          discountedBefore === null || discountedBefore === undefined
            ? { net: 0, tax: 0 }
            : rateOf(discountedBefore, rate)
        const due = billed - received - before.tax
        const notDue = notDueVatOf[rate]
        const nowDue = dueVatOf[rate]

        if (notDue !== null && nowDue !== null) {
          add(account(notDue), due)
          add(account(nowDue), -due)
        }

        // A discount granted with a payment after the work: its booking is
        // reversed with that payment's, and it lessens the price here, with
        // the tax due of the work.
        const all = discounted === null ? { net: 0, tax: 0 } : rateOf(discounted, rate)
        const net = all.net - before.net
        const tax = all.tax - before.tax

        if (net !== 0 || tax !== 0) {
          add(account('receivables'), -(net + tax))
          add(account(revenueOf[rate]), net)
          add(account(nowDue ?? revenueOf[rate]), tax)
        }
      }
    }
  }

  return entryOf(content, bookedOn, balance)
}

/** The booking of a document out of what it moves per account, or null for none. */
function entryOf(
  content: PostedContent,
  bookedOn: IsoDate,
  balance: ReadonlyMap<string, number>,
): JournalEntryDraft | null {
  const lines: JournalLine[] = [...balance.entries()]
    .filter(([, cents]) => cents !== 0)
    .map(([number, cents]) => ({
      account: number,
      side: cents > 0 ? 'debit' : 'credit',
      amountCents: Math.abs(cents),
      taxKey: null,
    }))

  if (lines.length === 0) {
    return null
  }

  const label = closesProgressInvoices(content)
    ? 'Schlussrechnung'
    : documentKindLabel[content.kind]
  // The kind and the number, and not the customer: a booking is never changed
  // or removed, and a name in it would outlast the erasure of the customer.
  // Whose document it is, the document it names says (`documentId`). A
  // control character in the number would make the booking refused, and the
  // document with it (`journalEntryProblem`).
  const text = `${label} ${content.number ?? ''}`

  return {
    kind: 'regular',
    bookedOn,
    documentDate: content.documentDate,
    text: [...text.replace(/[\s\p{Cc}]+/gu, ' ').trim()]
      .slice(0, journalTextLength)
      .join('')
      .trim(),
    lines,
  }
}
