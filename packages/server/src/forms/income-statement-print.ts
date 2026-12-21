import { type IsoDate, reportPreview } from '@opengewerk/domain'
import { incomeSections } from '@opengewerk/domain/income-statement'
import { fontFaces, type PrintJob, text } from '@opengewerk/platform-server'

import type { IncomeStatementYear } from '../income-statement/income-statements.js'
import { day, reportFooter, reportMargin, reportStyle } from './appliance-report.js'

/**
 * The statement of income of a year (EÜR, #341) on portrait A4, with the lines
 * and fields of the form and the same rows as the file: to read off into ELSTER
 * or to hand on, marked as a preview.
 */

/** A year whose form is on board. */
export type FilledYear = Extract<IncomeStatementYear, { readonly statement: object }>

const euros = (cents: number): string =>
  (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function statementPrintJob(
  found: FilledYear,
  business: string,
  on: IsoDate,
): Required<Omit<PrintJob, 'size'>> {
  const { year, form, statement } = found
  const title = `Einnahmenüberschussrechnung ${String(year)}`
  const row = (line: string, field: string, label: string, cents: number, result = false) =>
    `<tr${result ? ' class="result"' : ''}>${[line, field, label]
      .map((cell) => `<td>${text(cell)}</td>`)
      .join('')}<td class="amount">${text(euros(cents))}</td></tr>`
  const heading = (label: string) => `<tr><th colspan="4">${text(label)}</th></tr>`
  const body = [
    ...incomeSections.flatMap(({ key, label }) => {
      const lines = statement.lines.filter((each) => each.section === key)

      return lines.length === 0
        ? []
        : [
            heading(label),
            ...lines.flatMap((each) => [
              ...(each.cents === 0
                ? []
                : [row(String(each.line), each.field, each.label, each.cents)]),
              ...(each.nondeductibleField === null || each.nondeductibleCents === 0
                ? []
                : [
                    row(
                      String(each.line),
                      each.nondeductibleField,
                      `Nicht abziehbar: ${each.label}`,
                      each.nondeductibleCents,
                    ),
                  ]),
            ]),
          ]
    }),
    row(
      String(form.incomeLine.line),
      form.incomeLine.field,
      'Summe Betriebseinnahmen',
      statement.incomeCents,
      true,
    ),
    row(
      String(form.expenseLine.line),
      form.expenseLine.field,
      'Summe Betriebsausgaben',
      statement.expenseCents,
      true,
    ),
    row('', '', statement.profitCents < 0 ? 'Verlust' : 'Gewinn', statement.profitCents, true),
    row(
      String(form.withdrawals.line),
      form.withdrawals.field,
      'Entnahmen',
      statement.withdrawalsCents,
    ),
    row(
      String(form.contributions.line),
      form.contributions.field,
      'Einlagen',
      statement.contributionsCents,
    ),
    ...(statement.outside.length === 0
      ? []
      : [
          heading('Ohne Zeile im Vordruck'),
          ...statement.outside.map(({ account, name, cents }) =>
            row('', account, name ?? '', cents),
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
    <p class="where">${text(`${form.name}, Beträge in Euro, gezählt am Tag des Geldes`)}</p>
  </div>
  <div class="keeper"><div class="keeper-name">${text(business)}</div><div>Stand ${day(on)}</div></div>
</header>
<table>
<thead><tr>${['Zeile', 'Kennzahl', 'Bezeichnung', 'Betrag']
      .map((column, index) => `<th${index === 3 ? ' class="amount"' : ''}>${text(column)}</th>`)
      .join('')}</tr></thead>
<tbody>
${body}
</tbody>
</table>
${reportPreview === null ? '' : `<p class="note"><strong>${text(reportPreview.label)}.</strong> ${text(reportPreview.note)}</p>`}
${found.pending ? '<p class="note">Zahlungen von früher sind noch nicht vollständig nachgebucht und können hier fehlen.</p>' : ''}
</body>
</html>`,
    footerHtml: reportFooter(`${title}, ${business}`),
    margin: reportMargin,
    landscape: false,
  }
}
