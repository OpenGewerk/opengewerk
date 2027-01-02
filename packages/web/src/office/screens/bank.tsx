import {
  addDays,
  bankFetchAdvice,
  bankFetchBarred,
  type BankFetchNote,
  bankFetchNote,
  bankFetchSentences,
  type BankProposal,
  type BankRule,
  berlinDay,
  type IsoDate,
} from '@opengewerk/domain'
import {
  Button,
  Dialog,
  DialogActions,
  Field,
  Panel,
  SelectField,
  Status,
} from '@opengewerk/platform-web'
import { date, euros, today } from '@opengewerk/platform-web/format'
import {
  Empty,
  FromBefore,
  missing,
  NoteBox,
  PageHead,
  Screen,
} from '@opengewerk/platform-web/office'
import {
  accountTurn,
  isRefusedForGood,
  RequestRefused,
  stillTurn,
} from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  Clock,
  Info,
  Lock,
  type LucideIcon,
  Plus,
  RefreshCw,
  Smartphone,
  TriangleAlert,
} from 'lucide-react'
import { type ComponentProps, type FormEvent, useEffect, useId, useRef, useState } from 'react'

import { clockOf } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import { uncheckedFiles } from '../../app/unchecked-files.js'
import {
  bank,
  type BankFetching,
  bankKey,
  bankPageSize,
  type BankTransactionRow,
  type BankView,
  bookOnAccount,
  bookProposal,
  fetchFromBank,
  letGo,
  type MissingDays,
  missingDaysReadIn,
  readStatement,
  removeBankRule,
  renameBankAccount,
  setIgnored,
} from '../../session/bank.js'
import { incomingInvoicesKey, paymentProposal } from '../../session/incoming-invoices.js'
import { openItems } from '../../session/open-items.js'
import { SettingsLink } from '../settings-link.js'
import { incomingChanged } from './incoming-invoices.js'
import { openItemsKey, paymentsChanged } from './open-items.js'

/**
 * The bank account against the books (#333): statements read in, and each
 * transaction booked with a click on its proposal or by hand. Board "Bank" of
 * the canvas.
 */

/** A proposal in words: what it books, without why. A supplier pays as well, a credit note of theirs. */
export function proposalText(proposal: BankProposal, amountCents: number): string {
  switch (proposal.kind) {
    case 'recorded':
      return `${proposal.recorded.label}, schon gebucht`
    case 'receivables': {
      const shares = proposal.shares.map(
        (share) =>
          `${share.number} ${euros(share.amountCents)}${share.discountCents === 0 ? '' : `, Skonto ${euros(share.discountCents)}`}`,
      )

      return `Zahlung von ${proposal.customerName}: ${shares.join('; ')}${proposal.restCents === 0 ? '' : `; Guthaben ${euros(proposal.restCents)}`}`
    }
    case 'payables':
      return `${amountCents > 0 ? 'Gutschrift von' : 'Zahlung an'} ${proposal.supplierName}: ${proposal.payments
        .map(
          (payment) =>
            `${payment.number} ${euros(payment.amountCents)}${payment.discountCents === 0 ? '' : `, Skonto ${euros(payment.discountCents)}`}`,
        )
        .join('; ')}`
    case 'account':
      return `Konto ${proposal.account}, ${proposal.text}`
  }
}

const linkText = {
  payment: 'Zahlung von',
  refund: 'Rückzahlung an',
  incoming_payment: 'Eingangsrechnung',
  entry: 'Buchung',
} as const

const whatOf = (row: BankTransactionRow): string =>
  `${row.partnerName ?? 'Ohne Namen'}, ${euros(row.amountCents)} am ${date(row.bookedOn)}`

const newTransactions = (added: number): string =>
  added === 1 ? '1 neuer Umsatz' : `${String(added)} neue Umsätze`

/** "heute, 14:32 Uhr", by the clock of Germany. */
export function fetchedAt(at: string, now: IsoDate): string {
  const day = berlinDay(at)
  const named = day === now ? 'heute' : day === addDays(now, -1) ? 'gestern' : date(day)

  return `${named}, ${clockOf(at)} Uhr`
}

type NoteTone = NonNullable<ComponentProps<typeof NoteBox>['tone']>

