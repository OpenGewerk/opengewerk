import type { Chart } from '@opengewerk/domain'
import { linkTo, request } from '@opengewerk/platform-web/sync'

/** The monthly business analysis (BWA, #343), worked out on the server. */

export type AnalysisSpan = 'month' | 'before' | 'yearBefore' | 'total' | 'totalBefore'

export interface AnalysisRowView {
  readonly key: string
  readonly label: string
  readonly result: boolean
  readonly cents: Readonly<Record<AnalysisSpan, number>>
  /** Its share of the output of the month in tenths of a percent, or null without any. */
  readonly share: number | null
}

export interface MonthlyAnalysisView {
  readonly period: { readonly year: number; readonly month: number; readonly label: string }
  readonly chart: Chart | null
  /** The spans there are books for. */
  readonly shown: readonly AnalysisSpan[]
  readonly rows: readonly AnalysisRowView[]
  readonly outside: readonly {
    readonly account: string
    readonly name: string | null
    readonly cents: Readonly<Record<AnalysisSpan, number>>
  }[]
  /** Whether a payment from before the journal is still to be booked, and may be missing. */
  readonly pending: boolean
}

export const monthlyAnalysesKey = ['monthly-analyses'] as const

const address = (month: string) => `/monthly-analyses/${month}`

export function monthlyAnalysis(month: string): Promise<MonthlyAnalysisView> {
  return request(address(month))
}

/** Where the PDF of a month comes from; the server prints it. */
export const analysisPdf = (month: string): string => linkTo(`${address(month)}/pdf`)
