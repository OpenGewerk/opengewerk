import type { IsoDate } from '@opengewerk/domain'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/** The mailbox a business has its invoices sent to (#339), and what came with a mail and waits. */

export type MailboxSecurity = 'tls' | 'starttls'

export interface MailboxSettings {
  readonly host: string
  readonly port: number
  readonly security: MailboxSecurity
  readonly username: string
  readonly folder: string
}

export interface MailboxView extends MailboxSettings {
  readonly password: 'set' | 'unreadable'
  readonly problem: string | null
  /** Whether it waits for somebody to look at the settings. */
  readonly stopped: boolean
}

export interface MailboxFile {
  readonly id: string
  readonly fileName: string
  /** Why the file was not kept; null for one that waits to be entered. */
  readonly problem: string | null
  readonly sender: string | null
  readonly subject: string | null
  readonly receivedOn: IsoDate
  readonly receivedInvoiceId: string | null
  readonly invoiceNumber: string | null
}

export type MailboxPass =
  | {
      readonly state: 'read'
      readonly invoices: number
      readonly files: number
      /** How often something was left out, with the reason in the list. */
      readonly refused: number
    }
  /** `running` where it goes on longer than anybody waits for the answer. */
  | { readonly state: 'none' | 'busy' | 'stopped' | 'running' }
  | { readonly state: 'failed'; readonly problem: string }

export const invoiceMailboxKey = ['invoice-mailbox'] as const
export const mailboxFilesKey = ['mailbox-files'] as const

const settings = '/settings/invoice-mailbox'

export function invoiceMailbox(): Promise<{
  readonly mailbox: MailboxView | null
  readonly lookedAt: string | null
}> {
  return request(settings)
}

/** Keeps the settings; without a password the one there is stays. */
export function saveInvoiceMailbox(
  values: MailboxSettings & { readonly password: string | null },
): Promise<unknown> {
  return request(settings, { patient: true, method: 'PUT', body: JSON.stringify(values) })
}

export function removeInvoiceMailbox(): Promise<unknown> {
  return request(settings, { method: 'DELETE' })
}

/** Reads the mailbox now and not in five minutes. */
export function readMailboxNow(): Promise<MailboxPass> {
  return request(`${settings}/pass`, { patient: true, method: 'POST', body: '{}' })
}

export function mailboxFiles(): Promise<{
  readonly mailbox: {
    readonly problem: string | null
    readonly stopped: boolean
    /** Whether it is being read right now. */
    readonly reading: boolean
  } | null
  readonly files: readonly MailboxFile[]
  /** Whether others wait behind these. */
  readonly more: boolean
}> {
  return request('/mailbox-files')
}

export function mailboxFileOf(id: string): Promise<RequestedFile> {
  return requestFile(`/mailbox-files/${encodeURIComponent(id)}/file`, 'application/pdf')
}

export function putMailboxFileAway(id: string): Promise<unknown> {
  return request(`/mailbox-files/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** Puts away what was only told, of those that are named. */
export function putMailboxNoticesAway(ids: readonly string[]): Promise<unknown> {
  return request('/mailbox-files/notices/put-away', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
}