/** How each of `bankFetchSentences` looks, as the sketches of the page draw it. */
const fetchLooks: Readonly<Record<BankFetchNote, readonly [NoteTone, LucideIcon]>> = {
  running: ['neutral', Clock],
  locked: ['conflict', Lock],
  locked_unclear: ['conflict', Lock],
  refused: ['waiting', TriangleAlert],
  approval: ['waiting', Smartphone],
  no_camt: ['waiting', Info],
  no_account: ['waiting', TriangleAlert],
  unreachable: ['waiting', TriangleAlert],
  no_answer: ['waiting', TriangleAlert],
  unreadable: ['waiting', TriangleAlert],
  failed: ['waiting', TriangleAlert],
}

/**
 * When the bank was asked last and what came of it, for everybody who reads
 * the page (#1461). What to do now is told to whoever may do it.
 */
function Fetched({
  fetching,
  note,
  noteId,
  advised,
}: {
  readonly fetching: BankFetching
  readonly note: BankFetchNote | null
  readonly noteId: string
  readonly advised: boolean
}) {
  const { last, running } = fetching
  const [tone, icon] = note === null ? [] : fetchLooks[note]
  const said = note === null ? null : bankFetchSentences[note].said

  return (
    <div aria-live="polite" className="flex flex-col gap-2.5">
      <p className="m-0 text-[14px] text-ink">
        {last === null ? (
          'Noch nie abgerufen'
        ) : (
          <>
            {`Zuletzt abgerufen: ${fetchedAt(last.at, today() as IsoDate)}, `}
            <strong className="font-semibold">{newTransactions(last.added)}</strong>
          </>
        )}
      </p>
      {note === null ? null : (
        <NoteBox tone={tone} icon={icon}>
          <span id={noteId}>
            {[said, advised ? bankFetchAdvice(note, fetching.lastTry) : null]
              .filter(Boolean)
              .join(' ')}
          </span>
        </NoteBox>
      )}
      {running || !fetching.balanceDiffers ? null : (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          Der Saldo der Bank passt nicht zu den Umsätzen. Vielleicht fehlt einer. Bitte vergleiche
          mit deinem Kontoauszug.
        </NoteBox>
      )}
      {fetching.missing === null ? null : <Missing days={fetching.missing} mayWrite={advised} />}
    </div>
  )
}

/**
 * Days the bank gives no more, which no later fetch brings (#1461). It stays
 * until somebody says that they are read in: not every statement says from
 * when to when it goes, and a day without a transaction looks like one that
 * is missing.
 */
function Missing({ days, mayWrite }: { readonly days: MissingDays; readonly mayWrite: boolean }) {
  const { problem, busy, change } = useBankChange()
  const told =
    days.from === days.until
      ? `Für den ${date(days.from)} hat die Bank keine Umsätze mehr geliefert.`
      : `Vom ${date(days.from)} bis ${date(days.until)} hat die Bank nicht für alle Tage Umsätze geliefert.`

  return (
    <>
      <NoteBox
        tone="waiting"
        icon={TriangleAlert}
        action={
          mayWrite ? (
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                void change(() => missingDaysReadIn(days))
              }}
            >
              Ist eingelesen
            </Button>
          ) : undefined
        }
      >
        {told}
        {mayWrite ? ' Bitte lies für diese Zeit einen Kontoauszug ein.' : null}
      </NoteBox>
      <Problem text={problem} />
    </>
  )
}

/**
 * Longer than any fetch may take: two and a half minutes at the bank, ten to
 * check the documents, and the last of them may begin within those and take
 * nearly five more. After that only what the server says counts.
 */
const ownFetchMs = 20 * 60_000

