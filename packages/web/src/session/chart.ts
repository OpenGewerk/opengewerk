import type { Chart } from '@opengewerk/domain'
import { request } from '@opengewerk/platform-web/sync'

/** Where an account goes in the reports, in the words of the screen. */
export interface AccountPlacementWords {
  readonly kind: string
  readonly euer: string | null
  readonly bwa: string | null
  readonly vat: string | null
}

/** An account OpenGewerk books. */
export type ChartAccountView = AccountPlacementWords & {
  readonly number: string
  readonly name: string
}

export type OwnAccountView = AccountPlacementWords & {
  readonly id: string
  readonly number: string
  readonly name: string
}

/**
 * The chart of accounts of the business (#320). Without a chart, no accounts:
 * which there are depends on it.
 */
export interface ChartView {
  readonly chart: Chart | null
  readonly accounts: readonly ChartAccountView[]
  readonly own: readonly OwnAccountView[]
}

const path = '/settings/chart'

export function chartOfAccounts(): Promise<ChartView> {
  return request<ChartView>(path)
}

export function chooseChart(chart: Chart): Promise<ChartView> {
  return request<ChartView>(path, { method: 'PUT', body: JSON.stringify({ chart }) })
}

export function createOwnAccount(number: string, name: string): Promise<ChartView> {
  return request<ChartView>(`${path}/accounts`, {
    method: 'POST',
    body: JSON.stringify({ number, name }),
  })
}

export function renameOwnAccount(id: string, name: string): Promise<ChartView> {
  return request<ChartView>(`${path}/accounts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export function removeOwnAccount(id: string): Promise<ChartView> {
  return request<ChartView>(`${path}/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
