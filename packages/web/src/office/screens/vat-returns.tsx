import { type IsoDate, reportPreview, type VatReturnLine } from '@opengewerk/domain'
import {
  Button,
  cardLink,
  Cell,
  Column,
  Dialog,
  DialogActions,
  Field,
  Panel,
  Status,
  TablePanel,
} from '@opengewerk/platform-web'
import { date, euros, today } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { Check, ChevronLeft, ChevronRight, Download, TriangleAlert } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'

import { byAuthor, useAuthorName } from '../../app/defects.js'
import { csvFile, inCsv } from '../../app/csv.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  fileVatReturn,
  type VatFigures,
  vatReturn,
  vatReturnsKey,
  vatReturnsOf,
  type VatReturnsOfYear,
  type VatReturnState,
  type VatReturnView,
} from '../../session/vat-returns.js'
import { Fact, Facts } from '../layout.js'
import { ReportPreview } from '../report-preview.js'
import { SettingsLink } from '../settings-link.js'

/**
 * The VAT returns of a business (#342): those of a year, and one of them field
 * by field as the form of the tax office has it, to read off into ELSTER.
 * Boards "Umsatzsteuer, Voranmeldungen", "Umsatzsteuer-Voranmeldung" and
 * "Umsatzsteuer-Voranmeldung, Abgabe vermerken" of the canvas.
 */

const unseen =
  'Die Umsatzsteuer kommt aus dem Journal. Sehen können sie Inhaber, Buchhaltung und Steuerberater.'
const unreached =
  'Die Umsatzsteuer wird auf dem Server gerechnet und lässt sich ohne Verbindung nicht anzeigen.'
const noChart =
  'Der Betrieb hat noch keinen Kontenrahmen gewählt. Ohne ihn gibt es kein Journal und keine Umsatzsteuer daraus. Gewählt wird er unter „Einstellungen“, „Kontenrahmen“.'

/** Where a return stands, in the words and the colours of the board. */
function StandOf({
  state,
  from,
  dueOn,
}: {
  readonly state: VatReturnState
  readonly from: IsoDate
  readonly dueOn: IsoDate
}) {
  if (state === 'filed') {
    return <Status tone="done">Abgegeben</Status>
  }

  if (state === 'running') {
    return (
      <span className="text-[13px] text-ink-faint">{from > today() ? 'kommt noch' : 'läuft'}</span>
    )
  }

  if (state === 'before') {
    return <span className="text-[13px] text-ink-faint">vor der ersten Buchung</span>
  }

  return dueOn < today() ? (
    <Status tone="conflict">Überfällig</Status>
  ) : (
    <Status tone="waiting">Abzugeben</Status>
  )
}

export function VatReturnsScreen() {
  const mayRead = useMay('journal.read')
  const [year, setYear] = useState(() => Number(today().slice(0, 4)))
  const list = useQuery({
    queryKey: [...vatReturnsKey, 'year', year],
    queryFn: () => vatReturnsOf(year),
    enabled: mayRead,
    // Whatever was booked since, wherever: what stands here goes to the tax office.
    staleTime: 0,
  })

  return (
    <Screen>
      <PageHead
        title="Umsatzsteuer"
        sub="Voranmeldungen an das Finanzamt"
        actions={
          mayRead ? (
            <div className="flex items-center gap-2.5" role="group" aria-label="Jahr">
              <Button
                size="small"
                icon={ChevronLeft}
                onClick={() => {
                  setYear(year - 1)
                }}
              >
                {String(year - 1)}
              </Button>
              <strong className="numeric text-[15px]" aria-live="polite">
                {year}
              </strong>
              <Button
                size="small"
                icon={ChevronRight}
                onClick={() => {
                  setYear(year + 1)
                }}
              >
                {String(year + 1)}
              </Button>
            </div>
          ) : null
        }
      />
      {!mayRead ? <Empty>{unseen}</Empty> : null}
      {mayRead && list.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && list.isError ? <Empty>{unreached}</Empty> : null}
      {!mayRead || list.data === undefined ? null : list.data.chart === null ? (
        <Empty>{noChart}</Empty>
      ) : list.data.periods.length === 0 ? (
        <Empty>
          {`Für ${String(year)} gibt es hier keine Voranmeldung. Ob der Betrieb jeden Monat oder jedes Quartal voranmeldet, steht unter `}
          <SettingsLink to="/einstellungen/steuern" className="text-copper-text underline">
            Einstellungen, Steuern
          </SettingsLink>
          .
        </Empty>
      ) : (
        <Periods periods={list.data.periods} />
      )}
    </Screen>
  )
}

