import type { BankProposal, BankRule, CashOnTheWay, Chart, IsoDate } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/** The bank account against the books (#333), as the server keeps it. */

export interface BankLink {
  readonly id: string
  readonly kind: 'payment' | 'refund' | 'incoming_payment' | 'entry'
  readonly amountCents: number
  readonly label: string
  readonly made: boolean
  /** Of a customer whose name is not to be shown any more: the server lets it go for nobody. */
  readonly hidden: boolean
}

export interface BankTransactionRow {
  readonly id: string
  readonly accountId: string
  readonly bookedOn: IsoDate
  readonly amountCents: number
  readonly partnerName: string | null
  readonly partnerIban: string | null
  readonly purpose: string
  readonly ignored: boolean
  readonly openCents: number
  readonly links: readonly BankLink[]
  readonly proposals: readonly BankProposal[]
  /** The lines of the cash book a booking in transit may settle, the nearest first. */
  readonly cashLines: readonly CashOnTheWay[]
}

export interface BankView {
  readonly accounts: readonly {
    readonly id: string
    readonly name: string
    readonly iban: string
  }[]
  readonly transactions: readonly BankTransactionRow[]
  readonly total: number
  readonly openTotal: number
  readonly rules: readonly BankRule[]
  readonly chart: Chart | null
  readonly chargesAccount: string | null
  readonly transitAccount: string | null
  /** Whether a statement is checked for viruses on this instance (#340). */
  readonly scanned: boolean
}

export const bankKey = ['bank'] as const

/** How many transactions one page of the list has, as the server counts them. */
export const bankPageSize = 50

export function bank(show: 'open' | 'all', page: number): Promise<BankView> {
  return request(`/bank?show=${show}&page=${String(page)}`)
}

export function readStatement(
  file: File,
): Promise<{ readonly added: number; readonly known: number }> {
  return request('/bank/statements', {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
  })
}

const one = (id: string) => `/bank/transactions/${encodeURIComponent(id)}`

const post = (path: string, body: object): Promise<unknown> =>
  request(path, { method: 'POST', body: JSON.stringify(body) })

/** With what of it was open there, so that nothing is booked over a change since. */
type Seen = Pick<BankTransactionRow, 'id' | 'openCents'>

/** Books a transaction as its proposal says. */
export function bookProposal({ id, openCents }: Seen, proposal: BankProposal): Promise<unknown> {
  switch (proposal.kind) {
    case 'recorded':
      return post(`${one(id)}/links`, {
        openCents,
        kind: proposal.recorded.kind,
        ids: proposal.recorded.ids,
        ...(proposal.recorded.cashEntryId !== undefined && {
          cashEntryId: proposal.recorded.cashEntryId,
        }),
      })
    case 'receivables':
      return post(`${one(id)}/receivables`, {
        openCents,
        customerId: proposal.customerId,
        shares: proposal.shares.map(({ documentId, openCents, amountCents, discountCents }) => ({
          documentId,
          openCents,
          amountCents,
          discountCents,
        })),
      })
    case 'payables':
      return post(`${one(id)}/payables`, {
        openCents,
        payments: proposal.payments.map(({ invoiceId, openCents, amountCents, discountCents }) => ({
          invoiceId,
          openCents,
          amountCents,
          discountCents,
        })),
      })
    case 'account':
      return post(`${one(id)}/booking`, {
        openCents,
        account: proposal.account,
        text: proposal.text,
        ...(proposal.cashEntryId === undefined ? {} : { cashEntryId: proposal.cashEntryId }),
      })
  }
}

export function bookOnAccount(
  { id, openCents }: Seen,
  booking: {
    readonly account: string
    readonly text: string
    readonly remember: string | null
    /** The line of the cash book it settles, or null for none. */
    readonly cashEntryId: string | null
  },
): Promise<unknown> {
  return post(`${one(id)}/booking`, { openCents, ...booking })
}

export function setIgnored(id: string, ignored: boolean): Promise<unknown> {
  return request(`${one(id)}/ignored`, { method: ignored ? 'PUT' : 'DELETE', body: '{}' })
}

export function letGo(id: string, linkId: string): Promise<unknown> {
  return request(`${one(id)}/links/${encodeURIComponent(linkId)}`, { method: 'DELETE', body: '{}' })
}

export function renameBankAccount(id: string, name: string): Promise<unknown> {
  return request(`/bank/accounts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export function removeBankRule(id: string): Promise<unknown> {
  return request(`/bank/rules/${encodeURIComponent(id)}`, { method: 'DELETE', body: '{}' })
}
