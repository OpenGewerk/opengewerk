import {
  cashEntryKindLabels,
  cashEntryNamesCustomer,
  cashEntryProblem,
  type CashReceiptTax,
  type IsoDate,
  writtenCashEntryKinds,
  type WrittenCashEntryKind,
} from '@opengewerk/domain'
import {
  Button,
  Cell,
  Column,
  Confirm,
  Dialog,
  DialogActions,
  Field,
  Panel,
  SelectField,
  Status,
  TablePanel,
} from '@opengewerk/platform-web'
import { date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { RequestRefused, text as textOf, useRecord } from '@opengewerk/platform-web/sync'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useAuthorName } from '../../app/defects.js'
import { useMay } from '../../app/queries.js'
import { answeredNo, problemOf, sentenceFor, useMoneyRequest } from '../../app/money-request.js'
import {
  cashBook,
  type CashBookLine,
  cashBookKey,
  cashNoteInvoices,
  type CashOpening,
  type OpenCashNote,
  reverseCashEntry,
  takeCashNote,
  writeCashEntry,
} from '../../session/cash-book.js'
import { openItems } from '../../session/open-items.js'
import { EarlierRequest } from '../earlier-request.js'
import { Fact, Facts } from '../layout.js'
import { NamedCustomerField, useCustomerNames } from '../named-customer.js'
import { UnansweredBookings } from '../unanswered-bookings.js'
import { incomingChanged } from './incoming-invoices.js'
import { openItemsKey, paymentsChanged } from './open-items.js'

/**
 * The cash book without a till (#336, decided by Moritz on 15.12.2026): every
 * movement of cash on a numbered line with the balance after it, booked and
 * locked at once, and the cash technicians noted at jobs until the office
 * takes it. Boards "Kassenbuch", "Kassenbuch, eintragen", "Kassenbuch,
 * Bareinnahme ohne Rechnung", "Kassenbuch, Geld vom Monteur entgegennehmen"
 * and "Kassenbuch, Eintrag stornieren" of the canvas, version 288.
 */

const monthNames = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
]

function monthLabel(month: string): string {
  return `${monthNames[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`
}

/** The month before, as `YYYY-MM`. */
function monthBefore(month: string): string {
  const year = Number(month.slice(0, 4))
  const number = Number(month.slice(5, 7))

  return number === 1
    ? `${String(year - 1)}-12`
    : `${String(year)}-${String(number - 1).padStart(2, '0')}`
}

/**
 * This month and the 23 before it, newest first, and back to the first month
 * of the book when it goes further: every line stays to be seen and reversed.
 */
function monthsUpTo(month: string, first: string | null | undefined): string[] {
  const months = [month]

  for (;;) {
    const last = months[months.length - 1] as string

    if (months.length >= 24 && (first === null || first === undefined || last <= first)) {
      return months
    }

    months.push(monthBefore(last))
  }
}

const rules =
  'Jeder Eintrag wird sofort gebucht und festgeschrieben. Ändern lässt er sich nicht; eine falsche Zeile hebt ein Storno ' +
  'mit eigener Nummer auf. Der Bestand darf nach keiner Zeile unter null fallen. OpenGewerk ist keine Registrierkasse: Hier ' +
  'wird aufgezeichnet, was bar eingenommen und ausgegeben wurde, nicht an der Kasse kassiert.'

function Problem({ children }: { readonly children: string | null }) {
  return children ? (
    <p role="alert" className="m-0 text-body font-semibold text-conflict">
      {children}
    </p>
  ) : null
}

function ignore(): void {
  // Nothing: a dialog closes once its answer is there.
}

/** The cash book and everything a line in it moves, read afresh after a change. */
function cashChanged(queries: QueryClient): void {
  void queries.invalidateQueries({ queryKey: cashBookKey }).catch(() => undefined)
  // The reversal of what a supplier got opens his invoice again (#1324).
  incomingChanged(queries)
  paymentsChanged(queries)
}

type Asking =
  | { readonly kind: 'write' }
  | { readonly kind: 'take'; readonly note: OpenCashNote }
  | { readonly kind: 'reverse'; readonly line: CashBookLine }

