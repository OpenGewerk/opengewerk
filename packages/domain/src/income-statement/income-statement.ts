import type { IsoDate } from '@opengewerk/platform-domain'

import {
  type AccountKind,
  type Chart,
  type EuerPosition,
  placementOf,
  rangeOf,
} from '../chart/chart.js'
import type { JournalLine } from '../journal/journal.js'
import type { TaxTreatment } from '../model/document.js'
import { discountShares } from '../journal/purchase-posting.js'
import type { IncomingPosition } from '../purchase/incoming-invoice.js'
import type { BilledAmount } from '../rules/invoice.js'
import form2026 from './data/2026.json' with { type: 'json' }

/**
 * The profit as receipts less expenses (Einnahmenüberschussrechnung, section 4
 * (3) EStG, #341): what came in and went out in a year, by the lines of the
 * form of that year (Anlage EÜR).
 *
 * Money counts on the day it moves (section 11 EStG), not with the invoice.
 * So the turnover is read off the payments and the part of the invoice each
 * paid, and not off the revenue accounts. What has no invoice, the cash book
 * and the bookings by hand, is read off its accounts.
 */

export interface IncomeFormLine {
  readonly line: number
  readonly section: string
  readonly label: string
  readonly field: string
  readonly positions: readonly EuerPosition[]
  /** The column beside it for what lessens no profit. */
  readonly nondeductible?: { readonly field: string; readonly positions: readonly EuerPosition[] }
  /** Printed with a minus: it takes off what the other lines hold too much. */
  readonly takenOff?: boolean
}

interface SumLine {
  readonly line: number
  readonly field: string
}

/** The form of a year as it sits in the repository. */
export interface IncomeForm {
  readonly year: number
  readonly form: string
  readonly source: string
  readonly url: string
  readonly readOn: string
  readonly note: string
  readonly incomeLine: SumLine
  readonly expenseLine: SumLine
  readonly withdrawals: SumLine
  readonly contributions: SumLine
  readonly lines: readonly IncomeFormLine[]
}

const forms: readonly IncomeForm[] = [form2026 as unknown as IncomeForm]

/** The form of a year, or null: its lines change, so no other year stands in for it. */
export function incomeFormOf(year: number): IncomeForm | null {
  return forms.find((form) => form.year === year) ?? null
}

/** The headings of the form over its lines, in its order. */
export const incomeSections = [
  { key: 'income', label: 'Betriebseinnahmen' },
  { key: 'expenses', label: 'Betriebsausgaben' },
  { key: 'depreciation', label: 'Absetzung für Abnutzung' },
  { key: 'premises', label: 'Raumkosten und Grundstücke' },
  { key: 'other', label: 'Sonstige unbeschränkt abziehbare Betriebsausgaben' },
  { key: 'limited', label: 'Beschränkt abziehbare Betriebsausgaben' },
  { key: 'vehicles', label: 'Kfz-Kosten und andere Fahrtkosten' },
] as const

/** What a payment or a booking brings to a place of the statement. */
export interface IncomeMovement {
  /** Null for an account of income or expense the statement has no line for. */
  readonly place: EuerPosition | 'withdrawals' | 'contributions' | null
  /** The account it comes from, where one does. */
  readonly account: string | null
  readonly cents: number
}

/**
 * What a customer paid, by the part of the invoice it paid: net and tax by
 * rate, the gross of a small business, and what has no tax of the business in
 * one line with the 0 % of section 12 (3) UStG, as lines 15 and 16 say.
 */
export function receivedMovements(
  split: BilledAmount,
  treatment: TaxTreatment,
  sign: 1 | -1,
): readonly IncomeMovement[] {
  const move = (place: EuerPosition, cents: number): IncomeMovement[] =>
    cents === 0 ? [] : [{ place, account: null, cents: sign * cents }]

  if (treatment === 'small_business') {
    return move('small_business_revenue', split.grossCents)
  }

  const taxed = split.byRate.filter((each) => each.rate !== 'zero')
  const netCents = taxed.reduce((sum, each) => sum + each.netCents, 0)
  const taxCents = taxed.reduce((sum, each) => sum + each.taxCents, 0)

  return [
    ...move('taxable_revenue', netCents),
    ...move('tax_free_revenue', split.grossCents - netCents - taxCents),
    ...move('vat_received', taxCents),
  ]
}

