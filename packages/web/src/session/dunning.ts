import type { DunningContent, IsoDate } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

import type { OpenInvoice } from './open-items.js'

/** A level of the Mahnwesen of the business (#328). */
export interface DunningLevel {
  readonly position: number
  readonly name: string
  readonly afterDays: number
  readonly termDays: number
  readonly feeConsumerCents: number
}

/** An overdue invoice proposed for its next level. */
export interface Proposal {
  readonly invoice: OpenInvoice
  readonly level: DunningLevel
  readonly reachedLevel: number
  readonly reachedName: string | null
  readonly lastRemindedOn: IsoDate | null
  /** What a reminder of it would ask for on top: fee, interest, flat sum. */
  /** Null while the rules lack the rate it needs: not known yet. */
  readonly claimCents: number | null
  /** The draft of a reminder of it the office is at work on: opened, not written again. */
  readonly draftId: string | null
  /** Whether its last reminder was written by itself and never went out by mail. */
  readonly lastUnsent: boolean
}

export interface Held {
  readonly invoice: OpenInvoice
  readonly reason: string
}

export interface Proposals {
  readonly proposed: readonly Proposal[]
  readonly held: readonly Held[]
}

/** A reminder as the office edits it, with what it asks for. */
export interface Notice {
  readonly levelPosition: number
  readonly levelName: string
  readonly payUntil: IsoDate
  readonly text: string
  readonly invoiceIds: readonly string[]
  readonly figures: DunningContent | null
  /** The reminder a cancellation of a reminder takes back (#1261), null on a reminder. */
  readonly cancels: { readonly number: string; readonly documentDate: IsoDate } | null
}

export function dunningLevels(): Promise<readonly DunningLevel[]> {
  return request<readonly DunningLevel[]>('/dunning/levels')
}

export function saveDunningLevels(
  levels: readonly Omit<DunningLevel, 'position'>[],
): Promise<readonly DunningLevel[]> {
  return request<readonly DunningLevel[]>('/dunning/levels', {
    method: 'PUT',
    body: JSON.stringify({ levels }),
  })
}

export function dunningProposals(): Promise<Proposals> {
  return request<Proposals>('/dunning/proposals')
}

/** Writes the draft of a reminder of these invoices of one customer; its id. */
export function writeReminder(invoiceIds: readonly string[]): Promise<{ readonly id: string }> {
  return request<{ readonly id: string }>('/dunning/notices', {
    method: 'POST',
    body: JSON.stringify({ invoiceIds }),
  })
}

export function reminderNotice(documentId: string): Promise<Notice> {
  return request<Notice>(`/dunning/notices/${encodeURIComponent(documentId)}`)
}

/** What the answer to a change of a reminder names: the words saved, which may be the standard ones of a new level. */
export interface ReminderChanged {
  readonly id: string
  readonly text?: string
}

export function changeReminder(
  documentId: string,
  change: Partial<Pick<Notice, 'levelPosition' | 'payUntil' | 'text'>>,
): Promise<ReminderChanged> {
  return request<ReminderChanged>(`/dunning/notices/${encodeURIComponent(documentId)}`, {
    method: 'PATCH',
    body: JSON.stringify(change),
  })
}

/** Holds an invoice back from dunning with a reason, or lets it go with null. */
export function holdFromDunning(invoiceId: string, reason: string | null): Promise<unknown> {
  return reason === null
    ? request<unknown>(`/dunning/holds/${encodeURIComponent(invoiceId)}`, { method: 'DELETE' })
    : request<unknown>(`/dunning/holds/${encodeURIComponent(invoiceId)}`, {
        method: 'PUT',
        body: JSON.stringify({ reason }),
      })
}

export function setCustomerDunning(
  customerId: string,
  mode: 'proposed' | 'automatic' | 'none',
): Promise<unknown> {
  return request<unknown>(`/dunning/customers/${encodeURIComponent(customerId)}`, {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  })
}

export function customerDunningMode(
  customerId: string,
): Promise<{ readonly mode: 'proposed' | 'automatic' | 'none' }> {
  return request<{ readonly mode: 'proposed' | 'automatic' | 'none' }>(
    `/dunning/customers/${encodeURIComponent(customerId)}`,
  )
}