export function CashBookScreen() {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  const thisMonth = today().slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [asking, setAsking] = useState<Asking | null>(null)
  const book = useQuery({
    queryKey: [...cashBookKey, month],
    queryFn: () => cashBook(month),
    enabled: mayRead,
  })
  const close = () => {
    setAsking(null)
  }
  const data = mayRead ? book.data : undefined
  const lines = data?.lines ?? []
  const incoming = lines.filter((line) => line.amountCents > 0)
  const outgoing = lines.filter((line) => line.amountCents < 0)
  const withTechnicians = (data?.notes ?? []).reduce((sum, note) => sum + note.amountCents, 0)
  const last = lines[lines.length - 1]

  return (
    <Screen>
      <PageHead
        title="Kassenbuch"
        count={
          data
            ? `${monthLabel(month)}, ${String(lines.length)} ${lines.length === 1 ? 'Eintrag' : 'Einträge'}`
            : undefined
        }
        actions={
          <span className="flex flex-wrap items-end gap-2">
            <SelectField
              label="Monat"
              value={month}
              options={monthsUpTo(thisMonth, data?.firstMonth).map((value) => ({
                value,
                label: monthLabel(value),
              }))}
              onChange={setMonth}
            />
            {mayWrite ? (
              <Button
                tone="primary"
                icon={Plus}
                onClick={() => {
                  setAsking({ kind: 'write' })
                }}
              >
                Eintragen
              </Button>
            ) : null}
          </span>
        }
      />
      {mayWrite ? <UnansweredBookings /> : null}
      {!mayRead ? <Empty>Das Kassenbuch sieht, wer Zahlungen sehen darf.</Empty> : null}
      {mayRead && book.isPending ? (
        <p className="text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && book.isError ? (
        <Empty>
          {book.error instanceof RequestRefused && book.error.status === 422
            ? book.error.message
            : 'Das Kassenbuch steht auf dem Server und lässt sich ohne Verbindung nicht anzeigen.'}
        </Empty>
      ) : null}
      {data ? (
        <>
          <div className="sm:hidden">
            <Facts>
              <Fact label="Bestand heute">{euros(data.todayCents)}</Fact>
              <Fact label="Beim Monteur">{euros(withTechnicians)}</Fact>
            </Facts>
          </div>
          <div className="grid gap-3 max-sm:hidden sm:grid-cols-4">
            <Figure
              title="Bestand heute"
              value={euros(data.todayCents)}
              sub={`am ${date(today() as IsoDate)}`}
            />
            <Figure
              title={`Einnahmen im ${monthNames[Number(month.slice(5, 7)) - 1] ?? ''}`}
              value={euros(incoming.reduce((sum, line) => sum + line.amountCents, 0))}
              sub={entries(incoming.length)}
            />
            <Figure
              title={`Ausgaben im ${monthNames[Number(month.slice(5, 7)) - 1] ?? ''}`}
              value={euros(-outgoing.reduce((sum, line) => sum + line.amountCents, 0))}
              sub={entries(outgoing.length)}
            />
            <Figure
              title="Beim Monteur"
              value={euros(withTechnicians)}
              sub={
                data.notes.length === 1
                  ? '1 Barzahlung'
                  : `${String(data.notes.length)} Barzahlungen`
              }
              waiting={data.notes.length > 0}
            />
          </div>
          {data.notes.length > 0 ? (
            <WithTechnicians
              notes={data.notes}
              mayWrite={mayWrite}
              onTake={(note) => {
                setAsking({ kind: 'take', note })
              }}
            />
          ) : null}
          <LinesTable
            month={month}
            openingCents={data.openingCents}
            lines={lines}
            openings={data.openings ?? []}
            mayWrite={mayWrite}
            onReverse={(line) => {
              setAsking({ kind: 'reverse', line })
            }}
          />
        </>
      ) : null}
      {asking?.kind === 'write' ? (
        <EntryDialog lastNumber={last?.number ?? null} onClose={close} />
      ) : null}
      {asking?.kind === 'take' ? <TakeDialog note={asking.note} onClose={close} /> : null}
      {asking?.kind === 'reverse' ? <ReverseDialog line={asking.line} onClose={close} /> : null}
    </Screen>
  )
}

function entries(count: number): string {
  return count === 1 ? '1 Eintrag' : `${String(count)} Einträge`
}

