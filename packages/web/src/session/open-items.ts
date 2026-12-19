import type {
  DocumentKind,
  IsoDate,
  OpenItemState,
  Payment,
  PaymentAccount,
  Share,
} from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

import type { Spread } from './documents.js'

/** An open invoice in the list of open items (#327). */
export interface OpenInvoice {
  readonly documentId: string
  readonly number: string | null
  readonly kind: DocumentKind
  readonly customerId: string
  readonly customerName: string
  readonly documentDate: IsoDate
  readonly dueOn: IsoDate | null
  readonly billedCents: number
  readonly receivedCents: number
  readonly openCents: number
  readonly state: OpenItemState
  readonly overdueDays: number | null
  /**
   * The cash discount it offers (#329): its amount and the last day a payment
   * takes it, past a weekend or a holiday already. Null for none.
   */
  readonly cashDiscount: { readonly amountCents: number; readonly lastDay: IsoDate } | null
}

/** What is left of a payment as the credit of its customer. */
export interface Credit {
  readonly paymentId: string
  readonly customerId: string
  readonly customerName: string
  readonly receivedOn: IsoDate
  readonly paymentCents: number
  readonly creditCents: number
  /** Where the payment went, which its reversal opens again. */
  readonly spread: Spread
  /** Whether its customer is restricted on a request for deletion: then it is only paid back (#1169). */
  readonly restricted: boolean
  /** Whether the payment went to an invoice too; the spread of a restricted customer's names none. */
  readonly onInvoice: boolean
  /** Whether a final invoice takes off what it paid, which keeps it from its reversal. */
  readonly keptByFinal: boolean
  /** The account it came in on; one in cash is reversed in the cash book (#336). Missing from an older server. */
  readonly account?: PaymentAccount
}

/** One payment of a customer as the file of the customer lists it (#1165). */
export interface CustomerPayment extends Credit {
  /** The day it was reversed, null while it stands. */
  readonly reversedOn: IsoDate | null
  /** Reversed in the cash book after a refund, which stayed (#1318); missing from an older server. */
  readonly refundsKept?: boolean
}

/** Every payment of one customer, newest first, also settled and reversed ones. */
export function customerPayments(customerId: string): Promise<readonly CustomerPayment[]> {
  return request<readonly CustomerPayment[]>(
    `/payments?customerId=${encodeURIComponent(customerId)}`,
  )
}

/**
 * A claim on a customer (#1318): what was paid back of a payment the cash
 * book reversed since, less what credits of his covered of it.
 */
export interface Claim {
  /** The reversed payment the refund came from. */
  readonly paymentId: string
  readonly customerId: string
  readonly customerName: string
  /** The day that payment came in. */
  readonly receivedOn: IsoDate
  readonly reversedOn: IsoDate
  readonly refundedCents: number
  /** What is still owed. */
  readonly openCents: number
  readonly restricted: boolean
}

export interface OpenItems {
  readonly invoices: readonly OpenInvoice[]
  readonly credits: readonly Credit[]
  /** Missing from an older server, which keeps no refund after a reversal. */
  readonly claims?: readonly Claim[]
  /** The number of the bank account a payment books on, null before the business chose its chart. */
  readonly bankAccount: string | null
}

/**
 * The open items of the business, or of one customer, as the server holds
 * them. On the server only, like the payments: they are recorded in the office
 * with a connection.
 */
export async function openItems(customerId?: string): Promise<OpenItems> {
  const answer = await request<OpenItems>(
    `/payments/open-items${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ''}`,
  )

  // An answer without its lists is no empty list: read as one, a payment
  // would go wholly to the credit.
  if (
    !Array.isArray(answer?.invoices) ||
    !Array.isArray(answer.credits) ||
    (answer.claims !== undefined && !Array.isArray(answer.claims))
  ) {
    throw new Error('Die offenen Posten kamen unvollständig an.')
  }

  return answer
}

/** Records a payment of a customer, spread over its open invoices; the rest is its credit. */
export function recordPayment(payment: {
  readonly customerId: string
  readonly amountCents: number
  readonly receivedOn: IsoDate
  readonly shares: readonly Share[]
  /** Drawn once per form: sent again after a lost answer, it records once. */
  readonly key: string
}): Promise<{ readonly payment: Payment }> {
  return request<{ readonly payment: Payment }>('/payments', {
    method: 'POST',
    body: JSON.stringify(payment),
  })
}

/** Sets a credit off against an open invoice of the same customer. */
export function setOffCredit(
  paymentId: string,
  setOff: {
    readonly documentId: string
    readonly amountCents: number
    readonly on: IsoDate
    readonly key: string
  },
): Promise<unknown> {
  return request(`/payments/${encodeURIComponent(paymentId)}/set-offs`, {
    method: 'POST',
    body: JSON.stringify(setOff),
  })
}

/** Sets a credit off against a claim on the same customer (#1318). */
export function setOffClaim(
  paymentId: string,
  setOff: {
    readonly claimPaymentId: string
    readonly amountCents: number
    readonly on: IsoDate
    readonly key: string
  },
): Promise<unknown> {
  return request(`/payments/${encodeURIComponent(paymentId)}/claim-set-offs`, {
    method: 'POST',
    body: JSON.stringify(setOff),
  })
}

/** Records what a customer paid back of a claim on him; it covers the claim at once (#1318). */
export function repayClaim(
  claimPaymentId: string,
  repayment: { readonly amountCents: number; readonly receivedOn: IsoDate; readonly key: string },
): Promise<unknown> {
  return request(`/payments/${encodeURIComponent(claimPaymentId)}/repayments`, {
    method: 'POST',
    body: JSON.stringify(repayment),
  })
}

/** Records that a credit was paid back from the bank. */
export function refundCredit(
  paymentId: string,
  refund: { readonly amountCents: number; readonly on: IsoDate; readonly key: string },
): Promise<unknown> {
  return request(`/payments/${encodeURIComponent(paymentId)}/refunds`, {
    method: 'POST',
    body: JSON.stringify(refund),
  })
}

/**
 * Reverses a payment recorded by mistake, as a whole. With the credit the
 * person saw when they confirmed, so that a set-off or refund since then is
 * not reversed unseen.
 */
export function reversePayment(
  paymentId: string,
  confirmed: { readonly creditCents: number; readonly releasedCents?: number },
): Promise<Payment> {
  return request<Payment>(`/payments/${encodeURIComponent(paymentId)}/reversal`, {
    method: 'POST',
    body: JSON.stringify(confirmed),
  })
}
