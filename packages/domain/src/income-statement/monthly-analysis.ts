import { type BwaPosition, bwaPositionLabels, type Chart, rangeOf } from '../chart/chart.js'

/**
 * The monthly business analysis (BWA, #343): the turnover of a month less what
 * it cost, group by group down to the preliminary result, as banks and tax
 * advisers read it. Worked out of the journal as it is booked, with the
 * invoice and not with its payment. The layout is OpenGewerk's own; its lines
 * are the usual ones.
 */

/** The spans a row is shown for: the month, what it is held against, and the year so far. */
export const analysisSpans = ['month', 'before', 'yearBefore', 'total', 'totalBefore'] as const

export type AnalysisSpan = (typeof analysisSpans)[number]

type BySpan = Readonly<Record<AnalysisSpan, number>>

/** What moved on an account in each span, debit less credit. */
export interface AccountMoved {
  readonly account: string
  readonly debitCents: BySpan
}

export interface AnalysisRow {
  readonly key: string
  readonly label: string
  /** A result is worked out of the rows above it. */
  readonly result: boolean
  readonly cents: BySpan
}

export interface MonthlyAnalysis {
  readonly rows: readonly AnalysisRow[]
  /** Income and expense without a group, by account: what the owner of a partnership gets on top. */
  readonly outside: readonly { readonly account: string; readonly cents: BySpan }[]
}

const costs = [
  'personnel',
  'premises',
  'operating_taxes',
  'insurance',
  'vehicles',
  'advertising_travel',
  'delivery_costs',
  'depreciation',
  'repairs',
  'other_costs',
] as const satisfies readonly BwaPosition[]

/** The rows in their order: what comes in adds, what it cost takes off, and a result stands between. */
const layout: readonly (
  | { readonly position: BwaPosition; readonly sign: 1 | -1 }
  | { readonly result: string; readonly key: string }
)[] = [
  { position: 'revenue', sign: 1 },
  { position: 'inventory_change', sign: 1 },
  { position: 'own_work', sign: 1 },
  { key: 'output', result: 'Gesamtleistung' },
  { position: 'materials', sign: -1 },
  { position: 'external_services', sign: -1 },
  { key: 'gross', result: 'Rohertrag' },
  { position: 'other_revenue', sign: 1 },
  ...costs.map((position) => ({ position, sign: -1 as const })),
  { key: 'operating', result: 'Betriebsergebnis' },
  { position: 'interest_income', sign: 1 },
  { position: 'neutral_income', sign: 1 },
  { position: 'interest_expense', sign: -1 },
  { position: 'neutral_expense', sign: -1 },
  { position: 'imputed_costs', sign: -1 },
  { key: 'before_taxes', result: 'Ergebnis vor Steuern' },
  { position: 'income_taxes', sign: -1 },
  { key: 'preliminary', result: 'Vorläufiges Ergebnis' },
]

const each = (value: (span: AnalysisSpan) => number): BySpan => ({
  month: value('month'),
  before: value('before'),
  yearBefore: value('yearBefore'),
  total: value('total'),
  totalBefore: value('totalBefore'),
})

/** The analysis out of what moved on the accounts. Rows with nothing in any span are left out. */
export function monthlyAnalysisOf(chart: Chart, moved: readonly AccountMoved[]): MonthlyAnalysis {
  // By the range alone: a number means the same group in every year.
  const placed = moved.map(({ account, debitCents }) => ({
    account,
    debitCents,
    range: rangeOf(chart, account),
  }))
  const rows: AnalysisRow[] = []
  let result = each(() => 0)

  for (const entry of layout) {
    if ('result' in entry) {
      rows.push({ key: entry.key, label: entry.result, result: true, cents: result })
      continue
    }

    const { position, sign } = entry
    // Income stands on the credit side and cost on the debit: both above nothing.
    const cents = each((span) => {
      const debit = placed
        .filter(({ range }) => range.bwa === position)
        .reduce((sum, { debitCents }) => sum + debitCents[span], 0)

      return sign === 1 ? -debit || 0 : debit
    })
    const before = result

    result = each((span) => before[span] + sign * cents[span])

    if (analysisSpans.some((span) => cents[span] !== 0)) {
      rows.push({ key: position, label: bwaPositionLabels[position], result: false, cents })
    }
  }

  return {
    rows,
    outside: placed
      .filter(
        ({ range, debitCents }) =>
          range.bwa === null &&
          (range.kind === 'revenue' || range.kind === 'expense') &&
          analysisSpans.some((span) => debitCents[span] !== 0),
      )
      .map(({ account, debitCents }) => ({ account, cents: debitCents })),
  }
}

/** The share of the total output a row is, in tenths of a percent, or null without any. */
export function analysisShare(analysis: MonthlyAnalysis, row: AnalysisRow): number | null {
  const output = analysis.rows.find(({ key }) => key === 'output')?.cents.month ?? 0

  return output <= 0 ? null : Math.round((row.cents.month * 1000) / output)
}