function Figure({
  title,
  value,
  sub,
  waiting = false,
}: {
  readonly title: string
  readonly value: string
  readonly sub: string
  readonly waiting?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px] rounded-card border border-line bg-surface px-3.5 py-2.5">
      <span className="text-[13px] text-ink-muted">{title}</span>
      <span
        className={`numeric text-[20px] font-semibold ${waiting ? 'text-waiting' : 'text-ink'}`}
      >
        {value}
      </span>
      <span className="text-[12px] text-ink-faint">{sub}</span>
    </div>
  )
}

/** The cash a technician noted at a job and has not handed over yet. */
function WithTechnicians({
  notes,
  mayWrite,
  onTake,
}: {
  readonly notes: readonly OpenCashNote[]
  readonly mayWrite: boolean
  readonly onTake: (note: OpenCashNote) => void
}) {
  return (
    <Panel title="Beim Monteur">
      <ul className="m-0 flex list-none flex-col p-0">
        {notes.map((note) => (
          <NoteRow key={note.id} note={note} mayWrite={mayWrite} onTake={onTake} />
        ))}
      </ul>
      <p className="m-0 mt-1.5 text-[12px] leading-[1.5] text-ink-faint">
        Vermerkt auf der Baustelle, noch nicht im Kassenbuch. In die Kasse kommt das Geld, wenn das
        Büro es entgegennimmt.
      </p>
    </Panel>
  )
}

function noted(note: OpenCashNote): string {
  return berlinMoment(note.receivedAt)
}

function NoteRow({
  note,
  mayWrite,
  onTake,
}: {
  readonly note: OpenCashNote
  readonly mayWrite: boolean
  readonly onTake: (note: OpenCashNote) => void
}) {
  const author = useAuthorName()
  const job = useRecord('jobs', note.jobId)
  const customer = useRecord('customers', note.customerId)

  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-row py-1 last:border-b-0">
      <span className="flex min-w-0 flex-col gap-0.5 text-[14px]">
        <span>
          <b className="numeric">{euros(note.amountCents)}</b>
          {` bar erhalten am ${noted(note)}, von ${author(note.createdBy)}`}
        </span>
        <span className="text-[13px] text-ink-faint">
          <Link to={`/auftraege/${note.jobId}`} className="text-ink-faint">
            {job ? textOf(job, 'number') || 'Auftrag' : 'Auftrag'}
          </Link>
          {` ${job ? textOf(job, 'designation') : ''}${customer ? `, ${textOf(customer, 'name')}` : ''}`}
        </span>
      </span>
      <span className="grow" />
      {mayWrite ? (
        <Button
          tone="primary"
          icon={Check}
          onClick={() => {
            onTake(note)
          }}
        >
          Geld entgegennehmen
        </Button>
      ) : null}
    </li>
  )
}

function textOfLine(line: CashBookLine, customer: string | null): string {
  if (line.kind === 'reversal') {
    return line.text
  }

  const parts = [line.invoiceNumber, line.supplierName, customer, line.text].filter(
    (part): part is string => part !== null && part !== '',
  )

  return parts.join(', ')
}

/** An amount in a column of the table, without the sign of the currency the heading names. */
function plain(cents: number): string {
  return euros(cents).replace(/\s€$/u, '')
}

/** The last day of the month before a month (`YYYY-MM`). */
function lastDayBefore(month: string): IsoDate {
  const day = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 0))

  return day.toISOString().slice(0, 10) as IsoDate
}

type Row =
  | { readonly kind: 'line'; readonly line: CashBookLine }
  | { readonly kind: 'opening'; readonly opening: CashOpening }

function onOf(row: Row): string {
  return row.kind === 'line' ? row.line.on : row.opening.on
}

/** A cash balance taken over in the journal, or its reversal. */
function openingLabel(opening: CashOpening): string {
  return opening.amountCents >= 0 ? 'Übernommener Bestand' : 'Storno des übernommenen Bestands'
}

/**
 * The lines of the month with the balance after each, and the balance at the
 * end of each day. A cash balance taken over in the journal stands before the
 * lines of its day, as the balance counts it.
 */
