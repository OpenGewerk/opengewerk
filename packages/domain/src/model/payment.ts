import type { DocumentKind } from './document.js'
import type { IsoDate } from '@opengewerk/platform-domain'
import type { CustomerId, DocumentId } from './identifier.js'

/**
 * Money a customer paid (#189, #327): a gross amount, the day it came in and
 * the account it came in on. Where it went is in its allocations; what no
 * allocation takes is the customer's credit (decided by Moritz on 30.11.2026),
 * set off against a later invoice or paid back.
 *
 * Recorded by hand in the office until the bank is matched (#333). A payment
 * is never changed; one recorded by mistake is reversed as a whole, with
 * every allocation and every booking it made.
 */
export interface Payment {
  readonly id: string
  readonly customerId: CustomerId
  /** Gross, in cents, and always more than nothing: a payment of nothing is no payment. */
  readonly amountCents: number
  readonly receivedOn: IsoDate
  /** The account it came in on; only the bank until the cash book (#336). */
  readonly account: PaymentAccount
  /**
   * Whether it books into the journal: `outside` when it was recorded before
   * the business kept one, `pending` for one from before #327 not booked yet.
   */
  readonly journal: PaymentJournal
  /** The day it was reversed, or null. */
  readonly reversedOn: IsoDate | null
}

export const paymentAccounts = ['bank'] as const

export type PaymentAccount = (typeof paymentAccounts)[number]

export const paymentJournals = ['booked', 'outside', 'pending'] as const

export type PaymentJournal = (typeof paymentJournals)[number]

/**
 * Where a payment went: an amount of it on an invoice, or paid back to the
 * customer from its credit, on the day that takes effect.
 */
export interface PaymentAllocation {
  readonly id: string
  readonly paymentId: string
  readonly kind: PaymentAllocationKind
  /** The invoice it pays, null for a refund. */
  readonly documentId: DocumentId | null
  readonly amountCents: number
  readonly allocatedOn: IsoDate
}

export const paymentAllocationKinds = ['invoice', 'refund'] as const

export type PaymentAllocationKind = (typeof paymentAllocationKinds)[number]

/**
 * The kinds a payment is recorded on: every invoice that asks for money. Not
 * the two correcting kinds, which give back, and nothing that is no invoice.
 */
export const payableKinds: readonly DocumentKind[] = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
]

export function receivesPayments(kind: DocumentKind): boolean {
  return payableKinds.includes(kind)
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/

function isDay(value: unknown): value is IsoDate {
  return (
    typeof value === 'string' &&
    isoDate.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  )
}

/** The most one amount may be: what the database keeps in a column of whole cents. */
export const largestPaymentCents = 2_147_483_647

function isCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

const tooLarge = 'Ein Betrag geht bis 21.474.836,47 €.'

/**
 * What is wrong with a payment as somebody typed it, as a sentence, or null.
 *
 * One function for the form and the route, so the field says what the server
 * would refuse. The amount is whole cents and more than nothing; the day is a
 * real day and not one still to come, since what has not arrived yet cannot
 * be taken off anything. Whether the invoices are still open for that much is
 * the server's question, it needs what they billed.
 */
export function paymentProblem(
  payment: { readonly amountCents: unknown; readonly receivedOn: unknown },
  today: IsoDate,
): string | null {
  const { amountCents, receivedOn } = payment

  if (!isCents(amountCents)) {
    return 'Der Betrag ist ein Betrag in Euro und Cent über null.'
  }

  if (amountCents > largestPaymentCents) {
    return tooLarge
  }

  if (!isDay(receivedOn)) {
    return 'Der Tag des Eingangs ist kein Datum.'
  }

  if (receivedOn > today) {
    return 'Ein Eingang liegt nicht in der Zukunft.'
  }

  return null
}

/** An amount of a payment for one invoice, as somebody spread it. */
export interface Share {
  readonly documentId: string
  readonly amountCents: number
}

/**
 * What is wrong with how a payment is spread over invoices, as a sentence,
 * or null: each amount whole cents above nothing, each invoice once, and all
 * of them together not more than the payment. What is left over becomes the
 * customer's credit.
 */
export function sharesProblem(amountCents: number, shares: unknown): string | null {
  if (!Array.isArray(shares)) {
    return 'Die Verteilung auf Rechnungen fehlt.'
  }

  const seen = new Set<string>()
  let total = 0

  for (const share of shares as readonly unknown[]) {
    const { documentId, amountCents: part } = (share ?? {}) as Record<string, unknown>

    if (typeof documentId !== 'string' || documentId === '') {
      return 'Zu jedem Betrag gehört eine Rechnung.'
    }

    if (!isCents(part)) {
      return 'Jeder Betrag einer Rechnung ist ein Betrag in Euro und Cent über null.'
    }

    // A key is the same key in capitals.
    if (seen.has(documentId.toLowerCase())) {
      return 'Jede Rechnung steht in der Verteilung nur einmal.'
    }

    seen.add(documentId.toLowerCase())
    total += part
  }

  if (total > amountCents) {
    return 'Verteilt ist mehr, als eingegangen ist.'
  }

  return null
}

/**
 * What is wrong with the day a credit is set off or paid back, as a sentence,
 * or null: a real day, not before the payment it comes from and not in the
 * future.
 */
export function creditDayProblem(day: unknown, receivedOn: IsoDate, today: IsoDate): string | null {
  if (!isDay(day)) {
    return 'Der Tag ist kein Datum.'
  }

  if (day < receivedOn) {
    return 'Der Tag liegt nicht vor der Zahlung, aus der das Guthaben stammt.'
  }

  if (day > today) {
    return 'Der Tag liegt nicht in der Zukunft.'
  }

  return null
}

/** An invoice that is still open, as far as spreading a payment over it needs. */
export interface OpenForPayment {
  readonly documentId: string
  readonly openCents: number
  readonly dueOn: IsoDate | null
  readonly documentDate: IsoDate
  readonly number: string | null
}

/**
 * How a payment is spread over the open invoices of its customer before
 * anybody changes it: the invoice longest due first, each as far as it is
 * open, until the money runs out. An invoice without a due day comes after
 * those with one, by its date. What is left over is the credit.
 */
export function suggestedShares(
  amountCents: number,
  open: readonly OpenForPayment[],
): { readonly shares: readonly Share[]; readonly restCents: number } {
  const order = [...open]
    .filter((invoice) => invoice.openCents > 0)
    .sort(
      (left, right) =>
        (left.dueOn ?? '9999-12-31').localeCompare(right.dueOn ?? '9999-12-31') ||
        left.documentDate.localeCompare(right.documentDate) ||
        (left.number ?? '').localeCompare(right.number ?? ''),
    )
  const shares: Share[] = []
  let left = amountCents

  for (const invoice of order) {
    if (left <= 0) {
      break
    }

    const part = Math.min(left, invoice.openCents)

    shares.push({ documentId: invoice.documentId, amountCents: part })
    left -= part
  }

  return { shares, restCents: left }
}
