import type { ProcedureNotes } from '@opengewerk/domain'
import { request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/** The documentation of the procedures (#346): its versions and what the business wrote. */

export interface ProcedureVersion {
  readonly id: string
  readonly number: number
  /** Which sections differ from the version before; none on the first. */
  readonly changed: readonly string[]
  /** The version of the application that wrote it. */
  readonly program: string | null
  readonly createdAt: string
}

export interface ProcedureDocumentation {
  readonly notes: ProcedureNotes
  readonly versions: readonly ProcedureVersion[]
}

export const proceduresKey = ['procedure-documentation'] as const

export function procedures(): Promise<ProcedureDocumentation> {
  return request('/procedure-documentation')
}

/** Keeps the texts handed in; one that is left out stays as it is. */
export function keepProcedureNotes(notes: Partial<ProcedureNotes>): Promise<unknown> {
  return request('/procedure-documentation/notes', { method: 'PUT', body: JSON.stringify(notes) })
}

/** Compares now; the number of the new version, or null where nothing changed. */
export function compareProcedures(): Promise<{ readonly number: number | null }> {
  return request('/procedure-documentation/versions', { patient: true, method: 'POST', body: '{}' })
}

export function procedurePdf(id: string): Promise<RequestedFile> {
  return requestFile(
    `/procedure-documentation/versions/${encodeURIComponent(id)}/pdf`,
    'application/pdf',
  )
}
