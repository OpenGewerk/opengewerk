import type { IsoDate } from '@opengewerk/platform-domain'

import {
  accountFor,
  type AccountPurpose,
  automaticOf,
  type Chart,
  type VatPosition,
  vatPositionOf,
} from '../chart/chart.js'
import type { JournalLine } from '../journal/journal.js'
import type { AllocationBooking } from '../journal/payment-posting.js'
import type { DocumentContent } from '../model/document-content.js'
import { type OwnTax, ownTaxRates } from '../purchase/incoming-invoice.js'
import { type BilledAmount, deductedPart } from '../rules/invoice.js'
import type { VatRate } from '../rules/tax.js'
import type { ReturnedTurnover, VatPeriodAmounts } from './vat-return.js'

/**
 * What one booking brings into the VAT return of its period (#342).
 *
 * The tax is read off the accounts of the journal, to the cent. The base is
 * not always there: a payment under cash accounting, or on a progress invoice,
 * books nothing but the tax that falls due with it, and a final invoice books
 * the tax of progress invoices nobody paid before the work. So the base comes
 * from the document or the payment the booking books, and it is taken only
 * where the tax that belongs to it is the tax that was booked. Where no source
 * fits, it is worked out from the tax, which is right to the cent or two.
 */

/** The amount of one rate, net and the tax on it. */
interface AtRate {
  readonly net: number
  readonly tax: number
}

/** An amount by rate, as documents and payments keep it. */
type ByRate = Pick<BilledAmount, 'byRate'>

/** What a booking books, as far as its base depends on it. */
export type VatSource =
  | {
      readonly kind: 'document'
      readonly document: Pick<DocumentContent, 'kind' | 'taxTreatment' | 'totals' | 'deductions'>
      /** Whether it was booked taxed on what is received. */
      readonly cashAccounting: boolean
      /** Numbers of progress invoices it takes off that have no booking of their own. */
      readonly outsideJournal: readonly string[]
      /**
       * What came in on its progress invoices after the work, whose tax this
       * booking moved to the work (`paidAfterTheWork`).
       */
      readonly late: readonly ByRate[]
    }
  | {
      /** A Rechnungskorrektur, a lessening of the price (section 17 UStG). */
      readonly kind: 'correction'
      /** Whether the invoice owes its tax with the payment: taxed on what is received, or a progress invoice. */
      readonly withPayment: boolean
      readonly progress: boolean
    }
  | {
      /**
       * A payment set against an invoice or paid back. What it could have made
       * due, or taken back, in the order it is tried: the part of the invoice
       * it pays, what it gives back, a cash discount.
       */
      readonly kind: 'allocation'
      /** How it books (`allocationBookingOf`). */
      readonly booking: AllocationBooking
      /** Whether its invoice is a progress invoice. */
      readonly progress: boolean
      readonly candidates: readonly ByRate[]
    }
  | {
      /** An invoice of a supplier: what of it the business owes the tax for itself, taken back below nothing. */
      readonly kind: 'purchase'
      readonly own: readonly OwnPart[]
    }

/**
 * A position with a tax the business owes itself (#1325). One by one, because
 * each was booked with its own tax, rounded by itself.
 */
export interface OwnPart {
  /** Goods at the zero rate owe nothing, and the return asks for their base all the same. */
  readonly tax: OwnTax | 'eu_zero'
  readonly netCents: number
}

/** A booking as the return reads it. */
export interface VatBooking {
  readonly bookedOn: IsoDate
  readonly lines: readonly Pick<JournalLine, 'account' | 'side' | 'amountCents'>[]
  /** Of a reversal, the source of the booking it cancels; null where a booking stands for itself. */
  readonly source: VatSource | null
  readonly reversal: boolean
}

const revenueOf: Readonly<Record<VatRate, AccountPurpose>> = {
  standard: 'revenue_standard',
  reduced: 'revenue_reduced',
  zero: 'revenue_zero',
}

const turnoverOf: Readonly<Record<VatRate, ReturnedTurnover>> = {
  standard: 'turnover_standard',
  reduced: 'turnover_reduced',
  zero: 'turnover_zero',
}

