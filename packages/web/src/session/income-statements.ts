import type { Chart } from '@opengewerk/domain'
import { linkTo, request } from '@opengewerk/platform-web/sync'

/** The profit of a year as receipts less expenses (EÜR, #341), worked out on the server. */

interface SumLine {
  readonly line: number
  readonly field: string
}

export interface IncomeLineView {
  readonly line: number
  readonly section: string
  readonly label: string
  readonly field: string
  readonly cents: number
  readonly nondeductibleField: string | null
  readonly nondeductibleCents: number
}

export interface IncomeStatementView {
  readonly lines: readonly IncomeLineView[]
  readonly incomeCents: number
  readonly expenseCents: number
  readonly profitCents: number
  readonly withdrawalsCents: number
  readonly contributionsCents: number
  readonly outside: readonly {
    readonly account: string
    readonly name: string | null
    readonly cents: number
  }[]
}

export interface IncomeYear {
  readonly year: number
  readonly chart: Chart | null
  /** The form of the year, or null where it is not on board. */
  readonly form: {
    readonly name: string
    readonly source: string
    readonly url: string
    readonly incomeLine: SumLine
    readonly expenseLine: SumLine
    readonly withdrawals: SumLine
    readonly contributions: SumLine
  } | null
  readonly statement: IncomeStatementView | null
  /** Whether payments from before are still to be booked or worked out, and may be missing. */
  readonly pending: boolean
}

export const incomeStatementsKey = ['income-statements'] as const

export function incomeYear(year: number): Promise<IncomeYear> {
  return request(`/income-statements/${String(year)}`)
}

/** Where the PDF of a year comes from; the server prints it. */
export const incomeStatementPdf = (year: number): string =>
  linkTo(`/income-statements/${String(year)}/pdf`)
