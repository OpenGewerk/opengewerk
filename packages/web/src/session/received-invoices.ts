import type { IsoDate } from '@opengewerk/domain'
import type {
  InvoiceFinding,
  InvoiceSyntax,
  ReceivedInvoice,
} from '@opengewerk/domain/received-invoice'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/**
 * The e-invoices a business received (#337), on the server only: a file is
 * taken in at a desk and read there, and no device carries one.
 */

/** An invoice as the list shows it. */
export interface ReceivedInvoiceRow {
  readonly id: string
  readonly fileName: string
  readonly container: 'xml' | 'pdf'
  readonly syntax: InvoiceSyntax
  readonly type: string | null
  readonly number: string | null
  readonly sellerName: string | null
  readonly issuedOn: IsoDate | null
  readonly dueOn: IsoDate | null
  readonly currency: string | null
  readonly grossCents: number | null
  readonly payableCents: number | null
  /** How many things the rules found when it was taken in. */
  readonly findingCount: number
  readonly receivedAt: string
  readonly createdBy: string | null
}

export interface ReceivedInvoiceView extends ReceivedInvoiceRow {
  readonly findings: readonly InvoiceFinding[]
  readonly fileSha256: string
  /** The invoice it was entered as (#338), while that one counts. */
  readonly incomingInvoiceId: string | null
  /** Other invoices of the same seller with the same number. */
  readonly sameNumber: readonly {
    readonly id: string
    readonly issuedOn: IsoDate | null
    readonly grossCents: number | null
    readonly currency: string | null
    readonly receivedAt: string
  }[]
  /** What the original says, read from it when asked. */
  readonly invoice: ReceivedInvoice
}

export interface ReceivedInvoicePage {
  /** Whether files are checked for viruses on this instance (#340). */
  readonly scanned: boolean
  readonly invoices: readonly ReceivedInvoiceRow[]
  readonly more: boolean
}

export const receivedInvoicesKey = ['received-invoices'] as const

const path = '/received-invoices'
const one = (id: string) => `${path}/${encodeURIComponent(id)}`

export function receivedInvoices(page: number): Promise<ReceivedInvoicePage> {
  return request<ReceivedInvoicePage>(`${path}?page=${String(page)}`)
}

export function receivedInvoice(id: string): Promise<ReceivedInvoiceView> {
  return request<ReceivedInvoiceView>(one(id))
}

/** Takes a file in as it is; `already` where the same file came before. */
export function takeInvoiceIn(
  file: File,
): Promise<{ readonly id: string; readonly already: boolean }> {
  return request(path, {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
  })
}

export function originalOf(id: string): Promise<RequestedFile> {
  return requestFile(`${one(id)}/original`, 'application/octet-stream, application/pdf')
}

export function attachmentOf(id: string, place: number): Promise<RequestedFile> {
  return requestFile(`${one(id)}/attachments/${String(place)}`, '*/*')
}