const dueOf = { standard: 'output_vat_standard', reduced: 'output_vat_reduced' } as const
const notDueOf = {
  standard: 'output_vat_not_due_standard',
  reduced: 'output_vat_not_due_reduced',
} as const

const at = (amount: ByRate, rate: VatRate): AtRate => {
  const entry = amount.byRate.find((each) => each.rate === rate)

  return { net: entry?.netCents ?? 0, tax: entry?.taxCents ?? 0 }
}

const plus = (left: AtRate, right: AtRate, sign: 1 | -1 = 1): AtRate => ({
  net: left.net + sign * right.net,
  tax: left.tax + sign * right.tax,
})

/**
 * What a document under accrual accounting makes due at a rate with the work:
 * the whole work, less what was taxed before it because it came in before it
 * (section 13 (1) no. 1 a sentence 4 UStG), and less the discounts granted on
 * that. Of a progress invoice from before the journal what came in on it was
 * taxed before as well.
 */
function dueWithTheWork(source: Extract<VatSource, { kind: 'document' }>, rate: VatRate): AtRate {
  const { document, outsideJournal, late } = source
  let due = at(document.totals, rate)

  for (const deduction of document.deductions) {
    if (outsideJournal.includes(deduction.number)) {
      due = plus(due, at(deductedPart(deduction), rate), -1)
      continue
    }

    due = deduction.received ? plus(due, at(deduction.received, rate), -1) : due
    due = deduction.discounted ? plus(due, at(deduction.discounted, rate), -1) : due
  }

  // A part of a payment without tax moved none to the work: it counts when it
  // came in (`withoutTaxOf`), and is taken off here like one before the work.
  return late
    .map((part) => at(part, rate))
    .filter((part) => part.tax !== 0)
    .reduce((sum, part) => plus(sum, part), due)
}

/** Whether the tax of what a booking books waits for a payment. */
function waits(source: VatSource | null): boolean {
  switch (source?.kind) {
    case 'document':
      return source.cashAccounting || source.document.kind === 'progress_invoice'
    case 'correction':
      return source.withPayment
    case 'allocation':
    case 'purchase':
    case undefined:
      return false
  }
}

/** The bases at a rate a source can give, in the order they are tried. */
function basesOf(source: VatSource | null, rate: VatRate): readonly AtRate[] {
  switch (source?.kind) {
    case 'document':
      return [dueWithTheWork(source, rate)]
    case 'allocation':
      return source.candidates.map((candidate) => at(candidate, rate))
    case 'correction':
    case 'purchase':
    case undefined:
      return []
  }
}

/** What a booking moves on the accounts of a purpose, the credit counted up. */
function movedOn(chart: Chart, booking: VatBooking, purpose: AccountPurpose): number {
  const { number } = accountFor(chart, purpose, booking.bookedOn)

  return booking.lines
    .filter((line) => line.account === number)
    .reduce((sum, line) => sum + (line.side === 'credit' ? line.amountCents : -line.amountCents), 0)
}

/**
 * The base of a rate with tax: that of the document or the payment where the
 * tax that belongs to it is the tax booked as due, and else the revenue of the
 * booking, less what of it waits for a payment.
 */
function taxedBase(
  chart: Chart,
  booking: VatBooking,
  rate: 'standard' | 'reduced',
  basisPoints: number,
): AtRate {
  const { source } = booking
  const tax = movedOn(chart, booking, dueOf[rate])
  const movesTax = source?.kind === 'allocation' && source.booking === 'tax'

  // Nothing fell due: the tax waits for a payment, or the payment had none.
  // Where tax did, it has its base, whatever the note on the booking says.
  if (tax === 0 && (waits(source) || movesTax)) {
    return { net: 0, tax }
  }

  const sign = booking.reversal ? -1 : 1
  const exact = basesOf(source, rate).find((base) => sign * base.tax === tax)

  // A document knows its base best: the tax of a few cents rounds to nothing,
  // and then no account shows what a progress invoice adds to the work.
  if (exact !== undefined && (movesTax || source?.kind === 'document')) {
    return { net: sign * exact.net, tax }
  }

  const notDue = movedOn(chart, booking, notDueOf[rate])
  const revenue = movedOn(chart, booking, revenueOf[rate])

  // Where nothing moves on the tax not due, this is the revenue alone.
  return { net: revenue - Math.round((notDue * 10_000) / basisPoints), tax }
}

