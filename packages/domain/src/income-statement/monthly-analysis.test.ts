import { describe, expect, it } from 'vitest'

import { bwaPositions, chartData, charts } from '../chart/chart.js'
import {
  type AccountMoved,
  analysisShare,
  analysisSpans,
  monthlyAnalysisOf,
} from './monthly-analysis.js'

/** The monthly business analysis (#343) out of what moved on the accounts. */

const moved = (account: string, month: number, total = month): AccountMoved => ({
  account,
  debitCents: { month, before: 0, yearBefore: 0, total, totalBefore: 0 },
})

const month = (accounts: readonly AccountMoved[]) =>
  monthlyAnalysisOf('skr03', accounts).rows.map(({ label, cents }) => [label, cents.month])

describe('the analysis of a month', () => {
  it('goes from the turnover over the gross profit down to the result', () => {
    expect(
      month([
        moved('8400', -1_000_000),
        moved('8290', -200_000),
        moved('3400', 300_000),
        moved('3120', 100_000),
        moved('4120', 250_000),
        moved('4830', 50_000),
        moved('2650', -1_000),
        moved('2110', 4_000),
        moved('4320', 20_000),
        // Neither income nor cost.
        moved('1200', 999_999),
      ]),
    ).toEqual([
      ['Umsatzerlöse', 1_200_000],
      ['Gesamtleistung', 1_200_000],
      ['Material- und Wareneinkauf', 300_000],
      ['Fremdleistungen', 100_000],
      ['Rohertrag', 800_000],
      ['Personalkosten', 250_000],
      ['Abschreibungen', 50_000],
      ['Betriebsergebnis', 500_000],
      ['Zinserträge', 1_000],
      ['Zinsaufwand', 4_000],
      ['Ergebnis vor Steuern', 497_000],
      ['Steuern vom Einkommen und Ertrag', 20_000],
      ['Vorläufiges Ergebnis', 477_000],
    ])
  })

  it('keeps every span apart: the month, the one before, the years and the sums', () => {
    const spans = (cents: number) => ({
      month: cents,
      before: 2 * cents,
      yearBefore: 3 * cents,
      total: 4 * cents,
      totalBefore: 5 * cents,
    })
    const { rows } = monthlyAnalysisOf('skr03', [
      { account: '8400', debitCents: spans(-1_000) },
      { account: '4120', debitCents: spans(100) },
    ])
    const of = (key: string) => rows.find((row) => row.key === key)?.cents

    expect([of('revenue'), of('personnel'), of('preliminary')]).toEqual([
      spans(1_000),
      spans(100),
      spans(900),
    ])
  })

  it('comes to what all income and cost together come to, for every account of both charts', () => {
    for (const chart of charts) {
      const ranges = chartData(chart).ranges.filter(
        ({ kind }) => kind === 'revenue' || kind === 'expense',
      )
      const accounts = ranges.map(({ from }, index) => moved(from, (index % 7) * 100 - 300, 5))
      const analysis = monthlyAnalysisOf(chart, accounts)
      const sum = (span: 'month' | 'total', of: readonly AccountMoved[]) =>
        of.reduce((all, { debitCents }) => all - debitCents[span], 0)
      const outside = analysis.outside.map(({ account, cents }) => ({ account, debitCents: cents }))

      for (const span of ['month', 'total'] as const) {
        expect(analysis.rows.at(-1)?.cents[span], chart).toBe(
          sum(span, accounts) - sum(span, outside),
        )
      }

      // Every group of the chart has its row.
      const shown = analysis.rows.filter(({ result }) => !result).map(({ key }) => key)

      expect([...shown].sort()).toEqual([...bwaPositions].sort())
    }
  })

  it('tells each row as a share of the output, and none without one', () => {
    const analysis = monthlyAnalysisOf('skr03', [moved('8400', -300_000), moved('3400', 100_000)])
    const goods = analysis.rows.find(({ key }) => key === 'materials')

    expect(goods && analysisShare(analysis, goods)).toBe(333)

    const empty = monthlyAnalysisOf('skr03', [moved('3400', 100_000)])

    expect(empty.rows[0] && analysisShare(empty, empty.rows[0])).toBeNull()
    expect(analysisSpans).toHaveLength(5)
  })
})