function LinesTable({
  month,
  openingCents,
  lines,
  openings,
  mayWrite,
  onReverse,
}: {
  readonly month: string
  readonly openingCents: number
  readonly lines: readonly CashBookLine[]
  readonly openings: readonly CashOpening[]
  readonly mayWrite: boolean
  readonly onReverse: (line: CashBookLine) => void
}) {
  const nameOf = useCustomerNames()
  const textOf = (line: CashBookLine) => textOfLine(line, nameOf(line.customerId ?? null))
  const reversible = (line: CashBookLine) =>
    mayWrite && line.kind !== 'reversal' && line.reversedBy === null
  const days = [
    ...new Set([...openings.map((opening) => opening.on), ...lines.map((line) => line.on)]),
  ].sort()
  const rows: Row[] = days.flatMap((day) => [
    ...openings
      .filter((opening) => opening.on === day)
      .map((opening) => ({ kind: 'opening', opening }) as const),
    ...lines.filter((line) => line.on === day).map((line) => ({ kind: 'line', line }) as const),
  ])
  const closesDay = (index: number) => {
    const next = rows[index + 1]
    const row = rows[index]

    return row !== undefined && (next === undefined || onOf(next) !== onOf(row))
  }

  return (
    <TablePanel
      caption="Einträge im Kassenbuch"
      cards={rows.map((row) =>
        row.kind === 'opening'
          ? {
              key: `opening-${row.opening.on}-${String(row.opening.amountCents)}`,
              title: openingLabel(row.opening),
              sub: `${date(row.opening.on)}, Eröffnungsbuchung im Journal, Bestand danach ${euros(row.opening.balanceCents)}`,
              right: (
                <span className="numeric font-semibold">{euros(row.opening.amountCents)}</span>
              ),
            }
          : {
              key: row.line.id,
              title: `Nr. ${String(row.line.number)}, ${row.line.label}`,
              sub: (
                <>
                  {`${date(row.line.on)}${textOf(row.line) === '' ? '' : `, ${textOf(row.line)}`}`}
                  <span className="block">{`Bestand danach ${euros(row.line.balanceCents)}`}</span>
                  {row.line.reversedBy !== null ? (
                    <span className="mt-1 block">
                      <Status tone="neutral">Storniert</Status>
                    </span>
                  ) : null}
                </>
              ),
              right: <span className="numeric font-semibold">{euros(row.line.amountCents)}</span>,
              ...(reversible(row.line)
                ? {
                    actions: (
                      <Button
                        size="small"
                        aria-label={`Eintrag Nr. ${String(row.line.number)} stornieren`}
                        onClick={() => {
                          onReverse(row.line)
                        }}
                      >
                        Stornieren
                      </Button>
                    ),
                  }
                : {}),
            },
      )}
      cardsEmpty={
        <p className="m-0 text-[13px] text-ink-muted">In diesem Monat gibt es keinen Eintrag.</p>
      }
      note={rules}
    >
      <thead>
        <tr>
          <Column className="w-[52px]">Nr.</Column>
          <Column className="w-[86px]">Tag</Column>
          <Column className="w-[170px]">Art</Column>
          <Column className="min-w-[160px]">Text</Column>
          <Column numeric className="w-[90px]">
            Einnahme
          </Column>
          <Column numeric className="w-[90px]">
            Ausgabe
          </Column>
          <Column numeric className="w-[92px]">
            Bestand
          </Column>
          <Column className="w-[104px]">
            <span className="sr-only">Aktion</span>
          </Column>
        </tr>
      </thead>
      <tbody>
        <tr>
          <Cell>{null}</Cell>
          <Cell>{date(lastDayBefore(month))}</Cell>
          <Cell className="text-ink-muted">Anfangsbestand</Cell>
          <Cell className="text-ink-faint">Bestand am Ende des Vormonats</Cell>
          <Cell numeric>{null}</Cell>
          <Cell numeric>{null}</Cell>
          <Cell numeric className="font-semibold">
            {plain(openingCents)}
          </Cell>
          <Cell>{null}</Cell>
        </tr>
        {rows.map((row, index) =>
          row.kind === 'opening' ? (
            <OpeningRows
              key={`opening-${String(index)}`}
              opening={row.opening}
              closesDay={closesDay(index)}
            />
          ) : (
            <LineRows
              key={row.line.id}
              line={row.line}
              text={textOf(row.line)}
              closesDay={closesDay(index)}
              reversible={reversible(row.line)}
              onReverse={onReverse}
            />
          ),
        )}
        {rows.length === 0 ? (
          <tr>
            <Cell colSpan={8} className="text-ink-muted">
              In diesem Monat gibt es keinen Eintrag.
            </Cell>
          </tr>
        ) : null}
      </tbody>
    </TablePanel>
  )
}

