import type { Chart, JournalEntryKind, JournalSide } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/** A line of a booking as the journal shows it, with the name of its account. */
export interface JournalLineView {
  readonly account: string
  readonly side: JournalSide
  readonly sideLabel: string
  readonly amountCents: number
  readonly taxKey: string | null
  /** The name of the account in the chart, or of the business's own; null where neither knows it. */
  readonly name: string | null
}

export interface JournalEntryView {
  readonly id: string
  readonly number: number
  readonly year: number
  readonly kind: JournalEntryKind
  readonly kindLabel: string
  readonly bookedOn: string
  readonly documentDate: string
  readonly text: string
  /** The customer an opening is about (#1291), as long as he is in the lists. */
  readonly customerId: string | null
  readonly customerName: string | null
  /** The booking a reversal cancels. */
  readonly reverses: string | null
  /** The reversal that cancels this booking, in whichever month it stands. */
  readonly reversedBy: { readonly year: number; readonly number: number } | null
  readonly lines: readonly JournalLineView[]
}

/** A month of the journal of the business (#321). */
export interface JournalView {
  readonly chart: Chart | null
  readonly period: { readonly year: number; readonly month: number; readonly label: string }
  readonly closed: boolean
  readonly closedAt: string | null
  readonly months: readonly {
    readonly month: number
    readonly label: string
    readonly closed: boolean
  }[]
  readonly entries: readonly JournalEntryView[]
}

/** A line as the form sends it. */
export interface JournalLineDraft {
  readonly account: string
  readonly side: JournalSide
  readonly amountCents: number
}

const path = '/journal'

export function journalMonth(year: number, month: number): Promise<JournalView> {
  return request<JournalView>(`${path}?year=${String(year)}&month=${String(month)}`)
}

/** An opening booking, or one by hand (#341); answers with the month it went into. */
export function bookEntry(
  kind: 'opening' | 'manual',
  draft: {
    /** The chart the screen showed; the server books in no other. */
    readonly chart: Chart
    readonly bookedOn: string
    readonly text: string
    readonly lines: readonly JournalLineDraft[]
    /** The customer the text is about, if it is about one (#1291). */
    readonly customerId?: string
  },
): Promise<JournalView> {
  return request<JournalView>(`${path}/${kind}`, { method: 'POST', body: JSON.stringify(draft) })
}

/** The reversal of an opening booking or of one by hand on a day; answers with the month it went into. */
export function reverseBooking(id: string, bookedOn: string): Promise<JournalView> {
  return request<JournalView>(`${path}/${encodeURIComponent(id)}/reversal`, {
    method: 'POST',
    body: JSON.stringify({ bookedOn }),
  })
}

/** Closes a month that is over. */
export function closeMonth(year: number, month: number): Promise<JournalView> {
  return request<JournalView>(`${path}/periods`, {
    method: 'POST',
    body: JSON.stringify({ year, month }),
  })
}
