import type { DocumentKind } from './document.js'
import { addDays, type IsoDate } from '@opengewerk/platform-domain'
import type { CashDiscountContent, PaymentTermContent } from './document-content.js'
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
  /**
   * The account it came in on: the bank, the cash for an invoice paid in cash
   * (#336), or money in transit for cash a technician took, until the office
   * counts it into the cash. One on the cash or in transit is reversed in the
   * cash book, with its line.
   */
  readonly account: PaymentAccount
  /**
   * Whether it books into the journal: `outside` when it was recorded before
   * the business kept one, `pending` for one from before #327 not booked yet.
   */
  readonly journal: PaymentJournal
  /** The day it was reversed, or null. */
  readonly reversedOn: IsoDate | null
}

export const paymentAccounts = ['bank', 'cash', 'transit'] as const

export type PaymentAccount = (typeof paymentAccounts)[number]

export const paymentJournals = ['booked', 'outside', 'pending'] as const

export type PaymentJournal = (typeof paymentJournals)[number]

/**
 * Where a payment went: an amount of it on an invoice, paid back to the
 * customer from its credit, or set off against a claim on him (#1318), the
 * refund that stayed when the cash book reversed a payment, on the day that
 * takes effect.
 */
export interface PaymentAllocation {
  readonly id: string
  readonly paymentId: string
  readonly kind: PaymentAllocationKind
  /** The invoice it pays, null for a refund and a claim. */
  readonly documentId: DocumentId | null
  readonly amountCents: number
  readonly allocatedOn: IsoDate
  /**
   * The cash discount granted with it (#329): what the customer kept because
   * the payment came in time. Zero where none was granted.
   */
  readonly discountCents: number
}

export const paymentAllocationKinds = ['invoice', 'refund', 'claim'] as const

export type PaymentAllocationKind = (typeof paymentAllocationKinds)[number]

/**
 * The kinds a payment is recorded on: every invoice that asks for money, and
 * the reminder of the Mahnwesen, whose fee and interest are a claim of their
 * own (#328). Not the two correcting kinds, which give back.
 */
export const payableKinds: readonly DocumentKind[] = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
  'dunning_notice',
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

/** What the form and the route say about an amount above `largestPaymentCents`. */
export const amountTooLarge = 'Ein Betrag geht bis 21.474.836,47 €.'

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
    return amountTooLarge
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
  /**
   * The cash discount the office grants with this share (#329), when the
   * customer took one; nothing or zero for none. Whether the invoice offers
   * it on the day of the payment is `cashDiscountRefusal`.
   */
  readonly discountCents?: number
  /**
   * What was open on the invoice where somebody chose it at the bank (#333):
   * with another amount since, it is not what they saw, and perhaps this very
   * payment, recorded meanwhile. Nothing where nobody was shown one.
   */
  readonly openCents?: number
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
    const {
      documentId,
      amountCents: part,
      discountCents,
    } = (share ?? {}) as Record<string, unknown>

    if (typeof documentId !== 'string' || documentId === '') {
      return 'Zu jedem Betrag gehört eine Rechnung.'
    }

    if (!isCents(part)) {
      return 'Jeder Betrag einer Rechnung ist ein Betrag in Euro und Cent über null.'
    }

    if (
      discountCents !== undefined &&
      discountCents !== null &&
      discountCents !== 0 &&
      !isCents(discountCents)
    ) {
      return 'Das Skonto ist ein Betrag in Euro und Cent.'
    }

    // The column keeps whole cents up to the largest amount, as for a payment.
    if (typeof discountCents === 'number' && discountCents > largestPaymentCents) {
      return amountTooLarge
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

/**
 * The last day a payment takes a cash discount (#329): the day the document
 * printed, or when that is a Saturday, a Sunday or a public holiday where the
 * business is, the next working day (section 193 BGB). The document prints
 * the day as it counts, without moving it; the customer may still pay on the
 * next working day.
 */
export function cashDiscountLastDay(until: IsoDate, holiday: (on: IsoDate) => boolean): IsoDate {
  let day = until

  for (;;) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()

    if (weekday !== 0 && weekday !== 6 && !holiday(day)) {
      return day
    }

    day = addDays(day, 1)
  }
}

/**
 * The cash discount a payment on an invoice may take on the day it came in
 * (#329), or null: the one the invoice printed, when the day is not after its
 * last day. Proposed by the form and checked by the server.
 */
export function cashDiscountOnDay(
  term: PaymentTermContent | null,
  receivedOn: IsoDate,
  holiday: (on: IsoDate) => boolean,
): CashDiscountContent | null {
  return (
    term?.cashDiscounts.find(
      (discount) =>
        discount.until !== null &&
        discount.amountCents !== null &&
        receivedOn <= cashDiscountLastDay(discount.until, holiday),
    ) ?? null
  )
}

/**
 * What is wrong with a cash discount granted with a payment, as a sentence,
 * or null (#329). The invoice offers one on the day the money came in, and
 * no earlier part of it came in after the last day; the discount is not more
 * than it printed, and the payment settles the invoice together with it: a
 * discount is for paying, not for paying part. After the last day the rest
 * stays open.
 */
export function cashDiscountRefusal(
  invoice: {
    readonly number: string | null
    readonly paymentTerm: PaymentTermContent | null
  },
  payment: {
    readonly receivedOn: IsoDate
    readonly amountCents: number
    readonly discountCents: number
    readonly openCents: number
    /** The last day an earlier part of the invoice came in, or null. */
    readonly paidLastOn?: IsoDate | null
    /**
     * What the payments still standing granted of the discount already. One
     * of them taken back leaves the invoice open again, and the discount is
     * offered once, not once more.
     */
    readonly grantedCents?: number
  },
  holiday: (on: IsoDate) => boolean,
): string | null {
  if (payment.discountCents === 0) {
    return null
  }

  const named = invoice.number ?? ''
  const offered = cashDiscountOnDay(invoice.paymentTerm, payment.receivedOn, holiday)

  if (offered === null) {
    return invoice.paymentTerm?.cashDiscounts.some((discount) => discount.until !== null)
      ? `Die Skontofrist der Rechnung ${named} war am Tag der Zahlung abgelaufen. Der Rest bleibt offen.`
      : `Die Rechnung ${named} bietet kein Skonto an.`
  }

  // A part that came in after the last day was paid late, and the discount
  // is for paying all of it in time.
  if (
    payment.paidLastOn !== undefined &&
    payment.paidLastOn !== null &&
    offered.until !== null &&
    payment.paidLastOn > cashDiscountLastDay(offered.until, holiday)
  ) {
    return `Ein Teil der Rechnung ${named} ist nach dem letzten Tag der Skontofrist eingegangen. Der Rest bleibt offen.`
  }

  const granted = payment.grantedCents ?? 0

  // Once for an invoice, also where less than offered was taken the first
  // time: a payment beside it that was taken back leaves no second discount.
  if (granted > 0) {
    return `Für die Rechnung ${named} ist schon ${euros.format(granted / 100)} Skonto gewährt, und Skonto gibt es je Rechnung einmal.`
  }

  if (payment.discountCents > (offered.amountCents ?? 0)) {
    return `Die Rechnung ${named} bietet höchstens ${euros.format((offered.amountCents ?? 0) / 100)} Skonto an.`
  }

  if (payment.amountCents + payment.discountCents !== payment.openCents) {
    return (
      `Skonto gibt es nur, wenn die Zahlung die Rechnung ${named} damit ausgleicht. ` +
      `Offen sind ${euros.format(payment.openCents / 100)}.`
    )
  }

  return null
}

const euros = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })
