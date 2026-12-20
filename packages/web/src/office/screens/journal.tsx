import {
  type Chart,
  type JournalSide,
  journalSideLabels,
  periodLockProblem,
} from '@opengewerk/domain'
import {
  Button,
  Cell,
  Column,
  Confirm,
  Dialog,
  DialogActions,
  Field,
  SelectField,
  Status,
  TablePanel,
} from '@opengewerk/platform-web'
import { date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Lock, Plus, Trash2, X } from 'lucide-react'
import { type FormEvent, Fragment, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { NamedCustomerField, useCustomerNames } from '../named-customer.js'
import {
  bookEntry,
  closeMonth,
  type JournalEntryView,
  journalMonth,
  type JournalView,
  reverseBooking,
} from '../../session/journal.js'

const journalKey = ['journal'] as const

/**
 * The month the server answered a change with, read in the transaction that
 * made it, taken into the cache before the month is read again: a reading
 * that fails afterwards leaves the screen on the answer and not on the state
 * before the change. A reading of the month still on its way began before the
 * change; it is called off first, so that it cannot land on the answer.
 */
async function took(queries: QueryClient, view: JournalView): Promise<void> {
  const key = [...journalKey, view.period.year, view.period.month]

  await queries.cancelQueries({ queryKey: key, exact: true })
  queries.setQueryData(key, view)
  // In the background: the dialog closes on the answer and does not wait for it.
  void queries.invalidateQueries({ queryKey: journalKey }).catch(() => undefined)
}

/**
 * The booking a reversal cancelled, marked in the cache of its own month as
 * the server answered: reversed in a later month, it is not in the answer,
 * and a reading of its month that fails afterwards would offer to reverse it
 * once more.
 */
async function markReversed(
  queries: QueryClient,
  entry: JournalEntryView,
  answer: JournalView,
): Promise<void> {
  const reversal = answer.entries.find((candidate) => candidate.reverses === entry.id)

  const month = monthOf(entry.bookedOn)

  // In the month of the answer the server marked it itself, and the reading
  // that `took` began there is not called off.
  if (
    reversal === undefined ||
    (month.year === answer.period.year && month.month === answer.period.month)
  ) {
    return
  }

  const key = [...journalKey, month.year, month.month]

  await queries.cancelQueries({ queryKey: key, exact: true })
  queries.setQueryData<JournalView>(key, (cached) =>
    cached === undefined
      ? cached
      : {
          ...cached,
          entries: cached.entries.map((candidate) =>
            candidate.id === entry.id
              ? { ...candidate, reversedBy: { year: reversal.year, number: reversal.number } }
              : candidate,
          ),
        },
  )
  // Read afresh behind the mark: the reading `took` began here was called off.
  void queries.invalidateQueries({ queryKey: key, exact: true }).catch(() => undefined)
}

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Das hat nicht geklappt.'
}

function Problem({ children }: { readonly children: string | null }) {
  return children ? (
    <p role="alert" className="m-0 text-body font-semibold text-conflict">
      {children}
    </p>
  ) : null
}

interface Month {
  readonly year: number
  readonly month: number
}

function monthOf(day: string): Month {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) }
}

function shifted({ year, month }: Month, by: -1 | 1): Month {
  const index = year * 12 + (month - 1) + by

  return { year: Math.floor(index / 12), month: (index % 12) + 1 }
}

function monthLabel({ year, month }: Month): string {
  return `${new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('de-DE', {
    month: 'long',
    timeZone: 'UTC',
  })} ${String(year)}`
}

const immutableNote =
  'Jede Buchung ist ab dem Speichern unveränderlich, wie es die GoBD verlangen; eine Korrektur ist ein Storno. ' +
  'Ein festgeschriebener Monat nimmt keine Buchung mehr an und öffnet sich nicht wieder.'

/**
 * What a dialog does with a request to close while it sends: nothing. Closed
 * then, its answer would land in a dialog opened after it.
 */
function ignore(): void {
  // Nothing: the dialog closes once its answer is there.
}