function Periods({ periods }: { readonly periods: VatReturnsOfYear['periods'] }) {
  const linked = (period: VatReturnsOfYear['periods'][number], className: string) => (
    <Link to="/umsatzsteuer/$period" params={{ period: period.key }} className={className}>
      {period.label}
    </Link>
  )
  const payable = ({ payableCents }: VatReturnsOfYear['periods'][number]) =>
    payableCents === null ? '' : euros(payableCents)

  return (
    <TablePanel
      caption="Voranmeldungen"
      note="Ein Minus ist Geld, das vom Finanzamt zurückkommt. Monat oder Quartal und die Dauerfristverlängerung stehen unter „Einstellungen“, „Steuern“."
      cards={periods.map((period) => ({
        key: period.key,
        title: linked(period, cardLink),
        sub: (
          <>
            {`bis ${date(period.dueOn)}`}
            <span className="mt-1 block">
              <StandOf {...period} />
            </span>
          </>
        ),
        right: <span className="numeric font-semibold">{payable(period)}</span>,
      }))}
    >
      <thead>
        <tr>
          <Column>Zeitraum</Column>
          <Column className="w-[190px]">Abgeben und zahlen bis</Column>
          <Column numeric className="w-[150px]">
            Vorauszahlung
          </Column>
          <Column className="w-[140px]">Stand</Column>
        </tr>
      </thead>
      <tbody>
        {periods.map((period) => (
          <tr key={period.key}>
            <Cell>
              {linked(period, 'font-semibold text-copper-text underline underline-offset-2')}
            </Cell>
            <Cell>{date(period.dueOn)}</Cell>
            <Cell numeric className="font-semibold">
              {payable(period)}
            </Cell>
            <Cell>
              <StandOf {...period} />
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

const back = { to: '/umsatzsteuer', label: 'Umsatzsteuer' }

export function VatReturnScreen() {
  const { period = '' } = useParams({ strict: false }) as { readonly period?: string }
  const mayRead = useMay('journal.read')
  const asked = useQuery({
    queryKey: [...vatReturnsKey, 'one', period],
    queryFn: () => vatReturn(period),
    enabled: mayRead,
    // Read afresh when the page is opened, before anything shows, and then left
    // as it is: coming back from ELSTER, the figures here are still the ones
    // carried over.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  if (mayRead && asked.data !== undefined && !asked.isError) {
    return <OneReturn view={asked.data} />
  }

  return (
    <Screen>
      <PageHead title="Umsatzsteuer-Voranmeldung" crumbs={[back]} phoneBack={back} />
      {!mayRead ? (
        <Empty>{unseen}</Empty>
      ) : asked.isError ? (
        <Empty>{sentenceOf(asked.error)}</Empty>
      ) : (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      )}
    </Screen>
  )
}

/** What stands in the way of a return of this period, or beside it. */
function wordsOf(view: VatReturnView): string | null {
  if (view.chart === null) {
    return noChart
  }

  if (view.smallBusiness) {
    return view.owesAsRecipient
      ? 'Ein Kleinunternehmer gibt keine Voranmeldung ab. Für diesen Zeitraum schuldet der Betrieb aber selbst Steuer, nach § 13b UStG oder für einen Einkauf in der EU, und dafür ist eine abzugeben (§ 18 Abs. 4a UStG).'
      : 'Ein Kleinunternehmer gibt keine Voranmeldung ab (§ 18 Abs. 4a UStG). Er hat nach § 19 UStG keine Umsatzsteuer zu melden und keine Vorsteuer abzuziehen.'
  }

  if (view.state === 'before') {
    return 'Für diesen Zeitraum ist hier nichts gebucht, er lag vor der ersten Buchung im Journal. Seine Voranmeldung kommt aus der bisherigen Buchhaltung.'
  }

  if (view.state !== 'filed' && view.bookedSince !== null) {
    return `OpenGewerk zählt hier erst ab dem ${date(view.bookedSince)}. Was der Betrieb davor in diesem Zeitraum woanders gebucht hat, fehlt in diesen Werten.`
  }

  return view.state === 'running'
    ? 'Der Zeitraum ist noch nicht vorbei. Die Werte ändern sich mit jeder Buchung.'
    : null
}

function OneReturn({ view }: { readonly view: VatReturnView }) {
  const mayWrite = useMay('journal.write')
  // The figures as they stood when somebody said they were carried over. Read
  // afresh behind the dialog, they are others, and the server refuses these.
  const [filing, setFiling] = useState<VatFigures | null>(null)
  const authorOf = useAuthorName()
  const { figures } = view
  const words = wordsOf(view)
  const needless = view.smallBusiness && !view.owesAsRecipient
  const shown = figures !== null && !needless

  return (
    <Screen>
      <PageHead
        title={view.label}
        crumbs={[back]}
        phoneBack={back}
        sub={`Umsatzsteuer-Voranmeldung, abzugeben und zu zahlen bis ${date(view.dueOn)}`}
        badges={<StandOf {...view} />}
        actions={
          shown ? (
            <>
              <Button
                icon={Download}
                onClick={() => {
                  saveFile(
                    { name: null, content: csvOf(view, figures) },
                    `Umsatzsteuer-Voranmeldung ${view.key}.csv`,
                  )
                }}
              >
                Als CSV speichern
              </Button>
              {mayWrite && (view.state === 'open' || view.state === 'before') ? (
                <Button
                  // The server takes it in neither case, as the notes above say.
                  disabled={
                    !view.due ||
                    view.paymentPending ||
                    (view.prepaymentMissing && !view.prepaymentClosed)
                  }
                  tone="primary"
                  icon={Check}
                  onClick={() => {
                    setFiling(figures)
                  }}
                >
                  Abgabe vermerken
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      {shown ? <ReportPreview /> : null}
      {words === null ? null : <NoteBox tone="neutral">{words}</NoteBox>}
      {view.chart !== null && view.form === null ? (
        <Empty>
          {`Der Vordruck für ${view.from.slice(0, 4)} ist hier nicht hinterlegt. Seine Kennzahlen ändern sich von Jahr zu Jahr, deshalb nimmt OpenGewerk keinen anderen.`}
        </Empty>
      ) : null}
      {view.differs ? (
        <NoteBox tone="conflict" icon={TriangleAlert}>
          {`Im Journal stehen ${euros(Math.abs(view.roundingCents))} ${view.roundingCents > 0 ? 'mehr' : 'weniger'} Umsatzsteuer, als der Vordruck ergibt. Das erklärt sich nicht aus dem Runden. Bitte vor der Abgabe klären.`}
        </NoteBox>
      ) : null}
      {figures === null || figures.unplaced.length === 0 ? null : (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          {`Für diese Beträge braucht es eine Entscheidung, in welche Zeile sie gehören: ${figures.unplaced
            .map(({ label, cents }) => `${label} ${euros(cents)}`)
            .join('; ')}. Sie stehen in keiner Kennzahl unten.`}
        </NoteBox>
      )}
      {shown && view.paymentPending ? (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          Eine Zahlung von früher steht noch nicht im Journal und kann in diesen Werten fehlen.
          OpenGewerk versucht bei jedem Start des Servers, sie nachzubuchen. Bitte bis dahin nichts
          übertragen. Bleibt der Hinweis nach einem Neustart stehen, nennt das Protokoll des Servers
          den Grund.
        </NoteBox>
      ) : null}
      {shown && (view.prepaymentMissing || view.prepaymentClosed) ? (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          {view.prepaymentClosed
            ? `Diese Voranmeldung rechnet die Sondervorauszahlung für ${view.from.slice(0, 4)} an. Eingetragen ist keine, und weil schon ein späterer Wert eingetragen ist, lässt sie sich nicht mehr nachtragen. Die Werte hier rechnen ohne sie; bitte in ELSTER selbst in Kennzahl 39 eintragen.`
            : `Diese Voranmeldung rechnet die Sondervorauszahlung für ${view.from.slice(0, 4)} an, eingetragen ist noch keine. Das geht unter „Einstellungen“, „Steuern“. Wer keine gezahlt hat, trägt dort 0 ein. Vorher lässt sich die Abgabe nicht vermerken.`}
        </NoteBox>
      ) : null}
      {shown && view.prepaymentLeftOut !== null ? (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          {view.prepaymentLeftOut.cents === null
            ? 'Vermerkt ist diese Voranmeldung ohne die Sondervorauszahlung, die sie nach den heutigen Einstellungen anrechnet, und eingetragen ist noch keine. Bitte unter „Einstellungen“, „Steuern“ eintragen und dann in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.'
            : `Vermerkt ist diese Voranmeldung ohne die Sondervorauszahlung von ${euros(view.prepaymentLeftOut.cents)}, die sie nach den heutigen Einstellungen anrechnet. Bitte in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.`}
        </NoteBox>
      ) : null}
      {shown ? <Figures figures={figures} /> : null}
      {shown ? (
        <Panel title="Grundlage">
          <Facts>
            <Fact label="Versteuerung">
              {view.cashAccounting
                ? 'nach vereinnahmten Entgelten (Ist)'
                : 'nach vereinbarten Entgelten (Soll)'}
            </Fact>
            {view.form === null ? null : (
              <Fact label="Vordruck">
                {`${figures.form}, `}
                <a
                  href={view.form.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-copper-text underline underline-offset-2"
                >
                  {view.form.source.split(',').slice(0, 2).join(',')}
                </a>
              </Fact>
            )}
            {view.state !== 'filed' && view.roundingCents !== 0 && !view.differs ? (
              <Fact label="Rundung">
                {`${euros(Math.abs(view.roundingCents))} ${view.roundingCents > 0 ? 'mehr' : 'weniger'} im Journal, weil der Vordruck nur volle Euro nimmt`}
              </Fact>
            ) : null}
            <Fact label="Journal">
              {view.filed !== null
                ? `festgeschrieben, abgegeben am ${date(view.filed.on)}${view.filed.by === null ? '' : `, vermerkt ${byAuthor(authorOf(view.filed.by))}`}`
                : view.monthsToClose.length === 0
                  ? 'festgeschrieben'
                  : 'noch nicht festgeschrieben'}
            </Fact>
          </Facts>
        </Panel>
      ) : null}
      {filing !== null ? (
        <FileDialog
          view={view}
          figures={filing}
          onClose={() => {
            setFiling(null)
          }}
        />
      ) : null}
    </Screen>
  )
}

function Figures({ figures }: { readonly figures: VatFigures }) {
  const input = figures.lines.filter((line) => line.section === 'input')
  const payment = figures.lines.filter((line) => line.section === 'payment')
  const output = figures.lines.filter((line) => !['input', 'payment'].includes(line.section))

  return (
    <>
      <Panel title="Verbleibende Vorauszahlung">
        <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-[13px] text-ink-faint">Zeile 50, Kennzahl 83</span>
          <strong className="numeric text-[22px]">{euros(figures.payableCents)}</strong>
          <span className="text-[13px] text-ink-muted">
            {figures.payableCents < 0
              ? 'kommt vom Finanzamt zurück'
              : figures.payableCents === 0
                ? 'nichts zu zahlen'
                : 'zu zahlen'}
          </span>
        </p>
      </Panel>
      <Lines
        title="Umsätze und die Steuer darauf"
        lines={output}
        none="In diesem Zeitraum ist kein Umsatz zu melden."
        total={['Umsatzsteuer', figures.outputTaxCents]}
      />
      <Lines
        title="Abziehbare Vorsteuer"
        lines={input}
        none="In diesem Zeitraum ist keine Vorsteuer abzuziehen."
        total={['Vorsteuer', figures.inputTaxCents]}
      />
      {payment.length === 0 ? null : (
        <Lines
          title="Anrechnung"
          lines={payment}
          none=""
          total={['Vor der Anrechnung', figures.dueCents]}
        />
      )}
    </>
  )
}

/** The number of a field, as the form prints it in a box. */
function Code({ children }: { readonly children: string | null }) {
  return children === null ? null : (
    <span className="inline-block min-w-[26px] rounded-[3px] border border-line bg-input px-1.5 py-px text-center text-[12px] font-bold">
      {children}
    </span>
  )
}

const wholeEuros = (value: number): string => `${new Intl.NumberFormat('de-DE').format(value)} €`

function Lines({
  title,
  lines,
  none,
  total: [label, cents],
}: {
  readonly title: string
  readonly lines: readonly VatReturnLine[]
  readonly none: string
  readonly total: readonly [string, number]
}) {
  if (lines.length === 0) {
    return (
      <Panel title={title}>
        <p className="m-0 text-[13px] text-ink-muted">{none}</p>
      </Panel>
    )
  }

  const boxed = (code: string | null, value: ReactNode) => (
    <span className="inline-flex items-center gap-2.5">
      <Code>{code}</Code>
      {value}
    </span>
  )

  const baseOf = (line: VatReturnLine) =>
    line.baseEuros === null ? '' : boxed(line.baseField, wholeEuros(line.baseEuros))
  // A line without tax has no field for one: the turnover at 0 %, and what another owes.
  const taxOf = (line: VatReturnLine) =>
    line.taxCents === null || (line.taxCents === 0 && line.taxField === null)
      ? ''
      : boxed(line.taxField, <strong>{euros(line.taxCents)}</strong>)

  return (
    <TablePanel
      title={title}
      caption={title}
      footer={
        <span className="flex w-full justify-between gap-3">
          <span>{label}</span>
          <strong className="numeric text-ink">{euros(cents)}</strong>
        </span>
      }
      cards={lines.map((line) => ({
        key: String(line.line),
        title: line.label,
        sub: `Zeile ${String(line.line)}`,
        right: (
          <span className="numeric flex flex-col items-end gap-1">
            {baseOf(line)}
            {taxOf(line)}
          </span>
        ),
      }))}
    >
      <thead>
        <tr>
          <Column className="w-[48px]">Zeile</Column>
          <Column>Bezeichnung</Column>
          <Column numeric className="w-[150px]">
            Grundlage
          </Column>
          <Column numeric className="w-[160px]">
            Steuer
          </Column>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.line}>
            <Cell className="numeric text-ink-faint">{line.line}</Cell>
            <Cell>{line.label}</Cell>
            <Cell numeric>{baseOf(line)}</Cell>
            <Cell numeric>{taxOf(line)}</Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

/** The fields with their numbers, one to a line, for whoever compares them elsewhere. */
export function csvOf(
  view: Pick<
    VatReturnView,
    | 'label'
    | 'paymentPending'
    | 'prepaymentMissing'
    | 'prepaymentClosed'
    | 'prepaymentLeftOut'
    | 'differs'
    | 'roundingCents'
    | 'bookedSince'
  >,
  figures: VatFigures,
): Blob {
  // What the screen says beside the figures, for whoever compares only the file.
  const notes = [
    view.paymentPending &&
      'Eine Zahlung von früher steht noch nicht im Journal und kann in diesen Werten fehlen.',
    (view.prepaymentMissing || view.prepaymentClosed) &&
      (view.prepaymentClosed
        ? 'Diese Voranmeldung rechnet die Sondervorauszahlung an. Nachtragen lässt sie sich nicht mehr, die Werte rechnen ohne sie; bitte in ELSTER selbst in Kennzahl 39 eintragen.'
        : 'Diese Voranmeldung rechnet die Sondervorauszahlung an, eingetragen ist noch keine.'),
    view.prepaymentLeftOut !== null &&
      (view.prepaymentLeftOut.cents === null
        ? 'Vermerkt ohne die Sondervorauszahlung, die sie nach den heutigen Einstellungen anrechnet, und eingetragen ist noch keine: bitte unter Einstellungen, Steuern eintragen und dann in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.'
        : `Vermerkt ohne die Sondervorauszahlung von ${euros(view.prepaymentLeftOut.cents)}, die sie nach den heutigen Einstellungen anrechnet: bitte in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.`),
    view.differs &&
      `Im Journal stehen ${euros(Math.abs(view.roundingCents))} ${view.roundingCents > 0 ? 'mehr' : 'weniger'} Umsatzsteuer, als der Vordruck ergibt.`,
    view.bookedSince !== null &&
      `OpenGewerk zählt hier erst ab dem ${date(view.bookedSince)}. Was davor woanders gebucht wurde, fehlt.`,
    ...figures.unplaced.map(
      ({ label, cents }) => `Ohne Kennzahl, bitte einer Zeile zuordnen: ${label} ${euros(cents)}.`,
    ),
  ].filter((note): note is string => typeof note === 'string')
  const rows: readonly (readonly string[])[] = [
    [`Umsatzsteuer-Voranmeldung ${view.label}`, figures.form, reportPreview?.label ?? ''],
    ['Zeile', 'Kennzahl', 'Bezeichnung', 'Betrag in Euro'],
    ...figures.lines.flatMap((line) => [
      ...(line.baseField === null || line.baseEuros === null
        ? []
        : [[String(line.line), line.baseField, line.label, String(line.baseEuros)]]),
      ...(line.taxCents === null || (line.taxCents === 0 && line.taxField === null)
        ? []
        : [
            [
              String(line.line),
              line.taxField ?? '',
              line.baseField === null ? line.label : `Steuer: ${line.label}`,
              inCsv(line.taxCents),
            ],
          ]),
    ]),
    ['50', '83', 'Verbleibende Umsatzsteuer-Vorauszahlung', inCsv(figures.payableCents)],
    ...notes.map((note) => ['Hinweis', '', note, '']),
  ]

  return csvFile(rows)
}

/** Says that the figures were handed in, which closes the months for good. */
function FileDialog({
  view,
  figures,
  onClose,
}: {
  readonly view: VatReturnView
  readonly figures: VatFigures
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [filedOn, setFiledOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const found =
      filedOn === ''
        ? 'Bitte eintragen, wann abgegeben wurde.'
        : filedOn > today()
          ? 'Der Tag darf nicht in der Zukunft liegen.'
          : filedOn <= view.until
            ? `Abgegeben wird erst, wenn der Zeitraum vorbei ist, also nach dem ${date(view.until)}.`
            : null

    setProblem(found)

    if (found !== null) {
      return
    }

    setBusy(true)

    try {
      const answer = await fileVatReturn(view.key, { filedOn, figures })

      queries.setQueryData([...vatReturnsKey, 'one', view.key], answer)
      void queries.invalidateQueries({ queryKey: vatReturnsKey }).catch(() => undefined)
      // Its months are closed, and the journal says so.
      void queries.invalidateQueries({ queryKey: ['journal'] }).catch(() => undefined)
      onClose()
    } catch (error) {
      setBusy(false)
      setProblem(sentenceOf(error))
      // Refused, the figures may be others by now: the page behind shows them.
      void queries.invalidateQueries({ queryKey: vatReturnsKey }).catch(() => undefined)
    }
  }

  const months = view.monthsToClose.length
  const { payableCents } = figures

  return (
    <Dialog title="Abgabe vermerken" onClose={busy ? () => undefined : onClose} width={520}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <p className="m-0 text-[14px] leading-normal">
          {`Die Werte für ${view.label} sind in ELSTER übertragen: ${euros(payableCents)} ${payableCents < 0 ? 'kommen zurück' : 'Vorauszahlung'}. OpenGewerk hält sie so fest` +
            (months === 0
              ? '. Das lässt sich nicht zurücknehmen.'
              : ` und schreibt ${months === 1 ? 'den Monat' : 'die Monate'} fest. Danach ${months === 1 ? 'nimmt er' : 'nehmen sie'} keine Buchung mehr an, und das lässt sich nicht zurücknehmen.`)}
        </p>
        <div className="max-w-[220px]">
          <Field
            label="Abgegeben am"
            type="date"
            required
            starred
            max={today()}
            value={filedOn}
            onChange={(event) => {
              setFiledOn(event.target.value)
              setProblem(null)
            }}
          />
        </div>
        {problem === null ? null : (
          <p role="alert" className="m-0 text-body font-semibold text-conflict">
            {problem}
          </p>
        )}
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button type="submit" tone="primary" icon={Check} disabled={busy}>
            {months === 0 ? 'Vermerken' : 'Vermerken und festschreiben'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
