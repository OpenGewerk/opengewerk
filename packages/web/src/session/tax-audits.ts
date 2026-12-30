import type { AuditRow, AuditTableKey, IsoDate } from '@opengewerk/domain'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/** The audits of the tax office (#345), and what the auditor reads of an open one. */

export interface TaxAudit {
  readonly id: string
  readonly from: IsoDate
  readonly until: IsoDate
  /** The last day the auditor has access. */
  readonly openUntil: IsoDate
  readonly closedAt: string | null
  /** When the files were last handed over. */
  readonly exportedAt: string | null
}

export type OpenAudit = Pick<TaxAudit, 'id' | 'from' | 'until' | 'openUntil'>

export interface AuditPage {
  readonly rows: readonly AuditRow[]
  readonly total: number
}

export interface AuditQuestion {
  readonly table: AuditTableKey
  readonly find: string
  readonly sort: string | null
  readonly down: boolean
  readonly page: number
}

export const taxAuditsKey = ['tax-audits'] as const
export const auditDataKey = ['tax-audit-data'] as const

/** How many rows a page of a table has, as the server counts them. */
export const auditPageSize = 100

export function taxAudits(): Promise<readonly TaxAudit[]> {
  return request('/tax-audits')
}

export function setUpTaxAudit(values: {
  readonly from: string
  readonly until: string
  readonly openUntil: string
}): Promise<unknown> {
  return request('/tax-audits', { method: 'POST', body: JSON.stringify(values) })
}

export function closeTaxAudit(id: string): Promise<unknown> {
  return request(`/tax-audits/${encodeURIComponent(id)}/closed`, { method: 'PUT', body: '{}' })
}

/** The files for the auditor, as one ZIP; the server notes when it was made. */
export function taxAuditFiles(id: string): Promise<RequestedFile> {
  return requestFile(`/tax-audits/${encodeURIComponent(id)}/files`, 'application/zip', 'POST')
}

export function openAudits(): Promise<readonly OpenAudit[]> {
  return request('/tax-audit-data')
}

export function auditData(id: string, asked: AuditQuestion): Promise<AuditPage> {
  const query = new URLSearchParams({
    page: String(asked.page),
    ...(asked.find === '' ? {} : { find: asked.find }),
    ...(asked.sort === null ? {} : { sort: asked.sort, down: asked.down ? '1' : '0' }),
  })

  return request(`/tax-audit-data/${encodeURIComponent(id)}/${asked.table}?${query.toString()}`)
}