type Asking =
  // With the chart the screen showed when it opened: changed meanwhile, every
  // booking from the dialog is turned away until it opens again.
  | { readonly kind: 'opening' | 'manual'; readonly chart: Chart }
  | { readonly kind: 'reverse'; readonly entry: JournalEntryView }
  | { readonly kind: 'close' }

/**
 * The journal of the business (#321): the bookings of a month with their
 * lines, an opening booking, the reversal of one, and closing a month. As the
 * boards "Journal" draw it.
 */
export function JournalScreen() {
  const [shown, setShown] = useState<Month>(() => monthOf(today()))
  const [asking, setAsking] = useState<Asking | null>(null)
  const mayWrite = useMay('journal.write')
  const view = useQuery({
    queryKey: [...journalKey, shown.year, shown.month],
    queryFn: () => journalMonth(shown.year, shown.month),
  })
  const shownChart = view.data?.chart ?? null
  const close = () => {
    setAsking(null)
  }
  /** After a change: show the month it went into, read afresh. */
  const landed = (month: Month) => {
    setShown(month)
    setAsking(null)
  }

  return (
    <Screen>
      <PageHead
        title="Journal"
        count={view.data?.chart ? view.data.chart.toUpperCase() : undefined}
        actions={
          mayWrite && shownChart ? (
            <>
              <Button
                onClick={() => {
                  setAsking({ kind: 'opening', chart: shownChart })
                }}
              >
                Eröffnungsbuchung
              </Button>
              <Button
                tone="primary"
                icon={Plus}
                onClick={() => {
                  setAsking({ kind: 'manual', chart: shownChart })
                }}
              >
                Buchung erfassen
              </Button>
            </>
          ) : null
        }
      />
      <MonthRow
        shown={shown}
        onShow={setShown}
        view={view.data ?? null}
        mayWrite={mayWrite}
        onClose={() => {
          setAsking({ kind: 'close' })
        }}
      />
      {view.isPending ? <p className="text-[13px] text-ink-muted">Wird geladen.</p> : null}
      {view.isError ? <Empty>{problemOf(view.error)}</Empty> : null}
      {view.data && view.data.chart === null ? (
        <Empty>
          Gebucht wird erst, wenn der Kontenrahmen gewählt ist, unter „Einstellungen“,
          „Kontenrahmen“.
        </Empty>
      ) : null}
      {view.data?.chart ? (
        <EntriesTable
          view={view.data}
          mayWrite={mayWrite}
          onReverse={(entry) => {
            setAsking({ kind: 'reverse', entry })
          }}
        />
      ) : null}
      {asking?.kind === 'opening' || asking?.kind === 'manual' ? (
        <EntryDialog
          key={asking.kind}
          kind={asking.kind}
          chart={asking.chart}
          onClose={close}
          onBooked={landed}
        />
      ) : null}
      {asking?.kind === 'reverse' ? (
        <ReverseDialog entry={asking.entry} onClose={close} onBooked={landed} />
      ) : null}
      {asking?.kind === 'close' ? (
        <CloseDialog month={shown} onClose={close} onClosed={landed} />
      ) : null}
    </Screen>
  )
}

