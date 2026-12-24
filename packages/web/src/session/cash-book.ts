import type {
  CashEntryKind,
  CashReceiptTax,
  IsoDate,
  WrittenCashEntryKind,
} from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'
import type { OpenInvoice } from './open-items.js'

/**
 * The cash book of #336, on the server only, like the payments: a line is
 * written in the office with a connection, and nothing on site reads it.
 */

/** A line as the screen shows it, with the balance after it. */
export interface CashBookLine {
  readonly id: string
  readonly number: number
  readonly kind: CashEntryKind
  readonly label: string
  readonly on: IsoDate
  readonly amountCents: number
  readonly text: string
  readonly tax: CashReceiptTax | null
  readonly paymentId: string | null
  readonly noteId: string | null
  /** The supplier whose invoice the line paid (#1324), or null. */
  readonly supplierName: string | null
  /** The customer a line without an invoice is about (#1291), as long as he is in the lists. */
  readonly customerId: string | null
  readonly customerName: string | null
  readonly reverses: string | null
  readonly reversedBy: string | null
  readonly invoiceNumber: string | null
  readonly balanceCents: number
}

/** Cash a technician noted at a job and the office has not taken. */
export interface OpenCashNote {
  readonly id: string
  readonly jobId: string
  readonly amountCents: number
  readonly receivedAt: string
  readonly createdBy: string | null
  readonly customerId: string
  /** The version shown, which taking it names (#1321). */
  readonly version: number
}

/** An opening booking on the cash account, or its reversal, in the month, with the balance after it. */
export interface CashOpening {
  readonly on: IsoDate
  readonly amountCents: number
  readonly balanceCents: number
}

export interface CashBookMonth {
  readonly month: string
  readonly openingCents: number
  readonly lines: readonly CashBookLine[]
  /** Stands before the lines of its day; missing from an older server. */
  readonly openings?: readonly CashOpening[]
  /** The first month with a line or an opening, or null. */
  readonly firstMonth?: string | null
  readonly todayCents: number
  readonly notes: readonly OpenCashNote[]
}

export const cashBookKey = ['cash-book'] as const

export function cashBook(month: string): Promise<CashBookMonth> {
  return request<CashBookMonth>(`/cash-book?month=${encodeURIComponent(month)}`)
}

export function writeCashEntry(entry: {
  readonly kind: WrittenCashEntryKind
  readonly on: IsoDate
  readonly amountCents: number
  readonly text: string
  readonly tax?: CashReceiptTax
  readonly documentId?: string
  readonly customerId?: string
  /** Drawn once by the form, so that a line sent again is written once. */
  readonly key: string
}): Promise<unknown> {
  return request('/cash-book', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  })
}

export function reverseCashEntry(id: string): Promise<unknown> {
  return request(`/cash-book/${encodeURIComponent(id)}/reversal`, { method: 'POST' })
}

/**
 * The open invoices the money of a note can go onto (#1289), and whether its
 * customer is restricted on a request for deletion: then no other list shows
 * them, and what goes beyond an invoice is only paid back to him.
 */
export async function cashNoteInvoices(
  id: string,
): Promise<{ readonly restricted: boolean; readonly invoices: readonly OpenInvoice[] }> {
  const answer = await request<{
    readonly restricted: boolean
    readonly invoices: readonly OpenInvoice[]
  }>(`/cash-notes/${encodeURIComponent(id)}/invoices`)

  // An answer without its list is no empty list: read as one, the money would
  // go wholly to the credit.
  if (!Array.isArray(answer?.invoices) || typeof answer.restricted !== 'boolean') {
    throw new Error('Die offenen Rechnungen kamen unvollständig an.')
  }

  return answer
}

export function takeCashNote(
  id: string,
  taking: {
    readonly documentId: string | null
    readonly on: IsoDate
    /** The version of the note the list showed (#1321). */
    readonly version: number
  },
): Promise<unknown> {
  return request(`/cash-notes/${encodeURIComponent(id)}/taking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(taking),
  })
}

/** Removes a note of the person signed in, with a connection. */
export function removeCashNote(id: string): Promise<unknown> {
  return request(`/cash-notes/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