export function BankScreen() {
  const mayRead = useMay('journal.read')
  const mayWrite = useMay('journal.write')
  const mayPay = useMay('payment.write')
  const readsCustomers = useMay('payment.read')
  const readsSuppliers = useMay('incoming_invoice.read')
  const queries = useQueryClient()
  const chooser = useRef<HTMLInputElement>(null)
  const [show, setShow] = useState<'open' | 'all'>('open')
  const [page, setPage] = useState(0)
  const [reading, setReading] = useState(false)
  /** From the click until the server has answered it. */
  const [starting, setStarting] = useState(false)
  /**
   * The fetch this page began: for whom, and from when on the server knows of
   * it, by `performance.now()`. Whoever clicked is not told that somebody did,
   * and until the server says that it is over it runs, also where the page
   * cannot be read again.
   */
  const [own, setOwn] = useState<{
    readonly turn: ReturnType<typeof accountTurn>
    readonly since: number
  } | null>(null)
  const noteId = useId()
  const [notStarted, setNotStarted] = useState<string | null>(null)
  const [told, setTold] = useState<readonly string[]>([])
  /** What the server last refused, and at which transaction. */
  const [refused, setRefused] = useState<{ readonly id: string; readonly text: string } | null>(
    null,
  )
  const asked = useQuery({
    queryKey: [...bankKey, show, page],
    // With when it was asked: an answer may be under way for longer than a click.
    queryFn: async () => {
      const askedAt = performance.now()

      return { ...(await bank(show, page)), askedAt }
    },
    enabled: mayRead,
    // Payments, the journal and the cash book change it from many a screen: read afresh with each visit.
    staleTime: 0,
    // Not where nobody is signed in any more or the right is gone: asking again changes nothing.
    refetchInterval: (query) =>
      !isRefusedForGood(query.state.error) &&
      (own !== null || query.state.data?.fetching?.running === true)
        ? 2000
        : false,
  })
  const view = mayRead && !missing(asked) ? asked.data : undefined

  const fetching = view?.fetching
  const running = starting || own !== null || fetching?.running === true

  // Over once the server says so to a question asked after it took the click. What was known
  // before says that none runs as well, and stays where the page cannot be read again.
  if (
    own !== null &&
    (!stillTurn(own.turn) || (view?.fetching?.running === false && view.askedAt >= own.since))
  ) {
    setOwn(null)
  }

  // Lets go of it after all where the server says nothing of its end, one that stays away or a clock
  // that was set. From then on what it said last counts, and where that is a fetch under way, the
  // page goes on asking.
  useEffect(() => {
    if (own === null) {
      return
    }

    const end = setTimeout(() => {
      setOwn(null)
    }, ownFetchMs)

    return () => {
      clearTimeout(end)
    }
  }, [own])

  const note: BankFetchNote | null =
    fetching === undefined
      ? null
      : running
        ? starting || own !== null
          ? null
          : 'running'
        : bankFetchNote(fetching.locked, fetching.failure)

  async function fetchNow() {
    const turn = accountTurn()

    setStarting(true)
    setNotStarted(null)
    setTold([])

    let problem: string | null = null

    try {
      await fetchFromBank()

      // Of another tenant since, it is let go above.
      setOwn({ turn, since: performance.now() })
    } catch (error) {
      // One that runs already or a bank that said no: the page says so by itself once it is read again.
      problem = error instanceof RequestRefused && error.status === 409 ? null : sentenceOf(error)
    }

    // Before the page is read again, which may take for ever: from here on `own` says that it runs.
    setStarting(false)

    // Another tenant or another account since: the answer is about the one before.
    if (stillTurn(turn)) {
      setNotStarted(problem)
      setShow('open')
      setPage(0)
      await queries.invalidateQueries({ queryKey: bankKey })
    }
  }

  async function takeIn(files: readonly File[]) {
    setReading(true)
    setTold([])

    const said: string[] = []
    const turn = accountTurn()

    for (const file of files) {
      try {
        const { added, known } = await readStatement(file)

        said.push(
          `„${file.name}“: ${newTransactions(added)}${known === 0 ? '' : `, ${String(known)} waren schon da`}.`,
        )
      } catch (error) {
        said.push(`„${file.name}“: ${sentenceOf(error)}`)
      }

      // Another tenant or another account since: the files after it belong to the one before.
      if (!stillTurn(turn)) {
        setReading(false)

        return
      }
    }

    setTold(said)
    setReading(false)
    setShow('open')
    setPage(0)
    await queries.invalidateQueries({ queryKey: bankKey })
  }

  const pages = Math.ceil(
    (view === undefined ? 0 : show === 'open' ? view.openTotal : view.total) / bankPageSize,
  )

  // The last one of the last page is booked: what is left is on the page before. Not
  // while it is read: what was kept of an empty page knows nothing of what came since.
  if (view !== undefined && !asked.isFetching && page > 0 && page >= pages) {
    setPage(Math.max(0, pages - 1))
  }

  return (
    <Screen>
      <PageHead
        title="Bank"
        sub={
          fetching === undefined
            ? 'Umsätze aus dem Kontoauszug, jeder mit einem Vorschlag zum Buchen'
            : 'Umsätze vom Konto, jeder mit einem Vorschlag zum Buchen'
        }
        actions={
          mayWrite ? (
            <>
              <input
                ref={chooser}
                type="file"
                multiple
                accept=".xml,.zip,application/xml,text/xml,application/zip"
                aria-label="Kontoauszüge auswählen"
                className="sr-only"
                tabIndex={-1}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]

                  event.target.value = ''

                  if (files.length > 0) {
                    void takeIn(files)
                  }
                }}
              />
              {fetching === undefined ? null : (
                <Button
                  tone="primary"
                  icon={RefreshCw}
                  disabled={running || bankFetchBarred(note)}
                  aria-describedby={bankFetchBarred(note) ? noteId : undefined}
                  onClick={() => {
                    void fetchNow()
                  }}
                >
                  {running ? 'Wird abgerufen …' : 'Jetzt abrufen'}
                </Button>
              )}
              <Button
                tone={fetching === undefined ? 'primary' : 'secondary'}
                icon={Plus}
                disabled={reading}
                onClick={() => {
                  chooser.current?.click()
                }}
              >
                {reading ? 'Wird gelesen' : 'Kontoauszug einlesen'}
              </Button>
            </>
          ) : null
        }
      />
      {fetching === undefined ? null : (
        <Fetched
          fetching={{ ...fetching, running }}
          note={note}
          noteId={noteId}
          advised={mayWrite}
        />
      )}
      <Problem text={notStarted} />
      {mayWrite && view?.scanned === false ? (
        <p className="m-0 text-[13px] leading-[1.4] text-ink-muted">{uncheckedFiles}</p>
      ) : null}
      {told.length === 0 ? null : (
        <NoteBox tone="neutral">
          <span role="status">{told.join(' ')}</span>
        </NoteBox>
      )}
      {!mayRead ? (
        <Empty>Die Bank sieht, wer das Journal ansehen darf.</Empty>
      ) : asked.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : view === undefined ? (
        <Empty>{sentenceOf(asked.error)}</Empty>
      ) : view.total === 0 ? (
        <>
          <FromBefore asked={asked} />
          <Empty>
            Noch kein Umsatz. Die Bank bietet den Kontoauszug im Format CAMT zum Herunterladen an,
            als XML oder als ZIP.
          </Empty>
        </>
      ) : (
        <>
          <FromBefore asked={asked} />
          {view.chart !== null ? null : (
            <NoteBox tone="waiting">
              Gebucht wird erst, wenn der Betrieb seinen Kontenrahmen gewählt hat. Das geht unter{' '}
              <SettingsLink to="/einstellungen/kontenrahmen">
                Einstellungen, Kontenrahmen
              </SettingsLink>
              .
            </NoteBox>
          )}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Anzeigen">
            {(
              [
                ['open', `Offen (${String(view.openTotal)})`],
                ['all', `Alle (${String(view.total)})`],
              ] as const
            ).map(([which, label]) => (
              <Button
                key={which}
                size="small"
                tone={show === which ? 'dark' : 'secondary'}
                aria-pressed={show === which}
                onClick={() => {
                  setShow(which)
                  setPage(0)
                  setRefused(null)
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          {/* Booked by somebody else meanwhile, it is gone from the list and cannot say so itself. */}
          {refused === null || view.transactions.some((each) => each.id === refused.id) ? null : (
            <Problem text={refused.text} />
          )}
          {view.transactions.length === 0 ? (
            // Empty behind the first page is only what was kept of it, until it is read.
            <Empty>
              {page > 0 ? 'Wird geladen.' : 'Alles gebucht. Offen ist kein Umsatz mehr.'}
            </Empty>
          ) : (
            <Panel title="Umsätze">
              <ul className="m-0 flex list-none flex-col p-0">
                {view.transactions.map((row) => (
                  <Transaction
                    key={row.id}
                    row={row}
                    account={
                      view.accounts.length > 1
                        ? (view.accounts.find((each) => each.id === row.accountId)?.name ?? null)
                        : null
                    }
                    mayBook={mayWrite && view.chart !== null}
                    mayPay={{
                      customers: mayPay && readsCustomers,
                      suppliers: mayPay && readsSuppliers,
                    }}
                    chargesAccount={view.chargesAccount}
                    transitAccount={view.transitAccount}
                    onRefused={(refusal) => {
                      setRefused(
                        refusal === null
                          ? null
                          : { id: row.id, text: `${whatOf(row)}: ${refusal}` },
                      )
                    }}
                  />
                ))}
              </ul>
            </Panel>
          )}
          {pages <= 1 ? null : (
            <div className="flex items-center gap-2.5">
              <Button
                size="small"
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1)
                  setRefused(null)
                }}
              >
                Neuere
              </Button>
              <span className="text-[13px] text-ink-muted">{`Seite ${String(page + 1)} von ${String(pages)}`}</span>
              <Button
                size="small"
                disabled={page + 1 >= pages}
                onClick={() => {
                  setPage(page + 1)
                  setRefused(null)
                }}
              >
                Ältere
              </Button>
            </div>
          )}
          {mayWrite ? <Setup view={view} /> : null}
        </>
      )}
    </Screen>
  )
}

