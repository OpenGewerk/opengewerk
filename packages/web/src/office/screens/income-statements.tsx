import { reportPreview } from '@opengewerk/domain'
import { Button, Cell, Column, Panel, TablePanel } from '@opengewerk/platform-web'
import { euros, today } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Download, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { csvFile, inCsv } from '../../app/csv.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  type IncomeLineView,
  incomeStatementPdf,
  incomeStatementsKey,
  type IncomeYear,
  incomeYear,
} from '../../session/income-statements.js'
import { Fact, Facts } from '../layout.js'
import { ReportPreview } from '../report-preview.js'
import { ReportButton } from './appliances.js'

/**
 * The profit of a year as receipts less expenses (EÜR, #341), line by line as
 * the form has it, to read off into ELSTER. Board "EÜR" of the canvas.
 */

/** The headings of the form, in its order (`incomeSections` in `domain`). */
const sections: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'income', label: 'Betriebseinnahmen' },
  { key: 'expenses', label: 'Betriebsausgaben' },
  { key: 'depreciation', label: 'Absetzung für Abnutzung' },
  { key: 'premises', label: 'Raumkosten und Grundstücke' },
  { key: 'other', label: 'Sonstige unbeschränkt abziehbare Betriebsausgaben' },
  { key: 'limited', label: 'Beschränkt abziehbare Betriebsausgaben' },
  { key: 'vehicles', label: 'Kfz-Kosten und andere Fahrtkosten' },
]

type Filled = IncomeYear & {
  readonly form: NonNullable<IncomeYear['form']>
  readonly statement: NonNullable<IncomeYear['statement']>
}

const isFilled = (year: IncomeYear): year is Filled => year.form !== null && year.statement !== null

export function IncomeStatementScreen() {
  const mayRead = useMay('journal.read')
  const [year, setYear] = useState(() => Number(today().slice(0, 4)))
  const asked = useQuery({
    queryKey: [...incomeStatementsKey, year],
    queryFn: () => incomeYear(year),
    enabled: mayRead,
    // Payments, invoices and bookings change it, from many screens.
    staleTime: 0,
  })
  const shown = asked.data !== undefined && isFilled(asked.data) ? asked.data : null
  const to = (other: number) => (
    <Button
      size="small"
      icon={other < year ? ChevronLeft : ChevronRight}
      onClick={() => {
        setYear(other)
      }}
    >
      {String(other)}
    </Button>
  )

  return (
    <Screen>
      <PageHead
        title="Einnahmenüberschussrechnung"
        sub="Gewinn nach § 4 Abs. 3 EStG: was eingegangen ist, abzüglich dessen, was bezahlt wurde"
        actions={
          mayRead ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2.5" role="group" aria-label="Jahr">
                {to(year - 1)}
                <strong className="numeric text-[15px]" aria-live="polite">
                  {year}
                </strong>
                {to(year + 1)}
              </div>
              {shown === null || asked.isError ? null : (
                <ReportButton href={incomeStatementPdf(year)}>Als PDF</ReportButton>
              )}
              {shown === null || asked.isError ? null : (
                <Button
                  icon={Download}
                  onClick={() => {
                    saveFile({ name: null, content: csvOf(shown) }, `EÜR ${String(year)}.csv`)
                  }}
                >
                  Als CSV speichern
                </Button>
              )}
            </div>
          ) : null
        }
      />
      {!mayRead ? (
        <Empty>
          Die EÜR kommt aus der Buchhaltung. Sehen können sie Inhaber, Buchhaltung und
          Steuerberater.
        </Empty>
      ) : asked.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : asked.isError ? (
        <Empty>{sentenceOf(asked.error)}</Empty>
      ) : asked.data.chart === null ? (
        <Empty>
          Der Betrieb hat noch keinen Kontenrahmen gewählt. Gewählt wird er unter „Einstellungen“,
          „Kontenrahmen“.
        </Empty>
      ) : shown === null ? (
        <Empty>
          {`Der Vordruck für ${String(year)} ist hier nicht hinterlegt. Seine Zeilen ändern sich von Jahr zu Jahr, deshalb nimmt OpenGewerk keinen anderen.`}
        </Empty>
      ) : (
        <Statement year={shown} />
      )}
    </Screen>
  )
}

