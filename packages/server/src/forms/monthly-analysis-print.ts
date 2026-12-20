import type { IsoDate } from '@opengewerk/domain'
import { fontFaces, type PrintJob, text } from '@opengewerk/platform-server'

import type { MonthlyAnalysisView } from '../income-statement/monthly-analyses.js'
import { day, reportFooter, reportMargin, reportStyle } from './appliance-report.js'

/**
 * The monthly business analysis (BWA, #343) on one page of portrait A4, to
 * hand to the bank: the month with its share of the output, and the year so
 * far, each beside the year before where there are books for it.
 */

const euros = (cents: number): string =>
  (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const share = (tenths: number | null): string =>
  tenths === null
    ? ''
    : `${(tenths / 10).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`

export function analysisPrintJob(
  analysis: MonthlyAnalysisView,
  business: string,
  on: IsoDate,
): Required<Omit<PrintJob, 'size'>> {
  const { period, rows } = analysis
  const year = String(period.year)
  const last = String(period.year - 1)
  const beside = analysis.shown.includes('yearBefore')
  const sofar = analysis.shown.includes('totalBefore')
  const columns = [
    period.label,
    '%',
    ...(beside ? [period.label.replace(year, last)] : []),
    `Januar bis ${period.label}`,
    ...(sofar ? [`bis ${period.label.replace(year, last)}`] : []),
  ]
  const title = `Betriebswirtschaftliche Auswertung ${period.label}`
  const body = rows
    .map((row) => {
      const cells = [
        euros(row.cents.month),
        share(row.share),
        ...(beside ? [euros(row.cents.yearBefore)] : []),
        euros(row.cents.total),
        ...(sofar ? [euros(row.cents.totalBefore)] : []),
      ]

      return `<tr${row.result ? ' class="result"' : ''}><td>${text(row.label)}</td>${cells
        .map((cell) => `<td class="amount">${text(cell)}</td>`)
        .join('')}</tr>`
    })
    .join('\n')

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
<thead><tr><th>Bezeichnung</th>${columns.map((column) => `<th class="amount">${text(column)}</th>`).join('')}</tr></thead>
<tbody>
${body}
</tbody>
</table>
<p class="note">Vorläufig: Abschreibungen, Löhne und andere Kosten ohne Rechnung stehen nur hier, soweit sie gebucht sind. Nicht von einer Steuerberatung geprüft.</p>
</body>
</html>`,
    footerHtml: reportFooter(`${title}, ${business}`),
    margin: reportMargin,
    landscape: false,
  }
}