/** Sends a change of the bank and loads again what it touches. */
function useBankChange(onRefused?: (refusal: string | null) => void) {
  const queries = useQueryClient()
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function change(work: () => Promise<unknown>): Promise<boolean> {
    const say = (refusal: string | null) => {
      setProblem(refusal)
      onRefused?.(refusal)
    }

    setBusy(true)
    say(null)

    try {
      await work()

      return true
    } catch (error) {
      say(sentenceOf(error))

      return false
    } finally {
      setBusy(false)

      // Booked or let go of, and refused as well: what is open may be something else by now.
      void queries.invalidateQueries({ queryKey: bankKey }).catch(() => undefined)
      paymentsChanged(queries)
      incomingChanged(queries)
    }
  }

  return { problem, setProblem, busy, change }
}

function Problem({ text }: { readonly text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="m-0 text-[13px] font-semibold text-conflict">
      {text}
    </p>
  )
}

/** Whose invoices somebody may pay here, which takes to read them. */
interface MayPay {
  readonly customers: boolean
  readonly suppliers: boolean
}

function Transaction({
  row,
  account,
  mayBook,
  mayPay,
  chargesAccount,
  transitAccount,
  onRefused,
}: {
  readonly row: BankTransactionRow
  readonly account: string | null
  readonly mayBook: boolean
  readonly mayPay: MayPay
  readonly chargesAccount: string | null
  readonly transitAccount: string | null
  readonly onRefused: (refusal: string | null) => void
}) {
  const { problem, setProblem, busy, change } = useBankChange(onRefused)
  const [byHand, setByHand] = useState(false)
  const name = row.partnerName ?? 'Ohne Namen'
  const what = whatOf(row)
  // The form says it itself while it is open, and leaves it here where it closes on it.
  const say = (refusal: string | null) => {
    setProblem(refusal)
    onRefused(refusal)
  }

  // Somebody else booked it, or this one may not any more: the form for it is gone for good.
  if (byHand && (!mayBook || row.openCents === 0)) {
    setByHand(false)
  }

  return (
    <li
      aria-label={what}
      className="flex flex-col gap-2 border-t border-row py-3 first:border-t-0 first:pt-0 last:pb-0"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="m-0 min-w-0 text-[14px]">
          <strong className="font-semibold">{name}</strong>
          <span className="ml-2 text-ink-muted">
            {date(row.bookedOn)}
            {account === null ? '' : `, ${account}`}
          </span>
        </p>
        <span
          className={`numeric text-[15px] font-semibold ${row.amountCents > 0 ? 'text-done' : ''}`}
        >
          {euros(row.amountCents)}
        </span>
      </div>
      {row.purpose === '' ? null : (
        <p className="m-0 text-[13px] wrap-anywhere text-ink-muted">{row.purpose}</p>
      )}
      {row.ignored ? (
        <div className="flex flex-wrap items-center gap-3">
          <Status tone="neutral">Ohne Buchung</Status>
          {mayBook ? (
            <Button
              size="small"
              disabled={busy}
              onClick={() => void change(() => setIgnored(row.id, false))}
            >
              Wieder öffnen
            </Button>
          ) : null}
        </div>
      ) : null}
      {row.links.map((link) => (
        <div key={link.id} className="flex flex-wrap items-center gap-3 text-[13px]">
          <Status tone="done">{link.made ? 'Gebucht' : 'Zugeordnet'}</Status>
          <span>{`${linkText[link.kind]} ${link.label}, ${euros(link.amountCents)}`}</span>
          {mayBook && !link.made && !link.hidden ? (
            <Button
              size="small"
              disabled={busy}
              aria-label={`Zuordnung zu ${link.label} lösen`}
              onClick={() => void change(() => letGo(row.id, link.id))}
            >
              Lösen
            </Button>
          ) : null}
        </div>
      ))}
      {row.links.length > 0 && row.openCents !== 0 ? (
        <p className="m-0 text-[13px] text-waiting">{`Noch offen ${euros(row.openCents)}`}</p>
      ) : null}
      {row.openCents === 0 || !mayBook ? null : (
        <>
          {row.proposals.map((proposal, index) => (
            <div
              key={`${proposal.kind} ${String(index)}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-control border border-line bg-surface-sunken px-3 py-2"
            >
              <p className="m-0 min-w-0 text-[13px]">
                {proposalText(proposal, row.amountCents)}
                <span
                  className={`block text-[12px] ${proposal.exact ? 'text-ink-muted' : 'text-waiting'}`}
                >
                  {proposal.reason}
                </span>
              </p>
              <Button
                size="small"
                tone={index === 0 && proposal.exact ? 'primary' : 'secondary'}
                icon={Check}
                disabled={busy}
                onClick={() => void change(() => bookProposal(row, proposal))}
              >
                {proposal.kind === 'recorded' ? 'Zuordnen' : 'Buchen'}
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                setByHand(true)
              }}
            >
              Von Hand buchen
            </Button>
            {row.links.length === 0 ? (
              <Button
                size="small"
                disabled={busy}
                onClick={() => void change(() => setIgnored(row.id, true))}
              >
                Ohne Buchung
              </Button>
            ) : null}
          </div>
        </>
      )}
      <Problem text={byHand ? null : problem} />
      {byHand ? (
        <ByHand
          row={row}
          what={what}
          mayPay={mayPay}
          chargesAccount={chargesAccount}
          transitAccount={transitAccount}
          onRefused={say}
          onClose={() => {
            setByHand(false)
            say(null)
          }}
        />
      ) : null}
    </li>
  )
}

/** Books a transaction on an invoice somebody picks, or on an account. */
function ByHand({
  row,
  what,
  mayPay,
  chargesAccount,
  transitAccount,
  onRefused,
  onClose,
}: {
  readonly row: BankTransactionRow
  readonly what: string
  readonly mayPay: MayPay
  readonly chargesAccount: string | null
  readonly transitAccount: string | null
  readonly onRefused: (refusal: string | null) => void
  readonly onClose: () => void
}) {
  const incoming = row.openCents > 0
  const amount = Math.abs(row.openCents)
  const { problem, setProblem, busy, change } = useBankChange(onRefused)
  const [on, setOn] = useState<'invoice' | 'account'>('account')
  const [invoice, setInvoice] = useState('')
  const [account, setAccount] = useState('')
  const [text, setText] = useState('')
  const [remember, setRemember] = useState(false)
  const [contains, setContains] = useState(row.partnerName ?? '')
  // '' for none of them, and null as long as the account takes none.
  const [cashLine, setCashLine] = useState<string | null>(null)
  const inTransit = account.trim() === transitAccount
  const openLines = inTransit
    ? row.cashLines.map(({ id, number, on }) => ({
        value: id,
        label: `Nr. ${String(number)} vom ${date(on)}`,
      }))
    : []
  // It stood there, and is settled elsewhere since: no other takes its place unasked.
  const lineIsGone = inTransit && !!cashLine && !openLines.some(({ value }) => value === cashLine)
  const cashLines = lineIsGone
    ? [{ value: cashLine, label: 'Nicht mehr offen' }, ...openLines]
    : openLines
  const settled = cashLines.length === 0 ? '' : (cashLine ?? '')

  // The first that fits stands there from now on, as if somebody had chosen it,
  // also where the list brings it only later.
  if (cashLine === null && openLines[0] !== undefined) {
    setCashLine(openLines[0].value)
  }

  const ofCustomers = incoming && mayPay.customers
  const customers = useQuery({
    queryKey: [...openItemsKey, 'bank'],
    queryFn: () => openItems(),
    enabled: on === 'invoice' && ofCustomers,
  })
  const suppliers = useQuery({
    queryKey: [...incomingInvoicesKey, 'bank'],
    queryFn: paymentProposal,
    enabled: on === 'invoice' && mayPay.suppliers,
  })
  // A question for customers that failed before is still known to have failed,
  // and is none for money that went out.
  const asked = [...(ofCustomers ? [customers] : []), ...(mayPay.suppliers ? [suppliers] : [])]
  // Without a connection the question waits, and nothing is known all the same.
  const loading = asked.some((each) => each.isPending)
  const unread = asked.some((each) => each.isError)
  const choices: readonly (readonly [string, string, BankProposal])[] = [
    ...(ofCustomers ? (customers.data?.invoices ?? []) : []).map((each) => {
      const paid = Math.min(each.openCents, amount)

      return [
        `c ${each.documentId}`,
        `${each.number ?? ''}, ${each.customerName}, offen ${euros(each.openCents)}`,
        {
          kind: 'receivables',
          customerId: each.customerId,
          customerName: each.customerName,
          shares: [
            {
              documentId: each.documentId,
              number: each.number ?? '',
              openCents: each.openCents,
              amountCents: paid,
              discountCents: 0,
            },
          ],
          restCents: amount - paid,
          reason: '',
          exact: false,
        },
      ] as const
    }),
    ...(mayPay.suppliers ? (suppliers.data ?? []) : [])
      .filter((each) => each.creditNote === incoming)
      .map(
        (each) =>
          [
            `s ${each.id}`,
            `${each.number}, ${each.supplierName}, offen ${euros(each.openCents)}`,
            {
              kind: 'payables',
              supplierName: each.supplierName,
              payments: [
                {
                  invoiceId: each.id,
                  number: each.number,
                  openCents: each.openCents,
                  amountCents: Math.min(each.openCents, amount),
                  discountCents: 0,
                },
              ],
              reason: '',
              exact: false,
            },
          ] as const,
      ),
  ]

  const chosen = choices.find(([key]) => key === invoice)?.[2]

  // The right to it went while the form is open.
  if (on === 'invoice' && asked.length === 0) {
    setOn('account')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    if (on === 'invoice' && chosen === undefined) {
      setProblem('Bitte eine Rechnung wählen.')

      return
    }

    if (on === 'account' && (account.trim() === '' || text.trim() === '')) {
      setProblem('Bitte Konto und Text eintragen.')

      return
    }

    if (on === 'account' && lineIsGone) {
      setProblem('Die gewählte Zeile im Kassenbuch ist nicht mehr offen. Bitte neu wählen.')

      return
    }

    const done = await change(() =>
      on === 'invoice' && chosen !== undefined
        ? bookProposal(row, chosen)
        : bookOnAccount(row, {
            account: account.trim(),
            text: text.trim(),
            remember: remember ? contains.trim() : null,
            cashEntryId: settled === '' ? null : settled,
          }),
    )

    if (done) {
      onClose()
    }
  }

  return (
    <Dialog title="Umsatz buchen" width={520} onClose={busy ? () => undefined : onClose}>
      <form noValidate className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
        <p className="m-0 text-[14px] leading-normal">{what}</p>
        {row.openCents === row.amountCents ? null : (
          <p role="status" className="m-0 text-[13px] leading-normal text-waiting">
            {`Ein Teil ist schon gebucht. Offen sind noch ${euros(row.openCents)}.`}
          </p>
        )}
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          {asked.length === 0 ? null : (
            <SelectField
              label="Buchen auf"
              value={on}
              options={[
                { value: 'account', label: 'ein Konto' },
                {
                  value: 'invoice',
                  label: incoming ? 'eine offene Rechnung' : 'eine Eingangsrechnung',
                },
              ]}
              onChange={(value) => {
                setOn(value === 'invoice' ? 'invoice' : 'account')
                setProblem(null)
              }}
            />
          )}
          {on === 'invoice' ? (
            <>
              <SelectField
                label="Rechnung"
                value={invoice}
                options={[
                  {
                    value: '',
                    label:
                      choices.length > 0
                        ? 'Bitte wählen'
                        : loading
                          ? 'Wird geladen'
                          : unread
                            ? 'Nicht geladen'
                            : 'Keine offen',
                  },
                  ...choices.map(([value, label]) => ({ value, label })),
                ]}
                hint={
                  chosen === undefined
                    ? undefined
                    : chosen.kind === 'receivables'
                      ? 'Was mehr eingegangen ist als offen, wird Guthaben des Kunden.'
                      : 'Bezahlt wird höchstens, was offen ist. Der Rest des Umsatzes bleibt offen.'
                }
                onChange={(value) => {
                  setInvoice(value)
                  setProblem(null)
                }}
              />
              {unread ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="status" className="m-0 text-[13px] leading-normal text-ink-muted">
                    Nicht alle offenen Rechnungen ließen sich laden.
                  </p>
                  <Button
                    size="small"
                    onClick={() => {
                      for (const each of asked) {
                        if (each.isError) {
                          void each.refetch()
                        }
                      }
                    }}
                  >
                    Noch einmal laden
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <Field
                label="Konto"
                numeric
                starred
                value={account}
                hint={`${
                  chargesAccount === null ? '' : `Etwa ${chargesAccount} für Bankgebühren. `
                }Was Umsatzsteuer enthält, gehört zu einer Eingangsrechnung.`}
                onChange={(event) => {
                  setAccount(event.target.value)
                  setProblem(null)
                }}
              />
              {cashLines.length === 0 ? null : (
                <SelectField
                  label="Zeile im Kassenbuch"
                  value={settled}
                  options={[...cashLines, { value: '', label: 'Keine davon' }]}
                  hint={
                    settled !== '' && !lineIsGone
                      ? 'Sie ist damit erledigt und wird keinem anderen Umsatz mehr vorgeschlagen.'
                      : undefined
                  }
                  onChange={(value) => {
                    setCashLine(value)
                    setProblem(null)
                  }}
                />
              )}
              <Field
                label="Text"
                starred
                value={text}
                onChange={(event) => {
                  setText(event.target.value)
                  setProblem(null)
                }}
              />
              <label className="flex items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  className="size-4 accent-copper-solid"
                  checked={remember}
                  onChange={(event) => {
                    setRemember(event.target.checked)
                  }}
                />
                Beim nächsten Mal genauso vorschlagen
              </label>
              {remember ? (
                <Field
                  label="Wenn Name oder Verwendungszweck enthält"
                  value={contains}
                  onChange={(event) => {
                    setContains(event.target.value)
                    setProblem(null)
                  }}
                />
              ) : null}
            </>
          )}
        </fieldset>
        <Problem text={problem} />
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button type="submit" tone="primary" icon={Check} disabled={busy}>
            Buchen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** The accounts by their names, and the rules of the business. */
function Setup({ view }: { readonly view: BankView }) {
  return (
    <>
      <Panel title="Konten">
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {view.accounts.map((account) => (
            <AccountName key={account.id} account={account} />
          ))}
        </ul>
      </Panel>
      {view.rules.length === 0 ? null : (
        <Panel title="Regeln">
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {view.rules.map((rule) => (
              <Rule key={rule.id} rule={rule} />
            ))}
          </ul>
        </Panel>
      )}
    </>
  )
}

function AccountName({ account }: { readonly account: BankView['accounts'][number] }) {
  const { problem, setProblem, busy, change } = useBankChange()
  // Only what is typed here: a name somebody else gave the account comes in by itself.
  const [typed, setTyped] = useState<string | null>(null)
  /** The name one on its way to the server takes the place of, until it has. */
  const [before, setBefore] = useState<string | null>(null)
  const name = typed ?? account.name

  if (before !== null && before !== account.name) {
    setBefore(null)
  }

  // Typed anew while another one is saved, the name from before is a draft like any other.
  if (typed === account.name && typed !== before) {
    setTyped(null)
  }

  return (
    <li>
      <form
        noValidate
        aria-label={account.name}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault()

          // As the server keeps it, or the draft would never be the name of the account.
          const wanted = name.trim()

          setTyped(wanted)
          setBefore(wanted === account.name ? null : account.name)
          void change(() => renameBankAccount(account.id, wanted)).then((done) => {
            if (!done) {
              setBefore(null)
            }
          })
        }}
      >
        <div className="w-full max-w-[280px]">
          <Field
            label="Name"
            value={name}
            onChange={(event) => {
              setTyped(event.target.value)
              setProblem(null)
            }}
          />
        </div>
        <Button type="submit" size="small" disabled={busy || name === account.name}>
          Umbenennen
        </Button>
        <span className="text-[13px] text-ink-muted">
          {account.iban.replaceAll(/(.{4})(?=.)/g, '$1 ')}
        </span>
        <Problem text={problem} />
      </form>
    </li>
  )
}

function Rule({ rule }: { readonly rule: BankRule }) {
  const { problem, busy, change } = useBankChange()

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
      <span>
        {`Enthält „${rule.contains}“, ${rule.direction === 'in' ? 'Geld kommt herein' : 'Geld geht hinaus'}: Konto ${rule.account}, ${rule.text}`}
      </span>
      <Button
        size="small"
        disabled={busy}
        aria-label={`Regel „${rule.contains}“ entfernen`}
        onClick={() => void change(() => removeBankRule(rule.id))}
      >
        Entfernen
      </Button>
      <Problem text={problem} />
    </li>
  )
}
