import type { DocumentKind, InquiryState, InquirySubject, IsoDate } from '@opengewerk/domain'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/**
 * The documents of the books for somebody who does not work here, the
 * questions about them and what was shown to whom (#326). On the server
 * only: nothing of it lies on the computer of the tax adviser.
 */

export interface BookDocument {
  readonly id: string
  readonly kind: DocumentKind
  readonly number: string
  readonly documentDate: IsoDate
  readonly recipient: string
  readonly grossCents: number
  /** Whether its customer is restricted: whose it is and the document are not shown. */
  readonly restricted: boolean
  /** How many questions about it nobody closed. */
  readonly inquiries: number
}

export interface Inquiry {
  readonly id: string
  readonly subject: InquirySubject
  readonly subjectId: string
  /** The number of the document, and for an incoming invoice its supplier. */
  readonly about: string
  readonly body: string
  readonly state: InquiryState
  readonly askedBy: string
  readonly askedAt: string
  /** Whether the person signed in asked it, or somebody of the same firm. */
  readonly mine: boolean
  /** Whether they may close it: somebody of the side that asked. */
  readonly closable: boolean
  readonly answers: readonly {
    readonly id: string
    readonly body: string
    readonly writtenBy: string
    readonly writtenAt: string
  }[]
}

export interface AccessEntry {
  readonly id: string
  readonly who: string
  readonly at: string
  readonly method: string
  readonly path: string
  readonly statusCode: number
  readonly resourceType: string
  readonly resourceId: string | null
}

export const booksKey = ['books'] as const
export const inquiriesKey = ['inquiries'] as const
export const accessLogKey = ['access-log'] as const

export function bookDocuments(
  page: number,
): Promise<{ readonly documents: readonly BookDocument[]; readonly more: boolean }> {
  return request(`/books/documents?page=${String(page)}`)
}

export function bookDocument(id: string): Promise<BookDocument> {
  return request(`/books/documents/${encodeURIComponent(id)}`)
}

/** The document as it was issued: the picture, or the data of the e-invoice. */
export function bookFile(id: string, kind: 'pdf' | 'xrechnung'): Promise<RequestedFile> {
  return requestFile(
    `/books/documents/${encodeURIComponent(id)}/${kind}`,
    kind === 'pdf' ? 'application/pdf' : 'application/xml',
  )
}

/** The questions nobody closed, or all of them. */
export function inquiries(show: 'open' | 'all'): Promise<readonly Inquiry[]> {
  return request(`/inquiries?show=${show}`)
}

/** Every question about one document. */
export function inquiriesAbout(id: string): Promise<readonly Inquiry[]> {
  return request(`/inquiries?about=${encodeURIComponent(id)}`)
}

export function ask(subject: InquirySubject, id: string, body: string): Promise<unknown> {
  return request('/inquiries', { method: 'POST', body: JSON.stringify({ subject, id, body }) })
}

export function answerInquiry(id: string, body: string): Promise<unknown> {
  return request(`/inquiries/${encodeURIComponent(id)}/answers`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export function closeInquiry(id: string): Promise<unknown> {
  return request(`/inquiries/${encodeURIComponent(id)}/closed`, { method: 'PUT', body: '{}' })
}

export function accessLog(
  page: number,
): Promise<{ readonly entries: readonly AccessEntry[]; readonly more: boolean }> {
  return request(`/access-log?page=${String(page)}`)
}