function MonthRow({
  shown,
  onShow,
  view,
  mayWrite,
  onClose,
}: {
  readonly shown: Month
  readonly onShow: (month: Month) => void
  readonly view: JournalView | null
  readonly mayWrite: boolean
  readonly onClose: () => void
}) {
  const before = shifted(shown, -1)
  const after = shifted(shown, 1)
  const closable = periodLockProblem(shown, today()) === null

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Monat">
        <Button
          size="small"
          icon={ChevronLeft}
          onClick={() => {
            onShow(before)
          }}
        >
          {monthLabel(before)}
        </Button>
        <span className="text-[15px] font-semibold" aria-live="polite">
          {monthLabel(shown)}
        </span>
        <Button
          size="small"
          icon={ChevronRight}
          onClick={() => {
            onShow(after)
          }}
        >
          {monthLabel(after)}
        </Button>
      </div>
      {view?.chart ? (
        <div className="flex flex-wrap items-center gap-2.5">
          {view.closed ? (
            <Status tone="locked">
              {view.closedAt ? `Festgeschrieben am ${date(view.closedAt)}` : 'Festgeschrieben'}
            </Status>
          ) : (
            <Status tone="neutral">Offen</Status>
          )}
          {mayWrite && !view.closed && closable ? (
            <Button icon={Lock} onClick={onClose}>
              {`${monthLabel(shown)} festschreiben`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function EntriesTable({
  view,
  mayWrite,
  onReverse,
}: {
  readonly view: JournalView
  readonly mayWrite: boolean
  readonly onReverse: (entry: JournalEntryView) => void
}) {
  const caption = `Buchungen im ${view.period.label}`
  const nameOf = useCustomerNames()
  // What a booking is, and the customer an opening is about (#1291).
  const kindOf = (entry: JournalEntryView) =>
    [entry.kindLabel, nameOf(entry.customerId ?? null)].filter(Boolean).join(', ')

  if (view.entries.length === 0) {
    return <Empty>{`Im ${view.period.label} ist nichts gebucht.`}</Empty>
  }

  const action = (entry: JournalEntryView) => {
    if (entry.reversedBy !== null) {
      const { year, number } = entry.reversedBy

      return (
        <Status tone="neutral" icon={X}>
          {`Storniert mit ${year === entry.year ? String(number) : `${String(year)}-${String(number)}`}`}
        </Status>
      )
    }

    // Also in a closed month: the reversal goes into an open one, on its own day.
    return mayWrite && (entry.kind === 'opening' || entry.kind === 'manual') ? (
      <Button
        size="small"
        onClick={() => {
          onReverse(entry)
        }}
      >
        Stornieren
      </Button>
    ) : null
  }

  return (
    <TablePanel
      caption={caption}
      cards={view.entries.map((entry) => ({
        key: entry.id,
        title: `${String(entry.number)} · ${entry.text}`,
        sub: (
          <>
            {`${date(entry.bookedOn)}, ${kindOf(entry)}`}
            {entry.lines.map((line, index) => (
              <span key={index} className="block">
                {`${line.account} ${line.name ?? ''}: ${line.sideLabel} ${euros(line.amountCents)}`}
              </span>
            ))}
          </>
        ),
        actions: action(entry),
      }))}
      note={immutableNote}
    >
      <thead>
        <tr>
          <Column className="w-[44px]">Nr.</Column>
          <Column className="w-[92px]">Datum</Column>
          <Column className="min-w-[180px]">Text</Column>
          <Column className="w-[60px]">Konto</Column>
          <Column className="w-[200px]">Bezeichnung</Column>
          <Column numeric className="w-[108px]">
            Soll
          </Column>
          <Column numeric className="w-[108px]">
            Haben
          </Column>
          <Column className="w-[136px]">
            <span className="sr-only">Storno</span>
          </Column>
        </tr>
      </thead>
      <tbody>
        {view.entries.map((entry) => (
          <Fragment key={entry.id}>
            {entry.lines.map((line, index) => (
              <tr key={index}>
                <Cell className="font-semibold">{index === 0 ? String(entry.number) : ''}</Cell>
                <Cell>{index === 0 ? date(entry.bookedOn) : ''}</Cell>
                <Cell>
                  {index === 0 ? (
                    <>
                      <span className="font-medium">{entry.text}</span>
                      <span className="block text-[12px] text-ink-faint">{kindOf(entry)}</span>
                    </>
                  ) : null}
                </Cell>
                <Cell className="font-semibold">{line.account}</Cell>
                <Cell>{line.name ?? ''}</Cell>
                <Cell numeric className="font-medium">
                  {line.side === 'debit' ? euros(line.amountCents) : ''}
                </Cell>
                <Cell numeric className="font-medium">
                  {line.side === 'credit' ? euros(line.amountCents) : ''}
                </Cell>
                <Cell className="text-right">{index === 0 ? action(entry) : null}</Cell>
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </TablePanel>
  )
}

interface LineDraft {
  readonly account: string
  readonly side: JournalSide
  readonly amount: string
}

const sideOptions = (['debit', 'credit'] as const).map((side) => ({
  value: side,
  label: journalSideLabels[side],
}))

/** An opening booking, or one by hand (#341): the same form, against the carryforward or against any account. */
function EntryDialog({
  kind,
  chart,
  onClose,
  onBooked,
}: {
  readonly kind: 'opening' | 'manual'
  readonly chart: Chart
  readonly onClose: () => void
  readonly onBooked: (month: Month) => void
}) {
  const queries = useQueryClient()
  const [bookedOn, setBookedOn] = useState(() => today())
  const [text, setText] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [lines, setLines] = useState<readonly LineDraft[]>([
    { account: '', side: 'debit', amount: '' },
    { account: kind === 'opening' ? '9000' : '', side: 'credit', amount: '' },
  ])
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sums = lines.reduce(
    (sum, line) => {
      const cents = parseEuros(line.amount) ?? 0

      return line.side === 'debit'
        ? { ...sum, debit: sum.debit + cents }
        : { ...sum, credit: sum.credit + cents }
    },
    { debit: 0, credit: 0 },
  )
  const change = (index: number, changed: Partial<LineDraft>) => {
    setLines((current) =>
      current.map((line, at) => (at === index ? { ...line, ...changed } : line)),
    )
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    const amounts = lines.map((line) => parseEuros(line.amount))

    if (amounts.some((amount) => amount === null)) {
      setProblem('Ein Betrag ist eine Zahl in Euro, etwa 12.500,00.')

      return
    }

    setBusy(true)
    setProblem(null)

    try {
      const view = await bookEntry(kind, {
        chart,
        bookedOn,
        text: text.trim(),
        lines: lines.map((line, index) => ({
          account: line.account.trim(),
          side: line.side,
          amountCents: amounts[index] ?? 0,
        })),
        ...(customerId === '' ? {} : { customerId }),
      })
      await took(queries, view)
      onBooked(monthOf(bookedOn))
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)

      // The month may have been closed meanwhile, or the chart changed: the
      // screen behind the dialog shows what the server holds.
      void queries.invalidateQueries({ queryKey: journalKey }).catch(() => undefined)
    }
  }

  return (
    <Dialog
      title={kind === 'opening' ? 'Eröffnungsbuchung' : 'Buchung von Hand'}
      onClose={busy ? ignore : onClose}
      width={640}
    >
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
            <Field
              label="Buchungsdatum"
              type="date"
              required
              starred
              value={bookedOn}
              onChange={(event) => {
                setBookedOn(event.target.value)
              }}
            />
            <Field
              label="Text"
              required
              starred
              maxLength={60}
              hint="Höchstens 60 Zeichen."
              value={text}
              onChange={(event) => {
                setText(event.target.value)
              }}
            />
          </div>
          <NamedCustomerField value={customerId} textLabel="Text" onChange={setCustomerId} />
          {lines.map((line, index) => (
            <div
              key={index}
              className="grid gap-2.5 sm:grid-cols-[130px_130px_minmax(0,1fr)]"
              role="group"
              aria-label={`Zeile ${String(index + 1)}`}
            >
              <Field
                label="Konto"
                inputMode="numeric"
                required
                value={line.account}
                onChange={(event) => {
                  change(index, { account: event.target.value })
                }}
              />
              <SelectField
                label="Seite"
                value={line.side}
                options={sideOptions}
                onChange={(value) => {
                  change(index, { side: value as JournalSide })
                }}
              />
              <Field
                label="Betrag"
                numeric
                unit="€"
                inputMode="decimal"
                required
                value={line.amount}
                onChange={(event) => {
                  change(index, { amount: event.target.value })
                }}
              />
              {index >= 2 ? (
                <Button
                  size="small"
                  icon={Trash2}
                  className="self-end"
                  onClick={() => {
                    setLines((current) => current.filter((_, at) => at !== index))
                  }}
                >
                  Zeile entfernen
                </Button>
              ) : null}
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              size="small"
              icon={Plus}
              onClick={() => {
                setLines((current) => [...current, { account: '', side: 'debit', amount: '' }])
              }}
            >
              Zeile hinzufügen
            </Button>
            <span className="text-[13px] text-ink-muted">
              {`Soll ${euros(sums.debit)} · Haben ${euros(sums.credit)}`}
            </span>
          </div>
          <p className="m-0 text-[13px] text-ink-muted">
            {kind === 'opening'
              ? 'Eine Eröffnungsbuchung geht auf Bestandskonten wie Bank und Kasse und gegen 9000 Saldenvorträge. Erlöse und Aufwand beginnen jedes Jahr bei null.'
              : 'Für alles ohne Rechnung: Löhne, Versicherungen, Abschreibungen, Bankgebühren, die Umsatzsteuer an das Finanzamt. Der Aufwand steht im Soll, die Bank im Haben. Was Umsatzsteuer enthält, kommt als Eingangsrechnung. Fehlt ein Konto, legt es „Einstellungen“, „Kontenrahmen“ an.'}
          </p>
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              Buchen
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

function ReverseDialog({
  entry,
  onClose,
  onBooked,
}: {
  readonly entry: JournalEntryView
  readonly onClose: () => void
  readonly onBooked: (month: Month) => void
}) {
  const queries = useQueryClient()
  const [bookedOn, setBookedOn] = useState(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const total = entry.lines
    .filter((line) => line.side === 'debit')
    .reduce((sum, line) => sum + line.amountCents, 0)

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setProblem(null)

    try {
      const answer = await reverseBooking(entry.id, bookedOn)

      await took(queries, answer)
      await markReversed(queries, entry, answer)
      onBooked(monthOf(bookedOn))
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)

      // Another desk may have reversed it meanwhile: the month of the booking
      // shows what the server holds once the dialog is gone.
      const month = monthOf(entry.bookedOn)

      void queries
        .invalidateQueries({ queryKey: [...journalKey, month.year, month.month] })
        .catch(() => undefined)
    }
  }

  return (
    <Dialog title="Buchung stornieren" onClose={busy ? ignore : onClose} width={520}>
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <p className="m-0 text-[14px]">
            {`Buchung ${String(entry.number)} vom ${date(entry.bookedOn)}, ${entry.text}, ${euros(total)}.`}
          </p>
          <Field
            label="Buchungsdatum"
            type="date"
            required
            starred
            hint="Nicht vor der Buchung und in einem Monat, der nicht festgeschrieben ist."
            value={bookedOn}
            onChange={(event) => {
              setBookedOn(event.target.value)
            }}
          />
          <p className="m-0 text-[13px] text-ink-muted">
            Das Storno bucht die Zeilen der Buchung auf der anderen Seite und verweist auf sie. Die
            Buchung selbst bleibt stehen.
          </p>
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={X} disabled={busy}>
              Stornieren
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

function CloseDialog({
  month,
  onClose,
  onClosed,
}: {
  readonly month: Month
  readonly onClose: () => void
  readonly onClosed: (month: Month) => void
}) {
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const label = monthLabel(month)

  async function confirm() {
    setBusy(true)

    try {
      await took(queries, await closeMonth(month.year, month.month))
      onClosed(month)
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
      // Another desk may have closed it meanwhile: the month behind the
      // dialog shows what the server holds, not what it showed before.
      void queries
        .invalidateQueries({ queryKey: [...journalKey, month.year, month.month] })
        .catch(() => undefined)
    }
  }

  return (
    <Confirm
      open
      title={`${label} festschreiben`}
      confirm="Festschreiben"
      tone="primary"
      busy={busy}
      onCancel={busy ? ignore : onClose}
      onConfirm={() => void confirm()}
    >
      {problem ??
        `Danach nimmt ${label} keine Buchung mehr an. Das lässt sich nicht zurücknehmen; eine Korrektur geht dann in einen offenen Monat.`}
    </Confirm>
  )
}
