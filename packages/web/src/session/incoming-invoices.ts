import type { IsoDate } from '@opengewerk/domain'
import type {
  IncomingDiscount,
  IncomingDiscountStep,
  IncomingInvoiceState,
  IncomingPosition,
  IncomingTax,
  InvoiceParticular,
  SuggestedPosition,
} from '@opengewerk/domain/incoming-invoice'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/**
 * What a business owes its suppliers (#338), on the server only: an invoice is
 * entered, approved and paid at a desk, and no device carries one.
 */

/** An invoice as a list shows it. */
export interface IncomingInvoiceRow {
  readonly id: string
  readonly supplierId: string
  readonly supplierName: string
  readonly number: string
  readonly creditNote: boolean
  readonly issuedOn: IsoDate
  readonly receivedOn: IsoDate
  readonly dueOn: IsoDate | null
  readonly discounts: readonly IncomingDiscount[]
  readonly grossCents: number
  readonly state: IncomingInvoiceState
  /** Counted up with every change: a step names the one its page showed. */
  readonly version: number
  /** What is left to pay, or null while nothing is owed yet, or no more. */
  readonly openCents: number | null
  /** Whether its day to pay is over: due on a day off, that is the next working day. */
  readonly overdue: boolean
}

/** An approved invoice in the order to pay them. */
export interface ProposedPayment extends IncomingInvoiceRow {
  readonly openCents: number
  readonly discountCents: number
  readonly discountUntil: IsoDate | null
  readonly payBy: IsoDate | null
}

export interface IncomingPaymentView {
  readonly id: string
  readonly paidOn: IsoDate
  readonly amountCents: number
  readonly discountCents: number
  readonly cancelledAt: string | null
  /** The line of the cash book, for one that was paid out of the cash (#1324). */
  readonly cashNumber: number | null
}

export interface IncomingInvoiceView extends IncomingInvoiceRow {
  readonly suppliedOn: IsoDate | null
  readonly receivedInvoiceId: string | null
  readonly fileName: string | null
  readonly particulars: readonly InvoiceParticular[]
  readonly netCents: number
  readonly taxCents: number
  readonly reason: string | null
  readonly createdBy: string | null
  readonly createdAt: string
  readonly decidedBy: string | null
  readonly decidedAt: string | null
  readonly positions: readonly (IncomingPosition & {
    readonly jobNumber: string | null
    readonly jobDesignation: string | null
  })[]
  readonly payments: readonly IncomingPaymentView[]
  /** The discounts with the last day to pay for each, the highest first. */
  readonly discountSteps: readonly IncomingDiscountStep[]
  /** What the invoice does not show, without which no tax is deducted. */
  readonly missing: readonly InvoiceParticular[]
  /** Whether its tax is not deducted for that. */
  readonly taxWithheld: boolean
  /** Whether a file put to it is checked for viruses on this instance (#340). */
  readonly scanned: boolean
}

export interface IncomingAccount {
  readonly number: string
  readonly name: string
  readonly taxes: readonly IncomingTax[]
}

/** What the form starts from, with the values of an e-invoice where it is entered from one. */
export interface IncomingInvoiceForm {
  readonly chart: string | null
  readonly rates: { readonly standard: number; readonly reduced: number }
  readonly suppliers: readonly { readonly id: string; readonly name: string }[]
  readonly accounts: readonly IncomingAccount[]
  readonly proposed: Readonly<Record<IncomingTax, string>> | null
  /** The file of a mail the invoice is entered from (#339). */
  readonly mailed: {
    readonly id: string
    readonly name: string
    readonly receivedOn: IsoDate
  } | null
  readonly suggestion: {
    readonly receivedInvoiceId: string
    readonly supplierId: string | null
    readonly sellerName: string | null
    readonly number: string | null
    readonly creditNote: boolean
    readonly issuedOn: IsoDate | null
    readonly suppliedOn: IsoDate | null
    readonly receivedOn: IsoDate
    readonly dueOn: IsoDate | null
    readonly discounts: readonly IncomingDiscount[]
    readonly particulars: readonly InvoiceParticular[]
    readonly positions: readonly SuggestedPosition[]
    /** What somebody has to look at before the values are taken. */
    readonly notes: readonly string[]
  } | null
}

