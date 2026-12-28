import { Button, Cell, Column, TablePanel } from '@opengewerk/platform-web'
import { euros, today } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  analysisPdf,
  type AnalysisRowView,
  type AnalysisSpan,
  monthlyAnalysesKey,
  monthlyAnalysis,
  type MonthlyAnalysisView,
} from '../../session/monthly-analyses.js'
import { ReportButton } from './appliances.js'

/**
 * The monthly business analysis (BWA, #343): what a month brought and cost, as
 * banks read it, beside the month before and the year before. Board "BWA" of
 * the canvas.
 */

/** A month as the address has it, some months on or back. */
function shifted(month: string, by: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number)

  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

const labelOf = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('de-DE', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const percent = (tenths: number | null): string =>
  tenths === null
    ? ''
    : `${(tenths / 10).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`

export function MonthlyAnalysisScreen() {
  const mayRead = useMay('journal.read')
  // The month that is over: the current one has only part of its bookings.
  const [month, setMonth] = useState(() => shifted(today().slice(0, 7), -1))
  const asked = useQuery({
    queryKey: [...monthlyAnalysesKey, month],
    queryFn: () => monthlyAnalysis(month),
    enabled: mayRead,
    // Payments, invoices and bookings change it, from many screens.
    staleTime: 0,
  })
  const to = (by: -1 | 1) => (
    <Button
      size="small"
      icon={by < 0 ? ChevronLeft : ChevronRight}
      onClick={() => {
        setMonth(shifted(month, by))
      }}
    >
      {labelOf(shifted(month, by))}
    </Button>
  )

  return (
    <Screen>
      <PageHead
        title="BWA"
        sub="Betriebswirtschaftliche Auswertung, nach den Rechnungen im Journal"
        actions={
          mayRead ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Monat">
                {to(-1)}
                <strong className="text-[15px]" aria-live="polite">
                  {labelOf(month)}
                </strong>
                {to(1)}
              </div>
              {asked.data?.chart ? (
                <ReportButton href={analysisPdf(month)}>Als PDF</ReportButton>
              ) : null}
            </div>
          ) : null
        }
      />
      {!mayRead ? (
        <Empty>
          Die BWA kommt aus der Buchhaltung. Sehen können sie Inhaber, Buchhaltung und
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
      ) : (
        <Analysis view={asked.data} />
      )}
    </Screen>
  )
}

function Analysis({ view }: { readonly view: MonthlyAnalysisView }) {
  const { period, rows, shown } = view
  const last = String(period.year - 1)
  const headings: Readonly<Record<AnalysisSpan, string>> = {
    month: 'Monat',
    before: 'Vormonat',
    yearBefore: `Monat ${last}`,
    total: 'seit Januar',
    totalBefore: `seit Januar ${last}`,
  }
  const spans = (['before', 'yearBefore', 'total', 'totalBefore'] as const).filter((span) =>
    shown.includes(span),
  )
  const weight = (row: AnalysisRowView) => (row.result ? 'font-semibold' : '')

  return (
    <>
      {view.pending ? (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          Zahlungen von früher sind noch nicht vollständig nachgebucht und können hier fehlen.
          OpenGewerk versucht es bei jedem Start des Servers. Bleibt der Hinweis nach einem Neustart
          stehen, nennt das Protokoll des Servers den Grund.
        </NoteBox>
      ) : null}
      <NoteBox tone="neutral">
        Löhne, Abschreibungen und andere Kosten ohne Rechnung stehen nur hier, wenn sie im Journal
        von Hand gebucht sind. Ohne sie sieht ein Monat besser aus, als er war.
      </NoteBox>
      <TablePanel
        caption={`BWA ${period.label}`}
        cards={rows.map((row) => ({
          key: row.key,
          title: <span className={weight(row)}>{row.label}</span>,
          sub: `seit Januar ${euros(row.cents.total)}`,
          right: <span className={`numeric ${weight(row)}`}>{euros(row.cents.month)}</span>,
        }))}
        {...(view.outside.length === 0
          ? {}
          : {
              note: `Ohne Zeile: ${view.outside
                .map(({ account, name, cents }) =>
                  [
                    account,
                    name,
                    (['month', ...spans] as const)
                      .filter((span) => cents[span] !== 0)
                      .map((span) => `${headings[span]} ${euros(-cents[span])}`)
                      .join(', '),
                  ]
                    .filter((each) => each !== null)
                    .join(' '),
                )
                .join('; ')}`,
            })}
      >
        <thead>
          <tr>
            <Column>Bezeichnung</Column>
            <Column numeric>{headings.month}</Column>
            <Column numeric>%</Column>
            {spans.map((span) => (
              <Column key={span} numeric>
                {headings[span]}
              </Column>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <Cell className={weight(row)}>{row.label}</Cell>
              <Cell numeric className={weight(row)}>
                {euros(row.cents.month)}
              </Cell>
              <Cell numeric className="text-ink-faint">
                {percent(row.share)}
              </Cell>
              {spans.map((span) => (
                <Cell key={span} numeric className={weight(row)}>
                  {euros(row.cents[span])}
                </Cell>
              ))}
            </tr>
          ))}
        </tbody>
      </TablePanel>
    </>
  )
}
