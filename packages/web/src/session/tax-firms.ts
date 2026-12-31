import type { TaxFirmScope, TaxFirmState } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/** The tax firms that may read along (#351). */

export interface TaxFirm {
  readonly id: string
  readonly name: string
  readonly scopes: readonly TaxFirmScope[]
  readonly state: TaxFirmState
  readonly invitedUntil: string
  readonly connectedAt: string | null
  readonly lastAccessAt: string | null
  readonly endedAt: string | null
  readonly endedBecause: 'cut' | 'copied' | null
}

/** An invitation as it is shown this once. */
export interface TaxFirmInvitation {
  readonly id: string
  readonly code: string
  readonly address: string
  readonly until: string
}

export const taxFirmsKey = ['tax-firms'] as const

export function taxFirms(): Promise<readonly TaxFirm[]> {
  return request('/tax-firms')
}

export function inviteTaxFirm(
  name: string,
  scopes: readonly TaxFirmScope[],
): Promise<TaxFirmInvitation> {
  return request('/tax-firms', { method: 'POST', body: JSON.stringify({ name, scopes }) })
}

export function changeTaxFirmScopes(id: string, scopes: readonly TaxFirmScope[]): Promise<void> {
  return request(`/tax-firms/${encodeURIComponent(id)}/scopes`, {
    method: 'PUT',
    body: JSON.stringify({ scopes }),
  })
}

export function cutTaxFirm(id: string): Promise<void> {
  return request(`/tax-firms/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