/** What the form sends. */
export interface IncomingInvoiceInput {
  readonly supplierId: string
  readonly receivedInvoiceId: string | null
  readonly mailboxFileId?: string
  readonly number: string
  readonly creditNote: boolean
  readonly issuedOn: string
  readonly suppliedOn: string | null
  readonly receivedOn: string
  readonly dueOn: string | null
  readonly discounts: readonly IncomingDiscount[]
  readonly particulars: readonly InvoiceParticular[]
  readonly positions: readonly IncomingPosition[]
}

export const incomingInvoicesKey = ['incoming-invoices'] as const

const path = '/incoming-invoices'
const one = (id: string) => `${path}/${encodeURIComponent(id)}`

export function incomingInvoices(
  page: number,
  state: IncomingInvoiceState | null,
): Promise<{ readonly invoices: readonly IncomingInvoiceRow[]; readonly more: boolean }> {
  return request(`${path}?page=${String(page)}${state === null ? '' : `&state=${state}`}`)
}

export function paymentProposal(): Promise<readonly ProposedPayment[]> {
  return request(`${path}/proposal`)
}

/** What the form starts from; `received` an e-invoice, `mailed` a file that came by mail (#339). */
export function incomingInvoiceForm(
  received: string | null,
  mailed: string | null = null,
): Promise<IncomingInvoiceForm> {
  return request(
    `${path}/form${
      received !== null
        ? `?received=${encodeURIComponent(received)}`
        : mailed !== null
          ? `?mailed=${encodeURIComponent(mailed)}`
          : ''
    }`,
  )
}

export function incomingInvoice(id: string): Promise<IncomingInvoiceView> {
  return request(one(id))
}

export function enterIncomingInvoice(
  input: IncomingInvoiceInput,
): Promise<{ readonly id: string }> {
  return request(path, { method: 'POST', body: JSON.stringify(input) })
}

export function changeIncomingInvoice(
  id: string,
  version: number,
  input: IncomingInvoiceInput,
): Promise<{ readonly id: string }> {
  return request(one(id), { method: 'PUT', body: JSON.stringify({ ...input, version }) })
}

export function approveIncomingInvoice(id: string, version: number): Promise<unknown> {
  return request(`${one(id)}/approval`, { method: 'POST', body: JSON.stringify({ version }) })
}

export function rejectIncomingInvoice(
  id: string,
  version: number,
  reason: string,
): Promise<unknown> {
  return request(`${one(id)}/rejection`, {
    method: 'POST',
    body: JSON.stringify({ version, reason }),
  })
}

export function cancelIncomingInvoice(
  id: string,
  version: number,
  reason: string,
): Promise<unknown> {
  return request(`${one(id)}/cancellation`, {
    method: 'POST',
    body: JSON.stringify({ version, reason }),
  })
}

/**
 * Records a payment. `version` is that of the invoice on the screen: sent
 * again after a lost answer it is refused once the first one arrived, and the
 * invoice read afresh shows the payment.
 */
export function payIncomingInvoice(
  id: string,
  payment: {
    readonly version: number
    readonly paidOn: string
    readonly amountCents: number
    readonly discountCents: number
    readonly from: 'bank' | 'cash'
    /** Lets the invoice through in the same step (#1324). */
    readonly approve?: true
  },
): Promise<unknown> {
  return request(`${one(id)}/payments`, { method: 'POST', body: JSON.stringify(payment) })
}

export function cancelIncomingPayment(id: string, paymentId: string): Promise<unknown> {
  return request(`${one(id)}/payments/${encodeURIComponent(paymentId)}/cancellation`, {
    method: 'POST',
    body: '{}',
  })
}

/** Puts the paper of an invoice to it, a PDF or a picture. */
export function attachIncomingFile(
  id: string,
  version: number,
  file: File,
): Promise<{ readonly id: string }> {
  return request(`${one(id)}/file?version=${String(version)}`, {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
  })
}

export function incomingFileOf(id: string): Promise<RequestedFile> {
  return requestFile(`${one(id)}/file`, 'application/pdf, image/*, application/octet-stream')
}
