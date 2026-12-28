import type {
  DeductionContent,
  DocumentKind,
  EInvoiceStatus,
  IsoDate,
  MailOccasion,
  MissingDetail,
  Payment,
  PaymentAccount,
  RecordState,
  RecurringChange,
  SnippetPurpose,
} from '@opengewerk/domain'
import { linkTo, RequestRefused, request } from '@opengewerk/platform-web/sync'

/**
 * The calls about documents that go straight to the server instead of into
 * the outbox.
 *
 * Each for a reason the outbox cannot serve. A new document is created at the
 * route because that is where its tax treatment is proposed from the customer
 * and the business; through the outbox it would arrive with the default and a
 * small business would write its first quote with tax on it. Issuing hands out
 * a number from a counter. A successor is a head and every line of its
 * predecessor in one transaction, and a cancellation is the same and issued in
 * that transaction too. The deductions of an invoice are read out of what
 * earlier invoices froze, which never travels to a device. The payments on
 * an invoice are recorded at a desk with a connection, and read where the
 * final invoice that takes them off is issued. And the PDF is printed on the
 * server, where the renderer is.
 *
 * Everything else about a document, its fields and its lines, goes through
 * the outbox like any other record, and the screen shows it from there.
 */

export interface NewDocument {
  readonly customerId: string
  readonly jobId: string | null
  readonly siteId: string | null
  readonly installationId: string | null
  readonly kind: DocumentKind
  readonly documentDate: IsoDate
  readonly subject: string | null
}

export function createDocument(values: NewDocument): Promise<RecordState> {
  return request<RecordState>('/documents', { method: 'POST', body: JSON.stringify(values) })
}

/**
 * Issues a document. A final invoice that takes off progress invoices goes
 * with what the office confirmed as received on each of them (#189), in cents
 * and keyed by the number of the progress invoice; the server issues it only
 * when that is what the payments add up to.
 */
export function issueDocument(
  id: string,
  confirmed?: {
    /** What the screen showed as received on each progress invoice, by number. */
    readonly received: Readonly<Record<string, number>>
    /** The cash discount it showed as granted on each, by number (#1226). */
    readonly discounted: Readonly<Record<string, number>>
  },
): Promise<RecordState> {
  return request<RecordState>(`/documents/${encodeURIComponent(id)}/issue`, {
    method: 'POST',
    ...(confirmed === undefined ? {} : { body: JSON.stringify(confirmed) }),
  })
}

/**
 * The progress invoices whose payments an issuing refusal says are not
 * confirmed, by number, or nothing when the refusal was about something else.
 * Somebody recorded or removed a payment after the screen was drawn, and the
 * screen asks again for exactly those.
 */
export function unconfirmedFrom(error: unknown): readonly string[] {
  if (!(error instanceof RequestRefused) || error.status !== 409) {
    return []
  }

  const body = error.body as { confirm?: unknown; unconfirmed?: unknown } | null

  return body?.confirm === 'payments' && Array.isArray(body.unconfirmed)
    ? body.unconfirmed.filter((number): number is string => typeof number === 'string')
    : []
}

/**
 * What an issuing refusal lists as missing, or nothing when the refusal was
 * about something else. Each entry names the paragraph it comes from, which
 * is what makes somebody go and fix the letterhead rather than give up.
 */
export function missingFrom(error: unknown): readonly MissingDetail[] {
  if (!(error instanceof RequestRefused) || error.status !== 422) {
    return []
  }

  const missing = (error.body as { missing?: unknown } | null)?.missing

  return Array.isArray(missing) ? (missing as MissingDetail[]) : []
}

export function makeSuccessor(id: string, kind: DocumentKind): Promise<RecordState> {
  return request<RecordState>(`/documents/${encodeURIComponent(id)}/successors`, {
    method: 'POST',
    body: JSON.stringify({ kind }),
  })
}

/**
 * Makes a Rechnungskorrektur of an issued invoice (#330): a draft with the
 * invoice it corrects and no lines yet. The next exchange brings it down.
 */
export function makeCorrection(
  id: string,
  options: { readonly afterEnd?: boolean } = {},
): Promise<RecordState> {
  return request<RecordState>(`/documents/${encodeURIComponent(id)}/corrections`, {
    method: 'POST',
    body: JSON.stringify(options.afterEnd ? { afterEnd: true } : {}),
  })
}