/**
 * What was paid or taken in for a later time. The money counts when it moves
 * (section 11 EStG), but which line it belongs to stands on no account, so it
 * is shown as having none. The accounts beside them that only a balance sheet
 * knows, such as deferred taxes, stay out.
 */
const deferred: Readonly<Record<Chart, readonly (readonly [string, string])[]>> = {
  skr03: [
    ['0980', '0982'],
    ['0986', '0986'],
    ['0990', '0991'],
  ],
  skr04: [
    ['1900', '1919'],
    ['1940', '1949'],
    ['3900', '3949'],
  ],
}

/** The last account of what the business goes on using: its price comes in with the depreciation. */
const lastFixedAsset: Readonly<Record<Chart, string>> = { skr03: '0599', skr04: '0999' }

const isWithin = (ranges: readonly (readonly [string, string])[], account: string) =>
  ranges.some(([from, to]) => from <= account && account <= to)

/**
 * Where an amount on an account belongs, its usual side counted up. Stock and
 * what was paid ahead on it stand with the goods, as do the changes of the
 * stock and what is written off it: buying counts, and an inventory adds up to
 * nothing.
 */
function onAccount(
  chart: Chart,
  account: string,
  day: IsoDate,
  debitCents: number,
): IncomeMovement[] {
  const { kind, euer } = placementOf(chart, account, day)
  const up: Readonly<Partial<Record<AccountKind, 1 | -1>>> = { revenue: -1, expense: 1 }

  if (debitCents === 0) {
    return []
  }

  // Paid to the tax office or come back from it: the form has a line for each.
  if (euer === 'vat_paid') {
    return [
      debitCents > 0
        ? { place: 'vat_paid', account, cents: debitCents }
        : { place: 'vat_refunded', account, cents: -debitCents },
    ]
  }

  if (euer !== null) {
    const income = kind === 'revenue' || euer === 'vat_received'

    return [{ place: euer, account, cents: income ? -debitCents : debitCents }]
  }

  return up[kind] === undefined && !isWithin(deferred[chart], account)
    ? []
    : [{ place: null, account, cents: debitCents }]
}

/**
 * What a payment to a supplier brings: the part of each amount of the invoice
 * it pays, on the account it was booked on, and the input tax in it. The parts
 * of several payments add up to the invoice, rounded once. Work under section
 * 13b has no tax in its invoice, so none here; without a deduction the tax
 * belongs to the cost (guide to the form, line 58). The tax on imports is
 * deducted without an invoice, so it is asked by itself.
 */
export function paidMovements(
  chart: Chart,
  invoice: {
    readonly positions: readonly IncomingPosition[]
    readonly creditNote: boolean
    readonly deducts: boolean
    readonly deductsImport: boolean
  },
  payment: { readonly beforeCents: number; readonly amountCents: number; readonly paidOn: IsoDate },
): readonly IncomeMovement[] {
  const upTo = (cents: number) => discountShares(invoice.positions, cents)
  const before = upTo(payment.beforeCents)
  const sign = invoice.creditNote ? -1 : 1

  return upTo(payment.beforeCents + payment.amountCents).flatMap((part, index) => {
    const netCents = part.netCents - (before[index]?.netCents ?? 0)
    const taxCents = part.taxCents - (before[index]?.taxCents ?? 0)

    const deducts = part.tax === 'import' ? invoice.deductsImport : invoice.deducts
    const cents = sign * (deducts ? netCents : netCents + taxCents)
    const placed = onAccount(chart, part.account, payment.paidOn, cents)
    // Paid, and neither a cost of now nor a thing to write off: said, not dropped.
    const unsaid = placed.length === 0 && cents !== 0 && part.account > lastFixedAsset[chart]

    return [
      ...(unsaid ? [{ place: null, account: part.account, cents }] : placed),
      ...(deducts && taxCents !== 0
        ? [{ place: 'input_tax' as const, account: null, cents: sign * taxCents }]
        : []),
    ]
  })
}