function DayClose({ on, balanceCents }: { readonly on: IsoDate; readonly balanceCents: number }) {
  return (
    <tr>
      <Cell className="text-[12px] font-semibold text-ink-muted">{date(on)}</Cell>
      <Cell>{null}</Cell>
      <Cell>{null}</Cell>
      <Cell className="text-[12px] text-ink-muted">Bestand am Ende des Tages</Cell>
      <Cell numeric>{null}</Cell>
      <Cell numeric>{null}</Cell>
      <Cell numeric className="text-[12px] font-semibold">
        {plain(balanceCents)}
      </Cell>
      <Cell>{null}</Cell>
    </tr>
  )
}

function OpeningRows({
  opening,
  closesDay,
}: {
  readonly opening: CashOpening
  readonly closesDay: boolean
}) {
  return (
    <>
      <tr>
        <Cell>{null}</Cell>
        <Cell>{date(opening.on)}</Cell>
        <Cell className="text-ink-muted">{openingLabel(opening)}</Cell>
        <Cell className="text-ink-faint">Eröffnungsbuchung im Journal</Cell>
        <Cell numeric>{opening.amountCents > 0 ? plain(opening.amountCents) : null}</Cell>
        <Cell numeric>{opening.amountCents < 0 ? plain(-opening.amountCents) : null}</Cell>
        <Cell numeric className="font-semibold">
          {plain(opening.balanceCents)}
        </Cell>
        <Cell>{null}</Cell>
      </tr>
      {closesDay ? <DayClose on={opening.on} balanceCents={opening.balanceCents} /> : null}
    </>
  )
}

function LineRows({
  line,
  text,
  closesDay,
  reversible,
  onReverse,
}: {
  readonly line: CashBookLine
  readonly text: string
  readonly closesDay: boolean
  readonly reversible: boolean
  readonly onReverse: (line: CashBookLine) => void
}) {
  const reversed = line.reversedBy !== null

  return (
    <>
      <tr>
        <Cell numeric className="font-semibold">
          {String(line.number)}
        </Cell>
        <Cell>{date(line.on)}</Cell>
        <Cell>
          {line.label}
          {reversed ? (
            <span className="mt-[3px] block">
              <Status tone="neutral">Storniert</Status>
            </span>
          ) : null}
        </Cell>
        <Cell className="text-ink-muted">{text}</Cell>
        <Cell numeric className={reversed ? 'line-through' : ''}>
          {line.amountCents > 0 ? plain(line.amountCents) : null}
        </Cell>
        <Cell numeric>{line.amountCents < 0 ? plain(-line.amountCents) : null}</Cell>
        <Cell numeric className="font-semibold">
          {plain(line.balanceCents)}
        </Cell>
        <Cell className="text-right">
          {reversible ? (
            <Button
              size="small"
              aria-label={`Eintrag Nr. ${String(line.number)} stornieren`}
              onClick={() => {
                onReverse(line)
              }}
            >
              Stornieren
            </Button>
          ) : null}
        </Cell>
      </tr>
      {closesDay ? <DayClose on={line.on} balanceCents={line.balanceCents} /> : null}
    </>
  )
}

const kindHint =
  'Rechnung bar bezahlt gleicht die Rechnung aus wie eine Zahlung unter „Offene Posten“, nur in die Kasse. ' +
  'Was ohne Rechnung bar eingenommen wird, steht unter „Bareinnahme ohne Rechnung“. Eine Rechnung, die der Betrieb bar ' +
  'bezahlt, wird unter „Eingangsrechnungen“ erfasst und dort aus der Kasse bezahlt.'

const receiptHint =
  'Ohne Rechnung ist die Notiz der Nachweis, wofür das Geld kam; die Einzelaufzeichnungen, etwa Kassenzettel, ' +
  'werden dazu aufbewahrt. Auch als Tagessumme möglich.'

const taxOptions: readonly { readonly value: CashReceiptTax; readonly label: string }[] = [
  { value: 'standard', label: '19 %' },
  { value: 'reduced', label: '7 %' },
  { value: 'small_business', label: 'Kleinunternehmer (§ 19 UStG)' },
  { value: 'tax_free', label: 'Steuerfrei (§ 4 Nr. 8 bis 29 UStG)' },
]