/** The base at 0 %, which no tax tells: of a payment by `withoutTaxOf`. */
function zeroBase(chart: Chart, booking: VatBooking): number {
  const { source } = booking

  if (waits(source) || (source?.kind === 'allocation' && source.booking === 'tax')) {
    return 0
  }

  return source?.kind === 'document'
    ? (booking.reversal ? -1 : 1) * dueWithTheWork(source, 'zero').net
    : movedOn(chart, booking, revenueOf.zero)
}

/**
 * What goes into the return without any tax of the business: work under
 * section 13b whose recipient owes it, and that of a small business. Both are
 * entered once the work is done, with the whole amount, and payments before it
 * are not (USt 1 E, lines 23 and 34).
 */
function wholeWork(
  chart: Chart,
  booking: VatBooking,
  purpose: 'revenue_reverse_charge' | 'revenue_small_business',
): number {
  const revenue = movedOn(chart, booking, purpose)
  const { source } = booking

  switch (source?.kind) {
    case undefined:
      return revenue
    case 'document': {
      const { kind, taxTreatment, totals, deductions } = source.document
      const own = purpose === 'revenue_reverse_charge' ? 'reverse_charge' : 'small_business'

      if (taxTreatment !== own || kind === 'progress_invoice') {
        return 0
      }

      const discounted = deductions.reduce((sum, each) => sum + (each.discounted?.netCents ?? 0), 0)

      return (booking.reversal ? -1 : 1) * (totals.netCents - discounted)
    }
    case 'correction':
      return source.progress ? 0 : revenue
    case 'allocation':
      // A cash discount lessens what was entered with the work. An invoice
      // from before the journal was entered in a return from before it.
      return source.progress || source.booking === 'revenue' ? 0 : revenue
    case 'purchase':
      return 0
  }
}

/** The groups of the chart whose field the booking alone does not tell. */
const withoutField: readonly VatPosition[] = ['turnover_other_rates', 'tax_free', 'not_taxable']

/** The rates of the period, in hundredths of a percent. */
export interface VatRatesOfPeriod {
  readonly standard: number
  readonly reduced: number
}

/**
 * What fell due in a period: every booking of it but the opening of the books,
 * whose tax belongs to returns from before, and what payments made due without
 * any tax (`withoutTaxOf`).
 */