function Statement({ year }: { readonly year: Filled }) {
  const { statement, form } = year

  return (
    <>
      <ReportPreview />
      {year.pending ? (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          Zahlungen von früher sind noch nicht vollständig nachgebucht und können hier fehlen.
          OpenGewerk versucht es bei jedem Start des Servers. Bleibt der Hinweis nach einem Neustart
          stehen, nennt das Protokoll des Servers den Grund.
        </NoteBox>
      ) : null}
      <NoteBox tone="neutral">
        Bezahlt wird nicht alles über Rechnungen: Löhne, Versicherungen, die Umsatzsteuer an das
        Finanzamt und Abschreibungen stehen nur hier, wenn sie im Journal von Hand gebucht sind. Für
        eine GmbH gilt die EÜR nicht, sie bilanziert.
      </NoteBox>
      <Panel title={statement.profitCents < 0 ? 'Verlust' : 'Gewinn'}>
        <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <strong className="numeric text-[22px]">{euros(statement.profitCents)}</strong>
          <span className="text-[13px] text-ink-muted">
            {`Einnahmen ${euros(statement.incomeCents)} (Zeile ${String(form.incomeLine.line)}), Ausgaben ${euros(statement.expenseCents)} (Zeile ${String(form.expenseLine.line)})`}
          </span>
        </p>
      </Panel>
      {sections.map(({ key, label }) => {
        const lines = statement.lines.filter((line) => line.section === key)

        return lines.length === 0 ? null : <Lines key={key} title={label} lines={lines} />
      })}
      {statement.lines.length === 0 ? (
        <Empty>In diesem Jahr ist nichts gebucht, was den Gewinn ändert.</Empty>
      ) : null}
      <Panel title="Grundlage">
        <Facts>
          <Fact label="Entnahmen">
            {`${euros(statement.withdrawalsCents)} (Zeile ${String(form.withdrawals.line)}, Kennzahl ${form.withdrawals.field})`}
          </Fact>
          <Fact label="Einlagen">
            {`${euros(statement.contributionsCents)} (Zeile ${String(form.contributions.line)}, Kennzahl ${form.contributions.field})`}
          </Fact>
          {statement.outside.length === 0 ? null : (
            <Fact label="Ohne Zeile">
              {statement.outside
                .map(({ account, name, cents }) =>
                  [account, name, euros(cents)].filter((each) => each !== null).join(' '),
                )
                .join('; ')}
            </Fact>
          )}
          <Fact label="Vordruck">
            {`${form.name}, `}
            <a
              href={form.url}
              target="_blank"
              rel="noreferrer"
              className="text-copper-text underline underline-offset-2"
            >
              {form.source.split(',').slice(0, 2).join(',')}
            </a>
          </Fact>
        </Facts>
      </Panel>
    </>
  )
}

/** A field with its number, as the form prints it in front of the amount. */
function Field({ field, cents }: { readonly field: string; readonly cents: number }) {
  return (
    <span className="inline-flex items-baseline gap-2.5">
      <span className="rounded-[3px] border border-line px-1.5 text-[12px] font-bold">{field}</span>
      <span className="numeric font-semibold">{euros(cents)}</span>
    </span>
  )
}

function Lines({
  title,
  lines,
}: {
  readonly title: string
  readonly lines: readonly IncomeLineView[]
}) {
  const nondeductible = (line: IncomeLineView) =>
    line.nondeductibleField === null || line.nondeductibleCents === 0 ? null : (
      <Field field={line.nondeductibleField} cents={line.nondeductibleCents} />
    )
  const beside = lines.some((line) => nondeductible(line) !== null)
  const amount = (line: IncomeLineView) =>
    line.cents === 0 ? null : <Field field={line.field} cents={line.cents} />

  return (
    <TablePanel
      title={title}
      caption={title}
      cards={lines.map((line) => ({
        key: String(line.line),
        title: line.label,
        sub: (
          <>
            {`Zeile ${String(line.line)}`}
            {nondeductible(line) === null ? null : (
              <span className="mt-1 block">nicht abziehbar {nondeductible(line)}</span>
            )}
          </>
        ),
        right: amount(line),
      }))}
    >
      <thead>
        <tr>
          <Column className="w-[64px]">Zeile</Column>
          <Column>Bezeichnung</Column>
          {beside ? (
            <Column numeric className="w-[190px]">
              nicht abziehbar
            </Column>
          ) : null}
          <Column numeric className="w-[190px]">
            Betrag
          </Column>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.line}>
            <Cell className="text-ink-faint">{line.line}</Cell>
            <Cell>{line.label}</Cell>
            {beside ? <Cell numeric>{nondeductible(line)}</Cell> : null}
            <Cell numeric>{amount(line)}</Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

/** The statement as a file, a field to a line. */
export function csvOf({ year, form, statement, pending }: Filled): Blob {
  return csvFile([
    [`Einnahmenüberschussrechnung ${String(year)}`, form.name, reportPreview?.label ?? ''],
    ...(pending
      ? [
          [
            'Hinweis',
            '',
            'Zahlungen von früher sind noch nicht vollständig nachgebucht und können hier fehlen.',
            '',
          ],
        ]
      : []),
    ['Zeile', 'Kennzahl', 'Bezeichnung', 'Betrag in Euro'],
    ...statement.lines.flatMap((line) => [
      ...(line.cents === 0 ? [] : [[String(line.line), line.field, line.label, inCsv(line.cents)]]),
      ...(line.nondeductibleField === null || line.nondeductibleCents === 0
        ? []
        : [
            [
              String(line.line),
              line.nondeductibleField,
              `Nicht abziehbar: ${line.label}`,
              inCsv(line.nondeductibleCents),
            ],
          ]),
    ]),
    [
      String(form.incomeLine.line),
      form.incomeLine.field,
      'Summe Betriebseinnahmen',
      inCsv(statement.incomeCents),
    ],
    [
      String(form.expenseLine.line),
      form.expenseLine.field,
      'Summe Betriebsausgaben',
      inCsv(statement.expenseCents),
    ],
    ['', '', 'Gewinn oder Verlust', inCsv(statement.profitCents)],
    [
      String(form.withdrawals.line),
      form.withdrawals.field,
      'Entnahmen',
      inCsv(statement.withdrawalsCents),
    ],
    [
      String(form.contributions.line),
      form.contributions.field,
      'Einlagen',
      inCsv(statement.contributionsCents),
    ],
    ...statement.outside.map(({ account, name, cents }) => [
      '',
      account,
      `Ohne Zeile: ${name ?? ''}`,
      inCsv(cents),
    ]),
  ])
}