/** Among the private accounts those of what the owner put in; what is left is what he took out. */
const contributions: Readonly<Record<Chart, readonly (readonly [string, string])[]>> = {
  skr03: [['1890', '1899']],
  skr04: [['2180', '2199']],
}

/** Where the money of the business lies or passes through, cheques among it. */
const money: Readonly<Record<Chart, readonly (readonly [string, string])[]>> = {
  skr03: [
    ['1000', '1349'],
    ['1360', '1369'],
  ],
  skr04: [
    ['1460', '1469'],
    ['1550', '1895'],
  ],
}

interface SignedLine {
  readonly account: string
  readonly debitCents: number
}

/**
 * What one booking settles with the tax office. A debt paid out of a claim
 * counts in both lines of the form, which name the tax set off beside the tax
 * paid and given back (lines 18 and 59). Moved from one of these accounts to
 * another, a debt still stands as a debt and a claim as a claim, so only what
 * is left of the booking counts, and that is nothing without money. On one
 * account alone nothing moves: there both sides are a payment and a refund,
 * whether the money went both ways or only the difference. So they are on more
 * than one where money stands against the whole of either side.
 */
function settledVat(
  chart: Chart,
  lines: readonly SignedLine[],
  others: readonly SignedLine[],
): readonly SignedLine[] {
  const debited = (group: readonly SignedLine[]) =>
    group.reduce((cents, { debitCents }) => cents + Math.max(debitCents, 0), 0)
  const credited = (group: readonly SignedLine[]) =>
    group.reduce((cents, { debitCents }) => cents + Math.max(-debitCents, 0), 0)

  if (
    others.every(({ account }) => isWithin(money[chart], account)) &&
    credited(others) === debited(lines) &&
    debited(others) === credited(lines)
  ) {
    return lines
  }

  const claims = lines.filter(({ account }) => rangeOf(chart, account).kind === 'asset')
  const debts = lines.filter((line) => !claims.includes(line))
  const sum = (group: readonly SignedLine[]) =>
    group.reduce((cents, { debitCents }) => cents + debitCents, 0)
  const setOff = sum(debts) > 0 && sum(claims) < 0

  return (setOff ? [debts, claims] : [lines]).flatMap((group) => {
    const [first] = group

    return first === undefined || group.every(({ account }) => account === first.account)
      ? group
      : [{ account: first.account, debitCents: sum(group) }]
  })
}

/**
 * What a booking without an invoice brings, off its accounts: a line of the
 * cash book or one entered by hand. The money itself has no place, what it was
 * for has. A small business has one line for all it takes in, interest and
 * damages among it (guide to the form, lines 13 and 18).
 */
export function bookedMovements(
  chart: Chart,
  lines: readonly Pick<JournalLine, 'account' | 'side' | 'amountCents'>[],
  day: IsoDate,
  smallBusiness = false,
): readonly IncomeMovement[] {
  const signed = lines.map(({ account, side, amountCents }) => ({
    account,
    debitCents: side === 'debit' ? amountCents : -amountCents,
  }))
  const isVat = (account: string) => placementOf(chart, account, day).euer === 'vat_paid'
  const others = signed.filter(({ account }) => !isVat(account))
  const counted = [
    ...others,
    ...settledVat(
      chart,
      signed.filter(({ account }) => isVat(account)),
      others,
    ),
  ]

  return counted.flatMap(({ account, debitCents }): IncomeMovement[] => {
    if (rangeOf(chart, account).kind !== 'private') {
      return onAccount(chart, account, day, debitCents).map((each) =>
        smallBusiness && each.place === 'tax_free_revenue'
          ? { ...each, place: 'small_business_revenue' }
          : each,
      )
    }

    return isWithin(contributions[chart], account)
      ? [{ place: 'contributions', account, cents: -debitCents }]
      : [{ place: 'withdrawals', account, cents: debitCents }]
  })
}