export function vatAmountsOf(
  chart: Chart,
  rates: VatRatesOfPeriod,
  bookings: readonly VatBooking[],
  withoutTax: readonly ByRateNet[],
  specialPrepaymentCents: number,
): VatPeriodAmounts {
  const turnover: Partial<Record<ReturnedTurnover, number>> = {}
  const unplaced: Partial<Record<VatPosition, number>> = {}
  const sums = { output: 0, rounded: 0, input: 0, owedInput: 0, acquiredInput: 0, imported: 0 }
  // What the business owes the tax for itself, by the lines of the form.
  const owed = {
    service: { netCents: 0, taxCents: 0 },
    recipient: { netCents: 0, taxCents: 0 },
    acquired: { standard: 0, reduced: 0, zero: 0 },
  }
  const add = (group: ReturnedTurnover, cents: number) => {
    if (cents !== 0) {
      turnover[group] = (turnover[group] ?? 0) + cents
    }
  }

  for (const booking of bookings) {
    for (const rate of ['standard', 'reduced'] as const) {
      const { net, tax } = taxedBase(chart, booking, rate, rates[rate])

      add(turnoverOf[rate], net)
      sums.output += tax
      sums.rounded += tax === 0 ? 0 : 1
    }

    add('turnover_zero', zeroBase(chart, booking))
    add('reverse_charge_supplier', wholeWork(chart, booking, 'revenue_reverse_charge'))
    add('small_business', wholeWork(chart, booking, 'revenue_small_business'))

    const back = booking.reversal ? -1 : 1
    const own = booking.source?.kind === 'purchase' ? booking.source.own : null
    const ownTax = movedOn(chart, booking, 'output_vat_reverse_charge')
    const partsOf = (tax: OwnPart['tax']) => (own ?? []).filter((part) => part.tax === tax)
    const netOf = (tax: OwnTax, moved: number) =>
      own === null
        ? Math.round((moved * 10_000) / rates[ownTaxRates[tax]])
        : back * partsOf(tax).reduce((sum, { netCents }) => sum + netCents, 0) || 0
    // Both kinds of section 13b book to one account, and the form has a line
    // for each: the tax on the services is theirs, the rest is the other's.
    const services = partsOf('eu_service')
    const serviceNet = own === null ? 0 : netOf('eu_service', 0)
    const serviceTax =
      services.length !== 0 && partsOf('reverse_charge').length === 0
        ? ownTax
        : // Rounded as booked, each by itself, and without its sign, so that a
          // cancellation takes back the same.
          back *
            services.reduce(
              (sum, { netCents }) =>
                sum +
                Math.sign(netCents) * Math.round((Math.abs(netCents) * rates.standard) / 10_000),
              0,
            ) || 0

    owed.service.netCents += serviceNet
    owed.service.taxCents += serviceTax
    owed.recipient.netCents += netOf('reverse_charge', ownTax)
    owed.recipient.taxCents += ownTax - serviceTax
    owed.acquired.standard += netOf(
      'eu_standard',
      movedOn(chart, booking, 'output_vat_acquisition_standard'),
    )
    owed.acquired.reduced += netOf(
      'eu_reduced',
      movedOn(chart, booking, 'output_vat_acquisition_reduced'),
    )
    // Nothing is booked for it to be found by: the base is the parts' alone.
    owed.acquired.zero +=
      back * partsOf('eu_zero').reduce((sum, { netCents }) => sum + netCents, 0) || 0
    sums.acquiredInput -= movedOn(chart, booking, 'input_vat_acquisition_standard')
    sums.acquiredInput -= movedOn(chart, booking, 'input_vat_acquisition_reduced')
    sums.imported -= movedOn(chart, booking, 'input_vat_import')
    sums.input -= movedOn(chart, booking, 'input_vat_standard')
    sums.input -= movedOn(chart, booking, 'input_vat_reduced')
    sums.owedInput -= movedOn(chart, booking, 'input_vat_reverse_charge')

    for (const line of booking.lines) {
      const group = vatPositionOf(automaticOf(chart, line.account, booking.bookedOn))

      if (group !== null && withoutField.includes(group)) {
        unplaced[group] =
          (unplaced[group] ?? 0) + (line.side === 'credit' ? line.amountCents : -line.amountCents)
      }
    }
  }

  for (const payment of withoutTax) {
    for (const [rate, netCents] of Object.entries(payment) as [VatRate, number][]) {
      add(turnoverOf[rate], netCents)
    }
  }

  return {
    turnover,
    outputTaxCents: sums.output,
    roundedTaxes: sums.rounded,
    recipient: owed.recipient,
    service: owed.service,
    acquired: owed.acquired,
    inputTaxCents: sums.input || 0,
    acquiredInputTaxCents: sums.acquiredInput || 0,
    importInputTaxCents: sums.imported || 0,
    recipientInputTaxCents: sums.owedInput || 0,
    specialPrepaymentCents,
    unplaced,
  }
}

/** Net by rate. */
export type ByRateNet = Readonly<Partial<Record<VatRate, number>>>

/**
 * What a payment makes due without any tax, where its invoice owes the tax
 * with the payment: the part it pays less the part it gives back, at 0 % and
 * where the tax of a few cents rounds to nothing. It books nothing, but the
 * return asks for the base all the same (USt 1 E, line 15: payments in advance
 * as well).
 */
export function withoutTaxOf(split: ByRate | null, returned: ByRate | null): ByRateNet {
  const result: Partial<Record<VatRate, number>> = {}

  for (const rate of ['standard', 'reduced', 'zero'] as const) {
    const paid = split === null ? { net: 0, tax: 0 } : at(split, rate)
    const { net, tax } = returned === null ? paid : plus(paid, at(returned, rate), -1)

    if (tax === 0 && net !== 0) {
      result[rate] = net
    }
  }

  return result
}
