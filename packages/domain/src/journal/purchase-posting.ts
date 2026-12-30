import type { IsoDate } from '@opengewerk/platform-domain'

import { accountFor, type AccountPurpose, type Chart } from '../chart/chart.js'
import {
  type IncomingPosition,
  type IncomingTax,
  isOwnTax,
  type OwnTax,
  ownTaxCents,
  ownTaxes,
  type TaxRates,
} from '../purchase/incoming-invoice.js'
import { type JournalEntryDraft, type JournalLine, journalTextLength } from './journal.js'

/**
 * How an incoming invoice and its payment book into the journal of #321
 * (#338): the expense or the thing bought in the debit, the tax to deduct
 * beside it, and what is owed on payables in the credit. A credit note books
 * the same the other way round.
 *
 * A booking names the number of the invoice and not the supplier: it is never
 * changed or removed, and a supplier may be a person.
 */

/**
 * The day an incoming invoice is booked on: the first day on which the supply
 * is made and the invoice is there, for before that day no tax is deducted
 * (section 15 (1) no. 1 UStG, UStAE 15.2 (2)).
 */
export function purchaseBookingDay(invoice: {
  readonly issuedOn: IsoDate
  readonly suppliedOn: IsoDate | null
  readonly receivedOn: IsoDate
}): IsoDate {
  const { issuedOn, suppliedOn, receivedOn } = invoice

  return [issuedOn, suppliedOn ?? issuedOn, receivedOn].reduce((latest, day) =>
    day > latest ? day : latest,
  )
}

/**
 * The taxes the business owes itself whose day is told by one rule, so that
 * those of an invoice arise together (`ownTaxDay`): a service from the EU by
 * its own, whatever is billed with it by the other (#1349).
 */
export const ownTaxesByRule = {
  service: ['eu_service'],
  others: ['reverse_charge', 'eu_standard', 'eu_reduced'],
} as const satisfies Readonly<Record<string, readonly OwnTax[]>>

/**
 * The day a tax arises that the business owes itself: with the invoice, and
 * no later than the end of the month after the one of the supply (section 13b
 * (2) UStG, and section 13 (1) no. 6 UStG for goods from the EU, those at the
 * zero rate included). When the invoice came does not matter, for it is
 * deducted without one (section 15 (1) sentence 1 nos. 3 and 4 UStG). An
 * invoice written before the supply counts from the supply, and so does a
 * service from the EU whenever it was billed (section 13b (1) UStG).
 */
export function ownTaxDay(
  invoice: {
    readonly issuedOn: IsoDate
    readonly suppliedOn: IsoDate | null
  },
  tax: OwnTax | 'eu_zero',
): IsoDate {
  const { issuedOn } = invoice
  const suppliedOn = invoice.suppliedOn ?? issuedOn

  if (issuedOn <= suppliedOn || tax === 'eu_service') {
    return suppliedOn
  }

  const [year = 0, month = 1] = suppliedOn.split('-').map(Number)
  // Day 0 of a month is the last one of the month before.
  const latest = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10) as IsoDate

  return issuedOn < latest ? issuedOn : latest
}

const inputVatOf: Readonly<Record<IncomingTax, AccountPurpose | null>> = {
  standard: 'input_vat_standard',
  reduced: 'input_vat_reduced',
  reverse_charge: 'input_vat_reverse_charge',
  eu_standard: 'input_vat_acquisition_standard',
  eu_reduced: 'input_vat_acquisition_reduced',
  eu_zero: null,
  eu_service: 'input_vat_reverse_charge',
  import: 'input_vat_import',
  none: null,
}

/** The account for what the business owes itself. */
export const ownTaxPurposes: Readonly<Record<OwnTax, AccountPurpose>> = {
  reverse_charge: 'output_vat_reverse_charge',
  eu_standard: 'output_vat_acquisition_standard',
  eu_reduced: 'output_vat_acquisition_reduced',
  eu_service: 'output_vat_reverse_charge',
}

const isAcquisition = (tax: IncomingTax) => tax === 'eu_standard' || tax === 'eu_reduced'

interface Booked {
  readonly bookedOn: IsoDate
  readonly documentDate: IsoDate
  /** The number the supplier gave the invoice. */
  readonly number: string
}

/** Debit less credit per account, in the order the accounts first come up. */
class Balance {
  private readonly cents = new Map<string, number>()

  add(account: string, cents: number): void {
    this.cents.set(account, (this.cents.get(account) ?? 0) + cents)
  }

  lines(): JournalLine[] {
    return [...this.cents.entries()]
      .filter(([, cents]) => cents !== 0)
      .map(([account, cents]) => ({
        account,
        side: cents > 0 ? 'debit' : 'credit',
        amountCents: Math.abs(cents),
        taxKey: null,
      }))
  }
}

function textOf(label: string, number: string): string {
  const text = `${label} ${number}`.replace(/[\s\p{Cc}]+/gu, ' ').trim()

  return [...text].slice(0, journalTextLength).join('').trim()
}

/**
 * Books parts of an invoice against payables, `sign` 1 as it asks for them and
 * -1 as they are taken back: by a credit note, or by a cash discount, which
 * lessens what was bought and the tax that was deducted (section 17 UStG).
 *
 * Where the business deducts no tax, as a small business itself, the tax it
 * pays is part of what it paid for; the tax it owes itself it then owes and
 * has nothing to set against it. `withheld` does the same to the tax the
 * invoice shows alone: that one is deducted only with an invoice that shows
 * what it has to (section 15 (1) sentence 1 no. 1 UStG), the one it owes
 * itself and the one on imports without any (nos. 2 to 4).
 *
 * `asked` is whether what the supplier asks for is booked, and `owed` which of
 * the taxes the business owes itself go with it: without either, all of it.
 */