/**
 * Whether a return of a year falls due on the 10 January after it: every
 * month's does, December's or with the extension November's, and the last
 * quarter's without the extension. Null where the business has not said how it
 * returns its tax, and the rule stands as it is for most.
 */
export function vatDueInJanuary(months: number | null, extended: boolean): boolean {
  return months === null || months === 1 || (months === 3 && !extended)
}

/**
 * The year a booking by hand counts for. Value added tax paid or given back in
 * the first ten days of a year counts for the year before, where it fell due in
 * them as well (section 11 (1) sentence 2 and (2) sentence 2 EStG, guide to the
 * form, lines 18 and 59; BFH of 16 February 2022, X R 2/21). `dueInJanuary`
 * says so for the year before. A 10 January on a weekend moves the last day to
 * pay and not these ten days (BFH of 27 June 2018, X R 44/16), so the calendar
 * is not asked. Everything else counts in its year.
 */
export function incomeYearOf(
  place: IncomeMovement['place'],
  day: IsoDate,
  dueInJanuary: boolean,
): number {
  const year = Number(day.slice(0, 4))

  return dueInJanuary &&
    (place === 'vat_paid' || place === 'vat_refunded') &&
    day.slice(5) <= '01-10'
    ? year - 1
    : year
}

export interface IncomeLine {
  readonly line: number
  readonly section: string
  readonly label: string
  readonly field: string
  readonly cents: number
  readonly nondeductibleField: string | null
  readonly nondeductibleCents: number
}

export interface IncomeStatement {
  readonly lines: readonly IncomeLine[]
  readonly incomeCents: number
  readonly expenseCents: number
  /** Above nothing a profit, below it a loss: lines 77 less 78. */
  readonly profitCents: number
  readonly withdrawalsCents: number
  readonly contributionsCents: number
  /** Income and expense without a line of the form, by account: taxes on income, donations. */
  readonly outside: readonly { readonly account: string; readonly cents: number }[]
}

/** The statement of a year out of what came in and went out in it. */
export function incomeStatementOf(
  form: IncomeForm,
  movements: readonly IncomeMovement[],
): IncomeStatement {
  const sums = new Map<string, number>()
  const outside = new Map<string, number>()

  for (const { place, account, cents } of movements) {
    if (place === null) {
      outside.set(account ?? '', (outside.get(account ?? '') ?? 0) + cents)
    } else {
      sums.set(place, (sums.get(place) ?? 0) + cents)
    }
  }

  const at = (places: readonly string[]) =>
    places.reduce((sum, place) => sum + (sums.get(place) ?? 0), 0)
  const all = form.lines.map((line) => ({ line, cents: at(line.positions) }))
  const total = (income: boolean) =>
    all
      .filter(({ line }) => (line.section === 'income') === income)
      .reduce((sum, { cents }) => sum + cents, 0)
  const incomeCents = total(true)
  const expenseCents = total(false)

  return {
    lines: all
      .map(({ line, cents }) => ({
        line: line.line,
        section: line.section,
        label: line.label,
        field: line.field,
        // Booked on the credit side, it is below nothing here already.
        cents: line.takenOff === true ? -cents || 0 : cents,
        nondeductibleField: line.nondeductible?.field ?? null,
        nondeductibleCents: at(line.nondeductible?.positions ?? []),
      }))
      .filter((line) => line.cents !== 0 || line.nondeductibleCents !== 0),
    incomeCents,
    expenseCents,
    profitCents: incomeCents - expenseCents,
    withdrawalsCents: at(['withdrawals']),
    contributionsCents: at(['contributions']),
    outside: [...outside]
      .map(([account, cents]) => ({ account, cents }))
      .filter(({ cents }) => cents !== 0)
      .sort((left, right) => left.account.localeCompare(right.account)),
  }
}