/**
 * Makes the draft of an invoice over the days a Rechnungskorrektur over the
 * rest of a recurring invoice took back and its contract now runs on for
 * (#1239). The answer is the draft; the next exchange brings its lines.
 */
export function makeRebill(id: string): Promise<RecordState> {
  return request<RecordState>(`/documents/${encodeURIComponent(id)}/rebill`, { method: 'POST' })
}

/**
 * Makes one invoice over every open report of a job (#135), a report for each
 * day of work. Which reports are open is the server's question, asked under a
 * lock; the answer is the invoice, a draft, and the next exchange brings it
 * down with its lines and the rows naming its reports.
 */
export function makeCollectiveInvoice(jobId: string): Promise<RecordState> {
  return request<RecordState>(`/jobs/${encodeURIComponent(jobId)}/collective-invoice`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/**
 * Cancels an issued invoice. The answer is the cancellation invoice, already
 * issued with its number; the invoice itself is `cancelled` from then on, and
 * the next exchange brings both down. `reversing` confirms the payments the
 * server named that go back with a final invoice (#327).
 */
export function cancelDocument(id: string, reversing?: GoingBack): Promise<RecordState> {
  return request<RecordState>(`/documents/${encodeURIComponent(id)}/cancellation`, {
    method: 'POST',
    ...(reversing === undefined ? {} : { body: JSON.stringify(reversing) }),
  })
}

/**
 * The payments a cancellation of a final invoice takes along, as the server
 * named them, with the credit each held then: sent back, they confirm both.
 */
export interface GoingBack {
  readonly reversing: readonly string[]
  readonly credits: Readonly<Record<string, number>>
  /** What of a claim on the customer opens again with each (#1318). Missing from an older server. */
  readonly claims?: Readonly<Record<string, number>>
}

/**
 * The progress invoices a document takes off, read by the server out of what
 * those invoices froze when they were issued. Only the server can answer: the
 * frozen records never travel to a device, and working the figures out again
 * from the lines could deduct an amount that is not the one on the paper.
 */
export function deductionsOf(id: string): Promise<readonly DeductionContent[]> {
  return request<readonly DeductionContent[]>(`/documents/${encodeURIComponent(id)}/deductions`)
}

/** A payment as the card at an invoice shows it: the part of it this invoice got (#327). */
export interface InvoicePayment {
  /** The payment, which is reversed as a whole. */
  readonly id: string
  readonly allocationId: string
  readonly amountCents: number
  /** The cash discount granted with it (#329), zero for none. */
  readonly discountCents: number
  readonly receivedOn: IsoDate
  /** The day the whole payment came in, which a set-off of its credit is not. */
  readonly paymentReceivedOn: IsoDate
  /** The whole payment, which may be more than this invoice got. */
  readonly paymentCents: number
  /** The account it came in on; one in cash is reversed in the cash book (#336). Missing from an older server. */
  readonly account?: PaymentAccount
  /** What Rechnungskorrekturen gave back of it as credit (#330); missing from an older server. */
  readonly releasedCents?: number
  /** Whether it came from a credit set off later. */
  readonly fromCredit: boolean
  /** Where the whole payment went, which its reversal opens again. */
  readonly spread: Spread
}

/** Where a payment went: the invoices it pays and what is left as credit. */
export interface Spread {
  readonly invoices: readonly {
    readonly number: string | null
    readonly amountCents: number
    /** The cash discount granted with it (#329), which its reversal takes back. */
    readonly discountCents?: number
    /** The issued final invoice that takes this one off, which keeps the payment from its reversal. */
    readonly takenOffBy?: string | null
  }[]
  readonly refundedCents: number
  /** What of it covers a claim on the customer (#1318); missing from an older server. */
  readonly claimedCents?: number
  readonly creditCents: number
  /** What Rechnungskorrekturen gave back to it (#330); missing from an older server. */
  readonly releasedCents?: number
}

/** What came in on an invoice, and what the invoice asks for, as the server holds it. */
export interface PaymentsOf {
  readonly payments: readonly InvoicePayment[]
  readonly billedCents: number
  readonly receivedCents: number
  /** The cash discounts granted on it (#329), which settle it as well. */
  readonly discountCents: number
  /**
   * The cash discount it offers (#329): its amount and the last day a payment
   * takes it, past a weekend or a holiday already. Null for none.
   */
  readonly cashDiscount?: { readonly amountCents: number; readonly lastDay: IsoDate } | null
  /** The final invoice that takes this progress invoice off, or null (#327). */
  readonly takenOffBy: string | null
}

/**
 * The payments recorded on an issued invoice, oldest first (#189). On the
 * server only: they are recorded in the office with a connection, and the
 * final invoice that takes them off is issued there too.
 */
export function paymentsOf(id: string): Promise<PaymentsOf> {
  return request<PaymentsOf>(`/documents/${encodeURIComponent(id)}/payments`)
}

/** What an issued invoice asks for and what came in on it, for the list of documents. */
export interface OpenAmount {
  readonly documentId: string
  readonly billedCents: number
  readonly receivedCents: number
}

/** Every issued invoice with something still open (#219), what "Offen" means in the list. */
export function openAmounts(): Promise<readonly OpenAmount[]> {
  return request<readonly OpenAmount[]>('/payments/open')
}

/**
 * Records a payment at an invoice: as far as the invoice is open it pays it,
 * and what is more becomes the customer's credit (#327).
 */
export function recordPayment(
  id: string,
  payment: {
    readonly amountCents: number
    readonly receivedOn: IsoDate
    readonly key: string
    /** The cash discount the customer took (#329); left out for none. */
    readonly discountCents?: number
  },
): Promise<{ readonly payment: Payment }> {
  return request<{ readonly payment: Payment }>(`/documents/${encodeURIComponent(id)}/payments`, {
    method: 'POST',
    body: JSON.stringify(payment),
  })
}

/**
 * Where the PDF of a document is. A plain address rather than a fetch: the
 * browser opens it in a tab of its own, with its own viewer, and the session
 * cookie goes along by itself.
 */
export function pdfAddress(id: string): string {
  return linkTo(`/documents/${encodeURIComponent(id)}/pdf`)
}

/**
 * Which format an invoice goes out in, whether the law already requires the
 * e-invoice, and what each form of it would lack. The server answers, because
 * for an issued invoice only it holds what the invoice froze, and it answers
 * for a draft too, so that a gap shows before the number is spent.
 */
export function eInvoiceOf(id: string): Promise<EInvoiceStatus> {
  return request<EInvoiceStatus>(`/documents/${encodeURIComponent(id)}/e-invoice`)
}

/** Where the XRechnung of an issued invoice is, a download like the PDF. */
export function xrechnungAddress(id: string): string {
  return linkTo(`/documents/${encodeURIComponent(id)}/xrechnung`)
}

/** Where the ZUGFeRD PDF of an issued invoice is, the PDF with the e-invoice inside. */
export function zugferdAddress(id: string): string {
  return linkTo(`/documents/${encodeURIComponent(id)}/zugferd`)
}

/** One message with a document, as the server keeps it. */
export interface DocumentMail {
  readonly id: string
  readonly to: string
  readonly attachment: 'pdf' | 'zugferd' | 'xrechnung' | null
  readonly status: 'pending' | 'sent' | 'failed'
  readonly attempts: number
  readonly lastError: string | null
  readonly sentAt: string | null
  readonly createdAt: string
  readonly requestedBy: string | null
}

/**
 * The messages a document went out with, newest first. Kept on the server,
 * where the outbox is: a message is written and sent there and never travels
 * to a device.
 */
export function mailsOf(id: string): Promise<readonly DocumentMail[]> {
  return request<readonly DocumentMail[]>(`/documents/${encodeURIComponent(id)}/mail`)
}

/**
 * Asks the server to send an issued document to its customer. The answer
 * comes at once and says the message waits; the mail goes out a moment later,
 * or once the mail server answers again. Without an address the customer's
 * is used.
 */
export function sendDocument(id: string, to: string | null): Promise<DocumentMail> {
  return request<DocumentMail>(`/documents/${encodeURIComponent(id)}/mail`, {
    method: 'POST',
    body: JSON.stringify(to === null ? {} : { to }),
  })
}

export interface TextSnippet {
  readonly id: string
  readonly purpose: SnippetPurpose
  readonly title: string
  readonly text: string
  /** For a snippet for mails, the occasion it is the text of (#315). */
  readonly mailOccasion: MailOccasion | null
}

export interface SnippetValues {
  readonly purpose: SnippetPurpose
  readonly title: string
  readonly text: string
  readonly mailOccasion: MailOccasion | null
}

const snippets = '/documents/text-snippets'

/**
 * The texts the office writes once and uses again. Not synced: they are picked
 * at a desk, and what a document takes from one is a copy of its text, which
 * does travel with the document.
 */
export function textSnippets(): Promise<readonly TextSnippet[]> {
  return request<readonly TextSnippet[]>(snippets)
}

export function createSnippet(values: SnippetValues): Promise<TextSnippet> {
  return request<TextSnippet>(snippets, { method: 'POST', body: JSON.stringify(values) })
}

export function updateSnippet(id: string, values: SnippetValues): Promise<TextSnippet> {
  return request<TextSnippet>(`${snippets}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  })
}

export function removeSnippet(id: string): Promise<unknown> {
  return request(`${snippets}/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** What an issued recurring invoice bills after its contract ended (#1040). */
export interface AfterEnd {
  readonly endsOn: IsoDate
  readonly keptDays: number
  readonly allDays: number
  readonly keptCents: number
  readonly backCents: number
  /** What issued corrections of the invoice took back before, net, not reckoned into the rest. */
  readonly earlierCents?: number
}

/**
 * How the end of the contract moved after a Rechnungskorrektur over the rest
 * of an issued recurring invoice (#1239): earlier, and a correction takes back
 * the difference; later or no more within the period, and an invoice bills
 * the days again.
 */
export interface EndMoved {
  readonly kind: 'correction' | 'invoice'
  /** The end that was put right. */
  readonly settledEnd: IsoDate
  /** The number of the document that put it right last, and whether it was a correction or an invoice. */
  readonly settledBy: string | null
  readonly settledKind: 'correction' | 'invoice'
  /** The end of today, null where the contract no longer ends within the period. */
  readonly endsOn: IsoDate | null
  /** What was taken back so far, net. */
  readonly takenCents: number
  /** What is to be taken back after the end of today, net. */
  readonly dueCents: number
  /** What the draft takes back more or bills again, net. */
  readonly differenceCents: number
  /** The days the difference covers. */
  readonly from: IsoDate
  readonly until: IsoDate
  /** The invoice a correction puts right: the recurring invoice or one that billed these days again (#1244). */
  readonly target: { readonly id: string; readonly number: string | null }
  /** What corrections about something else took back of that invoice, net, not reckoned in. */
  readonly earlierCents?: number
  /** Whether, once this step is issued, a further one has an amount to take back. */
  readonly restAfter?: boolean
}

/** What the server says of a recurring invoice. */
export interface RecurringCheck {
  readonly changes: readonly RecurringChange[]
  readonly afterEnd?: AfterEnd | null
  readonly endMoved?: EndMoved | null
}

/**
 * What has changed for a recurring invoice since it was made (#1037): for a
 * draft the values of its contract and customer of today, for an issued one
 * a rate the running version knows otherwise for its day of supply, what it
 * bills after the end of its contract (#1040) and how that end moved after it
 * was put right (#1239).
 */
export function recurringCheck(id: string): Promise<RecurringCheck> {
  return request<RecurringCheck>(`/documents/${encodeURIComponent(id)}/recurring-check`)
}

/** Takes the values of today over into a draft recurring invoice, nothing else. */
export function refreshRecurring(
  id: string,
): Promise<{ readonly applied: readonly RecurringChange[] }> {
  return request<{ readonly applied: readonly RecurringChange[] }>(
    `/documents/${encodeURIComponent(id)}/recurring-refresh`,
    { method: 'POST' },
  )
}

/**
 * Cancels an issued recurring invoice and lays its period out again as a
 * draft with all it had and the day of the maintenance of today. The answer
 * names both.
 */
export function renewRecurring(
  id: string,
): Promise<{ readonly cancellation: RecordState; readonly renewed: RecordState }> {
  return request<{ readonly cancellation: RecordState; readonly renewed: RecordState }>(
    `/documents/${encodeURIComponent(id)}/renewal`,
    { method: 'POST' },
  )
}
