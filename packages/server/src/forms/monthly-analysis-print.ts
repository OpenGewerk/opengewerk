import { type IsoDate, type JournalPeriod, periodLabel } from '@opengewerk/domain'
import type { AnalysisSpan } from '@opengewerk/domain/income-statement'
import { fontFaces, type PrintJob, text } from '@opengewerk/platform-server'

import type { MonthlyAnalysisView } from '../income-statement/monthly-analyses.js'
import { day, reportFooter, reportMargin, reportStyle } from './appliance-report.js'

/**
 * The monthly business analysis (BWA, #343) on one page of portrait A4, to
 * hand to the bank: the month with its share of the output, the month before,
 * and the year so far, beside the year before where there are books for it. On
 * the long side where all of them stand.
 */

type BySpan = MonthlyAnalysisView['rows'][number]['cents']

const euros = (cents: number): string =>
  (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const share = (tenths: number | null): string =>
  tenths === null
    ? ''
    : `${(tenths / 10).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`

const monthBefore = ({ year, month }: JournalPeriod): JournalPeriod =>
  month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }

/** What moved on an account as it counts: income above nothing, cost below it. */
const counted = (debitCents: BySpan): BySpan =>
  Object.fromEntries(
    Object.entries(debitCents).map(([span, cents]) => [span, -cents || 0]),
  ) as BySpan

export function analysisPrintJob(
  analysis: MonthlyAnalysisView,
  business: string,
  on: IsoDate,
): Required<Omit<PrintJob, 'size'>> {
  const { period, rows } = analysis
  const year = String(period.year)
  const last = String(period.year - 1)
  // As on the screen: the month, its share, and what there are books for beside it.
  const columns: readonly (readonly [AnalysisSpan, string])[] = [
    ['before', periodLabel(monthBefore(period))],
    ['yearBefore', period.label.replace(year, last)],
    ['total', `Januar bis ${period.label}`],
    ['totalBefore', `bis ${period.label.replace(year, last)}`],
  ]
  const beside = columns.filter(([span]) => analysis.shown.includes(span))
  const title = `Betriebswirtschaftliche Auswertung ${period.label}`
  const line = (label: string, cents: BySpan, tenths: number | null, result: boolean) =>
    `<tr${result ? ' class="result"' : ''}><td>${text(label)}</td>${[
      euros(cents.month),
      share(tenths),
      ...beside.map(([span]) => euros(cents[span])),
    ]
      .map((cell) => `<td class="amount">${text(cell)}</td>`)
      .join('')}</tr>`
  const body = [
    ...rows.map((row) => line(row.label, row.cents, row.share, row.result)),
    // Income above nothing and cost below it, as their sign is in the result they are missing from.
    ...(analysis.outside.length === 0
      ? []
      : [
          `<tr><th colspan="${String(beside.length + 3)}">Ohne Zeile in der BWA, im Ergebnis nicht enthalten</th></tr>`,
          ...analysis.outside.map(({ account, name, cents }) =>
            line(
              [account, name].filter((each) => each !== null).join(' '),
              counted(cents),
              null,
              false,
            ),
          ),
        ]),
  ].join('\n')

  return {
    html: `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${text(title)}</title>
<style>
${fontFaces([400, 600])}
${reportStyle}
  .amount { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .result td { font-weight: 600; border-bottom: 0.6pt solid #1b2430; }
</style>
</head>
<body>
<header class="head">
  <div>
    <h1>${text(title)}</h1>
    <p class="where">Beträge in Euro, nach den Rechnungen im Journal (${text(analysis.chartLabel ?? '')})</p>
  </div>
  <div class="keeper"><div class="keeper-name">${text(business)}</div><div>Stand ${day(on)}</div></div>
</header>
<table>
<thead><tr><th>Bezeichnung</th>${[period.label, '%', ...beside.map(([, heading]) => heading)]
      .map((column) => `<th class="amount">${text(column)}</th>`)
      .join('')}</tr></thead>
<tbody>
${body}
</tbody>
</table>
<p class="note">Vorläufig: Abschreibungen, Löhne und andere Kosten ohne Rechnung stehen nur hier, soweit sie gebucht sind. Nicht von einer Steuerberatung geprüft.</p>
${analysis.pending ? '<p class="note">Eine Zahlung von früher ist noch nicht nachgebucht und kann hier fehlen.</p>' : ''}
</body>
</html>`,
    footerHtml: reportFooter(`${title}, ${business}`),
    margin: reportMargin,
    landscape: beside.length > 2,
  }
}