function bookParts(
  balance: Balance,
  chart: Chart,
  day: IsoDate,
  positions: readonly IncomingPosition[],
  sign: 1 | -1,
  options: {
    readonly deducts: boolean
    readonly withheld?: boolean
    readonly rates: TaxRates
    readonly asked?: boolean
    readonly owed?: readonly OwnTax[]
  },
): void {
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, day).number
  const { asked: withAsked = true, owed: withOwed = ownTaxes } = options

  for (const position of positions) {
    const own = isOwnTax(position.tax) ? position.tax : null
    const asked = withAsked ? position.netCents + position.taxCents : 0
    const owed = own !== null && withOwed.includes(own) ? ownTaxCents(position, options.rates) : 0
    const tax = own !== null ? owed : withAsked ? position.taxCents : 0
    const vat = inputVatOf[position.tax]
    const needsInvoice = own === null && position.tax !== 'import'
    const deducted =
      options.deducts && (!needsInvoice || !options.withheld) && vat !== null ? tax : 0

    balance.add(position.account, sign * (asked + owed - deducted))

    if (vat !== null && deducted !== 0) {
      balance.add(account(vat), sign * deducted)
    }

    if (own !== null && owed !== 0) {
      balance.add(account(ownTaxPurposes[own]), -sign * owed)
    }

    balance.add(account('payables'), -sign * asked)
  }
}

/**
 * The booking of an approved invoice or credit note. Where the tax the business
 * owes itself arises on another day than the invoice is booked on, it is a
 * booking of its own, one for each day: that one holds `owed` and not what the
 * supplier asked for, and the other the taxes that are left to it.
 */
export function purchasePosting(
  chart: Chart,
  booked: Booked & {
    readonly creditNote: boolean
    readonly positions: readonly IncomingPosition[]
    /** Whether the business deducts input tax: no small business itself. */
    readonly deducts: boolean
    /** Whether the tax the invoice shows waits for an invoice that shows all it has to. */
    readonly withheld?: boolean
    /** The rates of the day the tax it owes itself arises. */
    readonly rates: TaxRates
    /** Whether it books what the supplier asks for. Without it, yes. */
    readonly asked?: boolean
    /** The taxes it owes itself that are booked with it. Without them, all. */
    readonly owed?: readonly OwnTax[]
  },
): JournalEntryDraft {
  const balance = new Balance()
  const { owed = ownTaxes } = booked

  bookParts(balance, chart, booked.bookedOn, booked.positions, booked.creditNote ? -1 : 1, booked)

  return {
    kind: 'regular',
    bookedOn: booked.bookedOn,
    documentDate: booked.documentDate,
    text: textOf(
      booked.asked === false
        ? booked.positions.some(
            ({ tax }) => isOwnTax(tax) && owed.includes(tax) && !isAcquisition(tax),
          )
          ? 'Steuer nach § 13b UStG zu'
          : 'Erwerbsteuer zu'
        : booked.creditNote
          ? 'Gutschrift des Lieferanten'
          : 'Eingangsrechnung',
      booked.number,
    ),
    lines: balance.lines(),
  }
}

/**
 * The share of a cash discount each part of an invoice bears, by its gross,
 * net and tax by its own rate. Each ends where the shares up to it end,
 * rounded once, so that they add up to the discount and none is below nothing.
 */
export function discountShares(
  positions: readonly IncomingPosition[],
  discountCents: number,
): readonly IncomingPosition[] {
  const gross = positions.reduce((sum, each) => sum + each.netCents + each.taxCents, 0)
  let upTo = 0
  let given = 0

  return positions.map((position) => {
    const own = position.netCents + position.taxCents

    upTo += own

    const share = (gross === 0 ? 0 : Math.round((discountCents * upTo) / gross)) - given

    given += share

    const netCents = own === 0 ? share : Math.round((share * position.netCents) / own)

    return { ...position, netCents, taxCents: share - netCents }
  })
}

/**
 * The payment of an invoice out of the bank or the cash, with the discount
 * taken: payables in the debit for both, the money and what the discount
 * takes back in the credit. A credit note paid out to the business books the
 * money the other way round, and takes no discount.
 */
export function purchasePaymentPosting(
  chart: Chart,
  booked: Booked & {
    readonly creditNote: boolean
    readonly amountCents: number
    readonly from: 'bank' | 'cash'
    readonly discountCents: number
    readonly positions: readonly IncomingPosition[]
    readonly deducts: boolean
    readonly withheld?: boolean
    readonly rates: TaxRates
  },
): JournalEntryDraft {
  const account = (purpose: AccountPurpose) => accountFor(chart, purpose, booked.bookedOn).number
  const balance = new Balance()
  const sign = booked.creditNote ? -1 : 1

  balance.add(account('payables'), sign * booked.amountCents)
  balance.add(account(booked.from), -sign * booked.amountCents)

  if (booked.discountCents > 0) {
    bookParts(
      balance,
      chart,
      booked.bookedOn,
      discountShares(booked.positions, booked.discountCents),
      -1,
      booked,
    )
  }

  return {
    kind: 'regular',
    bookedOn: booked.bookedOn,
    documentDate: booked.documentDate,
    text: textOf(booked.creditNote ? 'Erstattung zu' : 'Zahlung Eingangsrechnung', booked.number),
    lines: balance.lines(),
  }
}