/** A new line, typed in the office: the boards "Kassenbuch, eintragen" and "Bareinnahme ohne Rechnung". */
function EntryDialog({
  lastNumber,
  onClose,
}: {
  readonly lastNumber: number | null
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  // Drawn once: a line sent again after a lost answer is written once.
  const request = useMoneyRequest<Parameters<typeof writeCashEntry>[0]>('cash entry', onClose)
  const [kind, setKind] = useState<WrittenCashEntryKind>('invoice')
  const [on, setOn] = useState<string>(() => today())
  const [amount, setAmount] = useState('')
  const [documentId, setDocumentId] = useState('')
  const [tax, setTax] = useState<CashReceiptTax>('standard')
  const [note, setNote] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  // The request whose answer was lost: sent again as it was, with its key.
  const [unclear, setUnclear] = useState<Parameters<typeof writeCashEntry>[0] | null>(null)
  const [busy, setBusy] = useState(false)
  const open = useQuery({
    queryKey: [...openItemsKey, 'cash-book'],
    queryFn: () => openItems(),
    enabled: kind === 'invoice',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const invoices = open.data?.invoices ?? []

  // Closed while it is open whether the last request arrived: the book loads
  // again and shows whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      cashChanged(queries)
    }

    onClose()
  }

  /** The line as it is sent, with its invoice: two of the same amount may go to two of them. */
  const summaryOf = (entry: Parameters<typeof writeCashEntry>[0]) => {
    const invoice = invoices.find((each) => each.documentId === entry.documentId)

    return (
      `${cashEntryKindLabels[entry.kind]} über ${euros(entry.amountCents)} am ${date(entry.on)}` +
      (invoice === undefined
        ? ''
        : `, Rechnung ${invoice.number ?? 'ohne Nummer'} von ${invoice.customerName}`)
    )
  }

  async function send(entry: Parameters<typeof writeCashEntry>[0]) {
    const post = () => writeCashEntry(entry)

    setBusy(true)
    request.sending(entry, {
      summary: summaryOf(entry),
      post,
      changed: () => {
        cashChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(entry)

      cashChanged(queries)

      if (stillHere) {
        onClose()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(entry, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
      } else if (entry.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(entry)
      }
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    const amountCents = parseEuros(amount)
    const found =
      (kind === 'invoice' && documentId === '' ? 'Bitte die Rechnung wählen.' : null) ??
      cashEntryProblem(
        {
          kind,
          on,
          amountCents,
          text: note,
          ...(kind === 'receipt' ? { tax } : {}),
        },
        today() as IsoDate,
      )

    setProblem(found)

    if (found !== null || amountCents === null) {
      return
    }

    await send({
      kind,
      on: on as IsoDate,
      amountCents,
      text: note,
      key: request.key,
      ...(kind === 'receipt' ? { tax } : {}),
      ...(kind === 'invoice' ? { documentId } : {}),
      ...(cashEntryNamesCustomer(kind) && customerId !== '' ? { customerId } : {}),
    })
  }

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="In das Kassenbuch eintragen" onClose={busy ? ignore : close} width={520}>
        <EarlierRequest
          summary={earlier.booking.summary}
          problem={problem}
          busy={busy}
          onAgain={() => void send(earlier.body)}
          onNew={() => {
            request.forget()
            setProblem(null)
          }}
          onClose={close}
        />
      </Dialog>
    )
  }

  return (
    <Dialog title="In das Kassenbuch eintragen" onClose={busy ? ignore : close} width={640}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <fieldset
            disabled={unclear !== null}
            className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
          >
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px]">
              <SelectField
                label="Art"
                required
                starred
                value={kind}
                options={writtenCashEntryKinds.map((value) => ({
                  value,
                  label: cashEntryKindLabels[value],
                }))}
                onChange={(value) => {
                  setKind(value as WrittenCashEntryKind)
                  setProblem(null)
                }}
              />
              <Field
                label="Tag"
                type="date"
                required
                starred
                max={today()}
                value={on}
                onChange={(event) => {
                  setOn(event.target.value)
                  setProblem(null)
                }}
              />
            </div>
            {kind === 'invoice' ? (
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px]">
                <SelectField
                  label="Rechnung"
                  required
                  starred
                  value={documentId}
                  options={[
                    { value: '', label: open.isPending ? 'Wird geladen' : 'Bitte wählen' },
                    ...invoices.map((invoice) => ({
                      value: invoice.documentId,
                      label: `${invoice.number ?? 'ohne Nummer'}, ${invoice.customerName}, offen ${euros(invoice.openCents)}`,
                    })),
                  ]}
                  onChange={(value) => {
                    setDocumentId(value)
                    const chosen = invoices.find((invoice) => invoice.documentId === value)

                    if (chosen) {
                      setAmount(euros(chosen.openCents).replace(' €', ''))
                    }

                    setProblem(null)
                  }}
                />
                <Field
                  label="Betrag in Euro"
                  required
                  starred
                  numeric
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value)
                    setProblem(null)
                  }}
                />
              </div>
            ) : (
              <div
                className={`grid gap-3 ${kind === 'receipt' ? 'sm:grid-cols-[170px_minmax(0,1fr)]' : 'sm:grid-cols-[170px]'}`}
              >
                <Field
                  label={kind === 'receipt' ? 'Betrag in Euro, brutto' : 'Betrag in Euro'}
                  required
                  starred
                  numeric
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value)
                    setProblem(null)
                  }}
                />
                {kind === 'receipt' ? (
                  <SelectField
                    label="Umsatzsteuer"
                    required
                    starred
                    value={tax}
                    options={taxOptions}
                    onChange={(value) => {
                      setTax(value as CashReceiptTax)
                      setProblem(null)
                    }}
                  />
                ) : null}
              </div>
            )}
            <Field
              label="Notiz"
              required={kind === 'receipt'}
              starred={kind === 'receipt'}
              value={note}
              hint={kind === 'receipt' ? receiptHint : undefined}
              onChange={(event) => {
                setNote(event.target.value)
                setProblem(null)
              }}
            />
            {cashEntryNamesCustomer(kind) ? (
              <NamedCustomerField
                value={customerId}
                textLabel="Notiz"
                onChange={(value) => {
                  setCustomerId(value)
                  setProblem(null)
                }}
              />
            ) : null}
            <p className="m-0 text-[13px] leading-normal text-ink-muted">{kindHint}</p>
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              {`Der Eintrag wird sofort gebucht und festgeschrieben, als Nr. ${String((lastNumber ?? 0) + 1)} oder die nächste freie. Ändern lässt er sich danach nicht, nur stornieren.`}
            </p>
          </fieldset>
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              {unclear === null ? 'Eintragen und buchen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

const takeHint =
  'Die Zahlung zählt ab dem Tag beim Kunden: an dem Tag ist die Rechnung bezahlt, und bei Ist-Versteuerung wird die ' +
  'Umsatzsteuer fällig. In die Kasse kommt das Geld am Tag der Übergabe.'

/** The board "Kassenbuch, Geld vom Monteur entgegennehmen". */
function TakeDialog({
  note,
  onClose,
}: {
  readonly note: OpenCashNote
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const author = useAuthorName()
  const job = useRecord('jobs', note.jobId)
  const customer = useRecord('customers', note.customerId)
  const [documentId, setDocumentId] = useState('')
  const [on, setOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Asked at the note and not from the open items, which leave out the
  // invoices of a customer restricted on a request for deletion (#1289).
  const open = useQuery({
    queryKey: [...openItemsKey, note.id, 'cash-note'],
    queryFn: () => cashNoteInvoices(note.id),
    refetchOnWindowFocus: false,
    gcTime: 0,
  })

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)

    try {
      await takeCashNote(note.id, {
        documentId: documentId === '' ? null : documentId,
        on: on as IsoDate,
        // Of the note the dialog was opened on: taken and given back by a
        // reversal since, it is refused (#1321).
        version: note.version,
      })
      cashChanged(queries)
      onClose()
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
      cashChanged(queries)
    }
  }

  return (
    <Dialog title="Geld vom Monteur entgegennehmen" onClose={busy ? ignore : onClose} width={600}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <Facts>
            <Fact label="Vermerkt">{`${author(note.createdBy)}, ${noted(note)}`}</Fact>
            <Fact label="Auftrag">
              {job ? `${textOf(job, 'number')} ${textOf(job, 'designation')}`.trim() : 'Auftrag'}
            </Fact>
            <Fact label="Kunde">{customer ? textOf(customer, 'name') : ''}</Fact>
            <Fact label="Bar erhalten">{euros(note.amountCents)}</Fact>
          </Facts>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px]">
            <SelectField
              label="Auf die Rechnung"
              required
              starred
              value={documentId}
              disabled={!open.isSuccess}
              options={[
                { value: '', label: 'Ohne Rechnung, als Guthaben des Kunden' },
                ...(open.data?.invoices ?? []).map((invoice) => ({
                  value: invoice.documentId,
                  label: `${invoice.number ?? 'ohne Nummer'}, offen ${euros(invoice.openCents)}`,
                })),
              ]}
              onChange={(value) => {
                setDocumentId(value)
                setProblem(null)
              }}
            />
            <Field
              label="Übergeben am"
              type="date"
              required
              starred
              max={today()}
              value={on}
              onChange={(event) => {
                setOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          <p className="m-0 text-[13px] leading-normal text-ink-muted">{takeHint}</p>
          <p className="m-0 text-[13px] leading-normal text-ink-muted">
            Ohne Rechnung wird der Betrag Guthaben des Kunden, wie eine Überzahlung. Stimmt der
            Betrag nicht, entfernt der Monteur seinen Vermerk und vermerkt neu.
          </p>
          {open.data?.restricted ? (
            <p className="m-0 rounded-[4px] bg-surface-sunken px-[11px] py-[9px] text-[13px] leading-normal">
              Der Kunde ist nach einer Löschanfrage gesperrt. Das Geld kommt auf eine seiner offenen
              Rechnungen; was darüber hinausgeht oder ohne Rechnung entgegengenommen wird, ist sein
              Guthaben und wird ihm zurückgezahlt oder mit einer Forderung an ihn verrechnet.
            </p>
          ) : null}
          {/* Taken without the invoices of the customer known, the money would
              become his credit unseen. */}
          {open.isPending ? (
            <p className="m-0 text-[13px] text-ink-muted">
              Die offenen Rechnungen des Kunden werden geladen.
            </p>
          ) : null}
          <Problem>
            {problem ??
              (open.isError
                ? 'Die offenen Rechnungen des Kunden ließen sich nicht laden. Ohne sie wird nichts gebucht; bitte später noch einmal.'
                : null)}
          </Problem>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy || !open.isSuccess}>
              Entgegennehmen und buchen
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/** The board "Kassenbuch, Eintrag stornieren". */
function ReverseDialog({
  line,
  onClose,
}: {
  readonly line: CashBookLine
  readonly onClose: () => void
}) {
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)

    try {
      await reverseCashEntry(line.id)
      cashChanged(queries)
      onClose()
    } catch (error) {
      setBusy(false)
      setProblem(problemOf(error))
      cashChanged(queries)
    }
  }

  return (
    <Confirm
      open
      title="Eintrag stornieren"
      confirm="Stornieren"
      tone="danger"
      busy={busy}
      onCancel={busy ? ignore : onClose}
      onConfirm={() => void confirm()}
    >
      {problem ??
        `Eintrag Nr. ${String(line.number)} vom ${date(line.on)}, ${line.label} über ${euros(Math.abs(line.amountCents))}. ` +
          'Das Storno schreibt eine Gegenzeile mit der nächsten Nummer und dem heutigen Tag und bucht zurück. Die Zeile ' +
          'bleibt stehen. Ist aus der Zahlung einer Zeile schon Guthaben zurückgezahlt, bleibt die Rückzahlung stehen und ' +
          'wird eine Forderung an den Kunden; buchte sie mit einer Rechnungskorrektur Umsatzsteuer oder Erlös, wird nicht storniert. Deckt die Zahlung eine ' +
          'Forderung an den Kunden, ist die danach wieder offen. Würde ' +
          'der Bestand nach einer Zeile unter null fallen, wird nicht storniert. Die Rechnung eines Lieferanten ist danach ' +
          'wieder offen. Eine Rückzahlung, die schon überwiesen, aber ' +
          'noch nicht erfasst ist, zuerst erfassen.'}
    </Confirm>
  )
}
