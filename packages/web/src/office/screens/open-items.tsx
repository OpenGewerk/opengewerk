import {
  creditDayProblem,
  documentKindLabel,
  type IsoDate,
  paymentProblem,
  type Share,
  sharesProblem,
  suggestedShares,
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
import { centsAsInput, date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { Chip, Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useRecords } from '@opengewerk/platform-web/sync'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, Lock, Plus } from 'lucide-react'
import { type FormEvent, useMemo, useState } from 'react'

import { CustomerLink } from '../customer-link.js'
import { useMay } from '../../app/queries.js'
import { answeredNo, problemOf, sentenceFor, useMoneyRequest } from '../../app/money-request.js'
import {
  type Claim,
  type Credit,
  openItems,
  type OpenItems,
  type OpenInvoice,
  recordPayment,
  refundCredit,
  repayClaim,
  reversePayment,
  setOffClaim,
  setOffCredit,
} from '../../session/open-items.js'
import type { Spread } from '../../session/documents.js'
import { privacyKey } from '../../session/privacy.js'
import { EarlierRequest } from '../earlier-request.js'
import { Fact, Facts } from '../layout.js'
import { UnansweredBookings } from '../unanswered-bookings.js'

export const openItemsKey = ['open-items'] as const

function Problem({ children }: { readonly children: string | null }) {
  return children ? (
    <p role="alert" className="m-0 text-body font-semibold text-conflict">
      {children}
    </p>
  ) : null
}

/** What a dialog does with a request to close while it sends: nothing. */
function ignore(): void {
  // Nothing: the dialog closes once its answer is there.
}

const creditsUnread =
  'Die Guthaben dieses Kunden ließen sich nicht laden. Bitte „Noch einmal laden“.'

/**
 * Everything that reads payments, read afresh after one changed: the open
 * items, the card at an invoice, the chip "Offen" of the list of documents,
 * what a final invoice in draft would take off, and whether a credit or a
 * claim still holds a customer against his deletion (#1318).
 */
export function paymentsChanged(queries: QueryClient): void {
  for (const queryKey of [openItemsKey, ['payments'], ['deductions'], privacyKey]) {
    void queries.invalidateQueries({ queryKey }).catch(() => undefined)
  }
}

/** The account a payment books on, with its number once the business keeps a journal. */
function bankOf(items: OpenItems | undefined): string {
  return items?.bankAccount ? `${items.bankAccount} Bank` : 'Bank'
}

function days(count: number): string {
  return count === 1 ? '1 Tag' : `${String(count)} Tagen`
}

/** The state of an open invoice in the words and the colour of the boards. */
function StateOf({ invoice }: { readonly invoice: OpenInvoice }) {
  if (invoice.overdueDays !== null) {
    const since = `überfällig seit ${days(invoice.overdueDays)}`

    return (
      <Status tone="conflict">
        {invoice.state === 'partly_paid'
          ? `Teilweise, ${since}`
          : `Überfällig seit ${days(invoice.overdueDays)}`}
      </Status>
    )
  }

  return (
    <Status tone="waiting">
      {invoice.state === 'partly_paid' ? 'Teilweise bezahlt' : 'Offen'}
    </Status>
  )
}

type Filter = 'open' | 'overdue' | 'credits'

type Asking =
  | { readonly kind: 'payment'; readonly customerId: string | null }
  | { readonly kind: 'set-off'; readonly credit: Credit }
  | { readonly kind: 'refund'; readonly credit: Credit }
  | { readonly kind: 'reverse'; readonly credit: Credit }
  | { readonly kind: 'claim'; readonly claim: Claim }
  | { readonly kind: 'repay'; readonly claim: Claim }

/**
 * The open items of the business (#327): every issued invoice until it is
 * paid or cancelled, with its due day, and the credits of customers, as the
 * boards "Offene Posten" draw them. Recording a payment, setting a credit off
 * and paying one back start here.
 */
export function OpenItemsScreen() {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  // Reached by its address without the right, it asks the server nothing.
  const items = useQuery({ queryKey: openItemsKey, queryFn: () => openItems(), enabled: mayRead })
  const [filter, setFilter] = useState<Filter>('open')
  const [search, setSearch] = useState('')
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = () => {
    setAsking(null)
  }

  // What the cache still holds from before the right went shows no more.
  const data = mayRead ? items.data : undefined
  const needle = search.trim().toLowerCase()
  const matches = (number: string | null, customerName: string) =>
    needle === '' ||
    (number ?? '').toLowerCase().includes(needle) ||
    customerName.toLowerCase().includes(needle)
  const invoices = (data?.invoices ?? []).filter(
    (invoice) =>
      filter !== 'credits' &&
      (filter !== 'overdue' || invoice.overdueDays !== null) &&
      matches(invoice.number, invoice.customerName),
  )
  const credits = (data?.credits ?? []).filter(
    (credit) => filter !== 'overdue' && matches(null, credit.customerName),
  )
  // Owed to the business like an invoice, and never overdue (#1318).
  const claims = (data?.claims ?? []).filter(
    (claim) => filter === 'open' && matches(null, claim.customerName),
  )
  const openCents = (data?.invoices ?? []).reduce((sum, invoice) => sum + invoice.openCents, 0)
  const overdue = (data?.invoices ?? []).filter((invoice) => invoice.overdueDays !== null)
  const creditCents = (data?.credits ?? []).reduce((sum, credit) => sum + credit.creditCents, 0)
  const claimedCents = (data?.claims ?? []).reduce((sum, claim) => sum + claim.openCents, 0)
  const creditCustomers = new Set((data?.credits ?? []).map((credit) => credit.customerId)).size

  return (
    <Screen>
      <PageHead
        title="Offene Posten"
        count={
          data
            ? `${String(data.invoices.length)} ${data.invoices.length === 1 ? 'Rechnung' : 'Rechnungen'}, ` +
              `${String(data.credits.length)} Guthaben` +
              ((data.claims?.length ?? 0) === 0
                ? ''
                : `, ${String(data.claims?.length ?? 0)} ${(data.claims?.length ?? 0) === 1 ? 'Forderung' : 'Forderungen'}`)
            : undefined
        }
        actions={
          mayWrite ? (
            <Button
              tone="primary"
              icon={Plus}
              onClick={() => {
                setAsking({ kind: 'payment', customerId: null })
              }}
            >
              Zahlung erfassen
            </Button>
          ) : null
        }
      />
      {!mayRead ? <Empty>Die offenen Posten sieht, wer Zahlungen sehen darf.</Empty> : null}
      {mayWrite ? <UnansweredBookings /> : null}
      {mayRead && items.isPending ? (
        <p className="text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && items.isError ? (
        <Empty>
          Die offenen Posten stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
        </Empty>
      ) : null}
      {data ? (
        <>
          {/* On a phone the three figures are a short list, as the board draws them. */}
          <div className="sm:hidden">
            <Facts>
              <Fact label="Offen">{euros(openCents)}</Fact>
              <Fact label="Überfällig">
                <span className={overdue.length > 0 ? 'font-bold text-conflict' : ''}>
                  {euros(overdue.reduce((sum, invoice) => sum + invoice.openCents, 0))}
                </span>
              </Fact>
              <Fact label="Guthaben">{euros(creditCents)}</Fact>
              {claimedCents > 0 ? <Fact label="Forderungen">{euros(claimedCents)}</Fact> : null}
            </Facts>
          </div>
          <div className="grid gap-3 max-sm:hidden sm:grid-cols-3">
            <Figure
              title="Offen"
              value={euros(openCents)}
              sub={
                rechnungen(data.invoices.length) +
                // Owed as well, but for no invoice (#1318): named beside the sum.
                (claimedCents > 0 ? `, dazu ${euros(claimedCents)} an Forderungen` : '')
              }
            />
            <Figure
              title="Davon überfällig"
              value={euros(overdue.reduce((sum, invoice) => sum + invoice.openCents, 0))}
              sub={rechnungen(overdue.length)}
              alarm={overdue.length > 0}
            />
            <Figure
              title="Guthaben von Kunden"
              value={euros(creditCents)}
              sub={creditCustomers === 1 ? '1 Kunde' : `${String(creditCustomers)} Kunden`}
            />
          </div>
          <div className="flex flex-wrap items-center gap-[9px]">
            <label htmlFor="offene-posten-suche" className="sr-only">
              Offene Posten durchsuchen
            </label>
            {/* The phone board has no search: the list there is short enough to scroll. A search typed on a wider screen stays, so that it can be emptied. */}
            <input
              id="offene-posten-suche"
              type="search"
              placeholder="Nummer oder Kunde …"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
              }}
              className={`h-8 w-[300px] max-w-full rounded-control border border-control bg-surface px-2.5 text-[14px] text-ink max-lg:h-10 ${needle === '' ? 'max-sm:hidden' : ''}`}
            />
            <Chip
              pressed={filter === 'open'}
              onPress={() => {
                setFilter('open')
              }}
            >
              Alle offenen
            </Chip>
            <Chip
              pressed={filter === 'overdue'}
              onPress={() => {
                setFilter('overdue')
              }}
            >
              Überfällig
            </Chip>
            <Chip
              pressed={filter === 'credits'}
              onPress={() => {
                setFilter('credits')
              }}
            >
              Guthaben
            </Chip>
            <span className="grow" />
            <span className="text-[13px] text-ink-faint max-sm:hidden">
              Sortiert nach Fälligkeit
            </span>
          </div>
          {invoices.length === 0 && credits.length === 0 && claims.length === 0 ? (
            <Empty>
              {needle !== ''
                ? `Keine Treffer für „${search.trim()}“.`
                : filter === 'overdue'
                  ? 'Keine Rechnung ist überfällig.'
                  : filter === 'credits'
                    ? 'Kein Kunde hat ein Guthaben.'
                    : 'Nichts ist offen: jede festgeschriebene Rechnung ist bezahlt oder storniert.'}
            </Empty>
          ) : (
            <ItemsTable
              invoices={invoices}
              credits={credits}
              claims={claims}
              mayWrite={mayWrite}
              onCover={(claim) => {
                setAsking({ kind: 'claim', claim })
              }}
              onRepay={(claim) => {
                setAsking({ kind: 'repay', claim })
              }}
              onSetOff={(credit) => {
                setAsking({ kind: 'set-off', credit })
              }}
              onRefund={(credit) => {
                setAsking({ kind: 'refund', credit })
              }}
              onReverse={(credit) => {
                setAsking({ kind: 'reverse', credit })
              }}
            />
          )}
        </>
      ) : null}
      {asking?.kind === 'payment' ? (
        <PaymentDialog customerId={asking.customerId} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'set-off' ? (
        <SetOffDialog credit={asking.credit} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'refund' ? (
        <RefundDialog credit={asking.credit} onClose={close} onDone={close} />
      ) : null}
      {/* They name the customer and what he owes: gone with the right to read it. */}
      {mayRead && asking?.kind === 'claim' ? (
        <ClaimSetOffDialog claim={asking.claim} onClose={close} onDone={close} />
      ) : null}
      {mayRead && asking?.kind === 'repay' ? (
        <ClaimRepaymentDialog claim={asking.claim} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'reverse' ? (
        <ReversePaymentDialog
          payment={{
            id: asking.credit.paymentId,
            receivedOn: asking.credit.receivedOn,
            paymentCents: asking.credit.paymentCents,
            spread: asking.credit.spread,
            onHiddenInvoices: asking.credit.restricted && asking.credit.onInvoice,
          }}
          onClose={close}
          onDone={close}
        />
      ) : null}
    </Screen>
  )
}

function rechnungen(count: number): string {
  return count === 1 ? '1 Rechnung' : `${String(count)} Rechnungen`
}

function Figure({
  title,
  value,
  sub,
  alarm = false,
}: {
  readonly title: string
  readonly value: string
  readonly sub: string
  readonly alarm?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px] rounded-card border border-line bg-surface px-3.5 py-2.5">
      <span className="text-[13px] text-ink-muted">{title}</span>
      <span className={`numeric text-[20px] font-semibold ${alarm ? 'text-conflict' : 'text-ink'}`}>
        {value}
      </span>
      <span className="text-[12px] text-ink-faint">{sub}</span>
    </div>
  )
}

const note =
  'Eine Rechnung ist offen, bis sie bezahlt oder storniert ist. Eine Abschlagsrechnung, die eine festgeschriebene ' +
  'Schlussrechnung abzieht, fordert ihren Rest über die Schlussrechnung. Zahlt ein Kunde mehr, als offen ist, wird der ' +
  'Rest sein Guthaben: es wird mit einer späteren Rechnung verrechnet oder zurückgezahlt.'

/** What a card is about, without a name where the server gives none: of a restricted customer (#326). */
function titled(kind: string, row: { readonly customerName: string }): string {
  return row.customerName === '' ? kind : `${kind}, ${row.customerName}`
}

/** The mark of a credit whose customer is restricted on a request for deletion (#1169). */
function RestrictedMark() {
  return (
    <span className="mt-1 block">
      <Status tone="neutral" icon={Lock}>
        Kunde gesperrt
      </Status>
    </span>
  )
}

function CreditActions({
  credit,
  onSetOff,
  onRefund,
  onReverse,
}: {
  readonly credit: Credit
  readonly onSetOff: (credit: Credit) => void
  readonly onRefund: (credit: Credit) => void
  /** Reversing the payment the credit is left of, where the screen offers it. */
  readonly onReverse?: (credit: Credit) => void
}) {
  return (
    <span className="inline-flex flex-wrap justify-end gap-1.5">
      {/* Restricted on a request for deletion: owed to him, and only paid back (#1169). */}
      {credit.restricted ? null : (
        <Button
          size="small"
          aria-label={`Guthaben von ${credit.customerName} verrechnen`}
          onClick={() => {
            onSetOff(credit)
          }}
        >
          Verrechnen
        </Button>
      )}
      <Button
        size="small"
        aria-label={`Guthaben von ${credit.customerName} zurückzahlen`}
        onClick={() => {
          onRefund(credit)
        }}
      >
        Zurückzahlen
      </Button>
      {/* Of a restricted customer too: an entry made wrong is corrected (#1169). One a final
          invoice keeps is not offered for him: his invoices, which the question would name, are
          in no list. */}
      {/* Cash is reversed in the cash book, with its line (#336). */}
      {onReverse &&
      (credit.account ?? 'bank') === 'bank' &&
      !(credit.restricted && credit.keptByFinal) ? (
        <Button
          size="small"
          aria-label={`Zahlung vom ${date(credit.receivedOn)} über ${euros(credit.paymentCents)} stornieren`}
          onClick={() => {
            onReverse(credit)
          }}
        >
          Stornieren
        </Button>
      ) : null}
    </span>
  )
}

/** What a claim is, under its name (#1318). */
function claimNote(claim: Claim): string {
  return `Rückzahlung, Zahlung vom ${date(claim.receivedOn)} storniert`
}

function ItemsTable({
  invoices,
  credits,
  claims,
  mayWrite,
  onCover,
  onRepay,
  onSetOff,
  onRefund,
  onReverse,
}: {
  readonly invoices: readonly OpenInvoice[]
  readonly credits: readonly Credit[]
  readonly claims: readonly Claim[]
  readonly mayWrite: boolean
  readonly onCover: (claim: Claim) => void
  readonly onRepay: (claim: Claim) => void
  readonly onSetOff: (credit: Credit) => void
  readonly onRefund: (credit: Credit) => void
  readonly onReverse: (credit: Credit) => void
}) {
  const invoiceLink = (invoice: OpenInvoice) => (
    <Link to={`/belege/${invoice.documentId}`} className="text-ink no-underline">
      {invoice.number ?? 'ohne Nummer'}
    </Link>
  )
  const customerLink = (customerId: string, name: string) => (
    <CustomerLink id={customerId} name={name} />
  )

  return (
    <TablePanel
      caption="Offene Rechnungen und Guthaben"
      cards={[
        ...invoices.map((invoice) => ({
          key: invoice.documentId,
          title: invoiceLink(invoice),
          sub: (
            <>
              {`${documentKindLabel[invoice.kind]}, ${invoice.customerName}`}
              <span className="block">
                {`vom ${date(invoice.documentDate)}, ${invoice.dueOn ? `fällig ${date(invoice.dueOn)}` : 'ohne Fälligkeit'}`}
              </span>
              {/* What came in, where something did: the table says it in two columns. */}
              {invoice.receivedCents > 0 ? (
                <span className="block">
                  {`eingegangen ${euros(invoice.receivedCents)} von ${euros(invoice.billedCents)}`}
                </span>
              ) : null}
              {/* Below the texts, not beside the amount: a long state would squeeze them. */}
              <span className="mt-1.5 block">
                <StateOf invoice={invoice} />
              </span>
            </>
          ),
          right: (
            <span
              className={`numeric font-semibold ${invoice.overdueDays !== null ? 'text-conflict' : ''}`}
            >
              {euros(invoice.openCents)}
            </span>
          ),
        })),
        ...credits.map((credit) => ({
          key: credit.paymentId,
          title: titled('Guthaben', credit),
          sub: (
            <>
              {`aus der Zahlung vom ${date(credit.receivedOn)}`}
              {credit.restricted ? <RestrictedMark /> : null}
            </>
          ),
          right: (
            <span className="numeric font-semibold text-done">{euros(-credit.creditCents)}</span>
          ),
          ...(mayWrite
            ? {
                actions: (
                  <CreditActions
                    credit={credit}
                    onSetOff={onSetOff}
                    onRefund={onRefund}
                    onReverse={onReverse}
                  />
                ),
              }
            : {}),
        })),
        ...claims.map((claim) => ({
          key: claim.paymentId,
          title: titled('Forderung', claim),
          sub: (
            <>
              {claimNote(claim)}
              {claim.restricted ? <RestrictedMark /> : null}
            </>
          ),
          right: <span className="numeric font-semibold">{euros(claim.openCents)}</span>,
          ...(mayWrite
            ? { actions: <CoverAction claim={claim} onCover={onCover} onRepay={onRepay} /> }
            : {}),
        })),
      ]}
      note={note}
    >
      <thead>
        <tr>
          <Column className="w-[136px]">Rechnung</Column>
          <Column className="min-w-[160px]">Kunde</Column>
          <Column className="w-[86px]">Datum</Column>
          <Column className="w-[86px]">Fällig</Column>
          <Column numeric className="w-[96px]">
            Gefordert
          </Column>
          <Column numeric className="w-[100px]">
            Eingegangen
          </Column>
          <Column numeric className="w-[96px]">
            Offen
          </Column>
          <Column className="w-[236px] text-right">Stand</Column>
        </tr>
      </thead>
      <tbody>
        {invoices.map((invoice) => {
          const late = invoice.overdueDays !== null

          return (
            <tr key={invoice.documentId}>
              <Cell className="font-semibold">
                {invoiceLink(invoice)}
                <span className="block text-[12px] text-ink-faint">
                  {documentKindLabel[invoice.kind]}
                </span>
              </Cell>
              <Cell>{customerLink(invoice.customerId, invoice.customerName)}</Cell>
              <Cell>{date(invoice.documentDate)}</Cell>
              <Cell className={late ? 'font-semibold text-conflict' : ''}>
                {invoice.dueOn ? date(invoice.dueOn) : ''}
              </Cell>
              <Cell numeric>{centsAsInput(invoice.billedCents)}</Cell>
              <Cell numeric className={invoice.receivedCents === 0 ? 'text-ink-faint' : ''}>
                {centsAsInput(invoice.receivedCents)}
              </Cell>
              <Cell numeric className={`font-semibold ${late ? 'text-conflict' : ''}`}>
                {centsAsInput(invoice.openCents)}
              </Cell>
              <Cell className="text-right">
                <StateOf invoice={invoice} />
              </Cell>
            </tr>
          )
        })}
        {credits.map((credit) => (
          <tr key={credit.paymentId}>
            <Cell>
              <span className="font-semibold">Guthaben</span>
              <span className="block text-[12px] text-ink-faint">
                {`aus der Zahlung vom ${date(credit.receivedOn)}`}
              </span>
              {credit.restricted ? <RestrictedMark /> : null}
            </Cell>
            <Cell>
              {/* A restricted customer is on no device: his file would not be found. */}
              {credit.restricted
                ? credit.customerName
                : customerLink(credit.customerId, credit.customerName)}
            </Cell>
            <Cell>{date(credit.receivedOn)}</Cell>
            <Cell>{''}</Cell>
            <Cell numeric>{''}</Cell>
            <Cell numeric>{''}</Cell>
            <Cell numeric className="font-semibold text-done">
              {centsAsInput(-credit.creditCents)}
            </Cell>
            <Cell className="text-right">
              {mayWrite ? (
                <CreditActions
                  credit={credit}
                  onSetOff={onSetOff}
                  onRefund={onRefund}
                  onReverse={onReverse}
                />
              ) : null}
            </Cell>
          </tr>
        ))}
        {claims.map((claim) => (
          <tr key={claim.paymentId}>
            <Cell>
              <span className="font-semibold">Forderung</span>
              <span className="block text-[12px] text-ink-faint">{claimNote(claim)}</span>
              {claim.restricted ? <RestrictedMark /> : null}
            </Cell>
            <Cell>
              {claim.restricted
                ? claim.customerName
                : customerLink(claim.customerId, claim.customerName)}
            </Cell>
            <Cell>{date(claim.reversedOn)}</Cell>
            <Cell>{''}</Cell>
            <Cell numeric>{''}</Cell>
            <Cell numeric>{''}</Cell>
            <Cell numeric className="font-semibold">
              {centsAsInput(claim.openCents)}
            </Cell>
            <Cell className="text-right">
              {mayWrite ? <CoverAction claim={claim} onCover={onCover} onRepay={onRepay} /> : null}
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

function CoverAction({
  claim,
  onCover,
  onRepay,
}: {
  readonly claim: Claim
  readonly onCover: (claim: Claim) => void
  readonly onRepay: (claim: Claim) => void
}) {
  return (
    <span className="inline-flex flex-wrap justify-end gap-1.5">
      <Button
        size="small"
        aria-label={`Forderung an ${claim.customerName} verrechnen`}
        onClick={() => {
          onCover(claim)
        }}
      >
        Verrechnen
      </Button>
      <Button
        size="small"
        aria-label={`Zahlung zur Forderung an ${claim.customerName} erfassen`}
        onClick={() => {
          onRepay(claim)
        }}
      >
        Zahlung erfassen
      </Button>
    </span>
  )
}

/**
 * Recording a payment (#327): who paid, how much and when, and how it is
 * spread over the open invoices of that customer, the one longest due first.
 * Every amount can be changed; what is left over becomes the credit.
 */
export function PaymentDialog({
  customerId: preset,
  onClose,
  onDone,
}: {
  readonly customerId: string | null
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const customers = useRecords('customers')
  const [customerId, setCustomerId] = useState(preset ?? '')
  // Drawn once: a payment sent again after a lost answer is recorded once.
  const request = useMoneyRequest<Parameters<typeof recordPayment>[0]>('payment', onClose)
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<Parameters<typeof recordPayment>[0] | null>(null)
  const [amount, setAmount] = useState('')
  const [receivedOn, setReceivedOn] = useState<string>(() => today())
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({})
  // The invoices whose cash discount the customer took (#329), by key.
  const [discounted, setDiscounted] = useState<Readonly<Record<string, boolean>>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const open = useQuery({
    // A list of its own that does not change in the background while
    // somebody spreads the payment over it; what this dialog sends and the
    // other dialogs do load it again.
    queryKey: [...openItemsKey, customerId, 'form'],
    queryFn: () => openItems(customerId),
    enabled: customerId !== '',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const options = useMemo(
    () =>
      customers
        .filter((customer) => customer['deletedAt'] === null || customer['deletedAt'] === undefined)
        .map((customer) => ({
          value: String(customer['id']),
          label: String(customer['name'] ?? ''),
        }))
        .sort((left, right) => left.label.localeCompare(right.label, 'de')),
    [customers],
  )
  const amountCents = parseEuros(amount)
  // Until the open invoices of the customer are read, nothing is spread: an
  // empty list would make the whole payment a credit. Nor while they load
  // again after a refusal: a request left unclear then would keep a spread
  // the list that comes in afterwards no longer shows.
  const unread =
    customerId === '' || (open.isSuccess && !open.isFetching)
      ? null
      : open.isError
        ? 'Die offenen Rechnungen dieses Kunden ließen sich nicht laden. Bitte den Dialog schließen und noch einmal öffnen.'
        : 'Die offenen Rechnungen dieses Kunden werden geladen.'
  const invoices = open.data?.invoices ?? []
  // The cash discount an invoice offers on the day the money came in (#329),
  // as the server worked out its last day; null after it, or for none.
  // An answer without the field, from a server before #329 behind a tab
  // left open, offers none.
  const offeredOn = (invoice: (typeof invoices)[number]) => {
    const offer = invoice.cashDiscount ?? null

    return offer !== null && receivedOn <= offer.lastDay ? offer : null
  }
  const taken = (invoice: (typeof invoices)[number]) =>
    discounted[invoice.documentId] === true && offeredOn(invoice) !== null
  const anyOffered = invoices.some((invoice) => offeredOn(invoice) !== null)
  // A ticked discount leaves that much less for the payment to pay.
  const suggested = suggestedShares(
    amountCents ?? 0,
    invoices.map((invoice) =>
      taken(invoice)
        ? { ...invoice, openCents: invoice.openCents - (offeredOn(invoice)?.amountCents ?? 0) }
        : invoice,
    ),
  )
  // A typed amount wins over the suggestion; an empty field is nothing.
  const partOf = (documentId: string): string =>
    typed[documentId] ??
    centsAsInput(
      suggested.shares.find((share) => share.documentId === documentId)?.amountCents ?? 0,
    )
  // With a ticked discount the rest of the invoice is the discount: what the
  // server takes only when it is not more than the invoice offered.
  const discountOf = (invoice: (typeof invoices)[number]): number =>
    taken(invoice) ? invoice.openCents - (parseEuros(partOf(invoice.documentId)) ?? 0) : 0
  const shares: Share[] = invoices.flatMap((invoice) => {
    const cents = parseEuros(partOf(invoice.documentId)) ?? 0
    const discountCents = discountOf(invoice)

    return cents > 0
      ? [
          discountCents > 0
            ? { documentId: invoice.documentId, amountCents: cents, discountCents }
            : { documentId: invoice.documentId, amountCents: cents },
        ]
      : []
  })
  const allocated = shares.reduce((sum, share) => sum + share.amountCents, 0)
  const discountTotal = shares.reduce((sum, share) => sum + (share.discountCents ?? 0), 0)
  const rest = (amountCents ?? 0) - allocated

  // Closed while it is open whether the last request arrived: the lists
  // load again and show whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      paymentsChanged(queries)
    }

    onClose()
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    // An invoice somebody typed an amount for, or ticked its discount, that
    // is no longer open, paid at the same moment elsewhere: its amount would
    // go to the credit unseen.
    const stillOpen = (documentId: string) =>
      invoices.some((invoice) => invoice.documentId === documentId)
    const gone = [
      ...Object.entries(typed).filter(
        ([documentId, part]) => (parseEuros(part) ?? 1) !== 0 && !stillOpen(documentId),
      ),
      ...Object.entries(discounted).filter(
        ([documentId, ticked]) => ticked && !stillOpen(documentId),
      ),
    ]

    if (gone.length > 0) {
      setTyped((before) =>
        Object.fromEntries(Object.entries(before).filter(([documentId]) => stillOpen(documentId))),
      )
      setDiscounted((before) =>
        Object.fromEntries(Object.entries(before).filter(([documentId]) => stillOpen(documentId))),
      )
      setProblem(
        'Eine Rechnung, für die ein Betrag eingetragen oder Skonto angekreuzt war, ist inzwischen nicht mehr offen. Bitte die Verteilung prüfen.',
      )

      return
    }

    // An amount that is none, or less than nothing, is no empty field: it
    // would go to the credit unseen.
    const wrong = invoices.find((invoice) => {
      const typedPart = typed[invoice.documentId]

      return typedPart !== undefined && typedPart.trim() !== '' && (parseEuros(typedPart) ?? -1) < 0
    })
    const found =
      (customerId === '' ? 'Bitte den Kunden wählen, der gezahlt hat.' : null) ??
      unread ??
      (wrong
        ? `Der Betrag für ${wrong.number ?? 'die Rechnung'} ist kein Betrag in Euro und Cent.`
        : null) ??
      paymentProblem({ amountCents, receivedOn }, today() as IsoDate) ??
      sharesProblem(amountCents ?? 0, shares) ??
      invoices
        .filter((invoice) => (parseEuros(partOf(invoice.documentId)) ?? 0) > invoice.openCents)
        .map(
          (invoice) =>
            `So viel fordert die Rechnung ${invoice.number ?? ''} nicht. Offen ist noch ${euros(invoice.openCents)}.`,
        )[0] ??
      // A ticked discount goes with a part of this payment: without one the
      // invoice would drop out of it, and the discount with it, unsaid.
      invoices
        .filter((invoice) => taken(invoice) && (parseEuros(partOf(invoice.documentId)) ?? 0) <= 0)
        .map(
          (invoice) =>
            `Skonto für ${invoice.number ?? 'die Rechnung'} gibt es nur mit einem Betrag aus dieser Zahlung.`,
        )[0] ??
      // A ticked discount takes no more than the invoice offered, and it
      // takes something; the server says the same.
      invoices
        .filter(
          (invoice) =>
            taken(invoice) &&
            (discountOf(invoice) <= 0 ||
              discountOf(invoice) > (offeredOn(invoice)?.amountCents ?? 0)),
        )
        .map(
          (invoice) =>
            `Die Rechnung ${invoice.number ?? ''} bietet höchstens ${euros(offeredOn(invoice)?.amountCents ?? 0)} Skonto an. Mit Skonto zahlt der Kunde ${euros(invoice.openCents - (offeredOn(invoice)?.amountCents ?? 0))} oder mehr.`,
        )[0] ??
      null

    setProblem(found)

    if (found !== null || amountCents === null) {
      return
    }

    await send({
      customerId,
      amountCents,
      receivedOn: receivedOn as IsoDate,
      shares,
      key: request.key,
    })
  }

  const named = (id: string) => {
    const customer = options.find((each) => each.value === id)

    return customer === undefined ? '' : ` von ${customer.label}`
  }

  async function send(body: Parameters<typeof recordPayment>[0]) {
    const post = () => recordPayment(body)

    setBusy(true)
    request.sending(body, {
      summary: `Zahlung${named(body.customerId)} über ${euros(body.amountCents)} vom ${date(body.receivedOn)}`,
      post,
      changed: () => {
        paymentsChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(body)

      paymentsChanged(queries)

      if (stillHere) {
        onDone()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(body, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
        paymentsChanged(queries)
      } else if (body.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(body)
      }
    }
  }

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="Zahlung erfassen" onClose={busy ? ignore : close} width={520}>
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
    <Dialog title="Zahlung erfassen" onClose={busy ? ignore : close} width={640}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px_150px]">
            <SelectField
              label="Kunde"
              required
              starred
              disabled={unclear !== null}
              value={customerId}
              options={[{ value: '', label: 'Bitte wählen' }, ...options]}
              onChange={(value) => {
                setCustomerId(value)
                setTyped({})
                // The ticks were for the invoices of the customer before.
                setDiscounted({})
                setProblem(null)
              }}
            />
            <Field
              label="Betrag in Euro"
              required
              starred
              numeric
              inputMode="decimal"
              disabled={unclear !== null}
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value)
                setTyped({})
                setProblem(null)
              }}
            />
            <Field
              label="Eingegangen am"
              type="date"
              required
              starred
              max={today()}
              disabled={unclear !== null}
              value={receivedOn}
              onChange={(event) => {
                setReceivedOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          <Facts>
            <Fact label="Konto">{bankOf(open.data)}</Fact>
          </Facts>
          {unread !== null ? (
            <p className="m-0 text-[13px] text-ink-muted" role="status">
              {unread}
            </p>
          ) : null}
          {customerId !== '' && open.isSuccess && invoices.length === 0 ? (
            <p className="m-0 text-[13px] text-ink-muted">
              Bei diesem Kunden ist keine Rechnung offen. Die Zahlung wird ganz sein Guthaben.
            </p>
          ) : null}
          {invoices.length > 0 ? (
            <TablePanel caption="Verteilung auf offene Rechnungen">
              <thead>
                <tr>
                  <Column>Offene Rechnung</Column>
                  <Column numeric className="w-[100px]">
                    Offen
                  </Column>
                  {anyOffered ? <Column className="w-[170px]">Skonto</Column> : null}
                  <Column numeric className={anyOffered ? 'w-[150px]' : 'w-[170px]'}>
                    Diese Zahlung
                  </Column>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.documentId}>
                    <Cell className="font-semibold">
                      {invoice.number ?? 'ohne Nummer'}
                      <span className="block text-[12px] font-normal text-ink-faint">
                        {`${documentKindLabel[invoice.kind]}${invoice.dueOn ? `, fällig ${date(invoice.dueOn)}` : ''}`}
                      </span>
                    </Cell>
                    <Cell numeric className="font-medium">
                      {centsAsInput(invoice.openCents)}
                    </Cell>
                    {anyOffered ? (
                      <Cell>
                        {offeredOn(invoice) === null ? null : (
                          <label className="flex items-start gap-2 text-[14px]">
                            <input
                              type="checkbox"
                              className="mt-[3px]"
                              checked={taken(invoice)}
                              disabled={unclear !== null}
                              onChange={(event) => {
                                const checked = event.target.checked

                                setDiscounted((before) => ({
                                  ...before,
                                  [invoice.documentId]: checked,
                                }))
                                // The suggestion follows the box; a typed amount
                                // would keep paying the whole invoice.
                                setTyped((before) => {
                                  const { [invoice.documentId]: _dropped, ...rest } = before

                                  return rest
                                })
                                setProblem(null)
                              }}
                            />
                            <span>
                              {`${euros(offeredOn(invoice)?.amountCents ?? 0)} abziehen`}
                              <span className="block text-[13px] text-ink-muted">
                                {`bis ${date(offeredOn(invoice)?.lastDay ?? receivedOn)}`}
                              </span>
                            </span>
                          </label>
                        )}
                      </Cell>
                    ) : null}
                    <Cell numeric>
                      <span className="flex items-center gap-2">
                        <label className="sr-only" htmlFor={`anteil-${invoice.documentId}`}>
                          {`Betrag für ${invoice.number ?? 'die Rechnung'}`}
                        </label>
                        <input
                          id={`anteil-${invoice.documentId}`}
                          inputMode="decimal"
                          disabled={unclear !== null}
                          value={partOf(invoice.documentId)}
                          onChange={(event) => {
                            setTyped((before) => ({
                              ...before,
                              [invoice.documentId]: event.target.value,
                            }))
                            setProblem(null)
                          }}
                          className="numeric h-[34px] w-full rounded-control border border-control bg-input px-2.5 text-right text-[14px] text-ink"
                        />
                        <span className="text-[14px] text-ink-muted">€</span>
                      </span>
                    </Cell>
                  </tr>
                ))}
              </tbody>
            </TablePanel>
          ) : null}
          <div className="flex flex-wrap items-center gap-2.5 text-[14px]">
            <span className="text-ink-muted">
              {discountTotal > 0
                ? `Zugeordnet ${euros(allocated)}, Skonto ${euros(discountTotal)}`
                : `Zugeordnet ${euros(allocated)}`}
            </span>
            <span className="grow" />
            <span className="font-semibold">
              {rest >= 0
                ? `Rest als Guthaben: ${euros(rest)}`
                : `Mehr verteilt als eingegangen: ${euros(-rest)}`}
            </span>
          </div>
          {anyOffered ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              Skonto gibt es, wenn die Zahlung bis zum letzten Tag der Frist eingeht und die
              Rechnung damit ausgleicht. Fällt der Tag auf ein Wochenende oder einen Feiertag, zählt
              der nächste Werktag.
            </p>
          ) : (
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              Verteilt wird zuerst auf die Rechnung, die am längsten fällig ist; jeder Betrag lässt
              sich ändern. Was übrig bleibt, wird Guthaben des Kunden. Barzahlungen kommen mit dem
              Kassenbuch.
            </p>
          )}
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button
              type="submit"
              tone="primary"
              icon={Check}
              disabled={busy || (unclear === null && unread !== null)}
            >
              {unclear === null ? 'Zahlung buchen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/** Setting a credit off against an open invoice of the same customer. */
export function SetOffDialog({
  credit,
  onClose,
  onDone,
}: {
  readonly credit: Credit
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const open = useQuery({
    queryKey: [...openItemsKey, credit.customerId, 'form'],
    queryFn: () => openItems(credit.customerId),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const invoices = open.data?.invoices ?? []
  // Drawn once: a set-off sent again after a lost answer is recorded once.
  const request = useMoneyRequest<Parameters<typeof setOffCredit>[1]>(
    `set-off ${credit.paymentId}`,
    onClose,
  )
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<Parameters<typeof setOffCredit>[1] | null>(null)
  const [chosen, setChosen] = useState('')
  const [amount, setAmount] = useState<string | null>(null)
  // The invoice an amount was typed for: gone from the list, the amount
  // would land on the next one.
  const [amountFor, setAmountFor] = useState<string | null>(null)
  const [on, setOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const documentId = chosen || invoices[0]?.documentId || ''
  const invoice = invoices.find((each) => each.documentId === documentId)
  const shown = amount ?? centsAsInput(Math.min(credit.creditCents, invoice?.openCents ?? 0))
  const amountCents = parseEuros(shown)

  // Closed while it is open whether the last request arrived: the lists
  // load again and show whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      paymentsChanged(queries)
    }

    onClose()
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    if (amount !== null && amountFor !== null && amountFor !== documentId) {
      setAmount(null)
      setAmountFor(null)
      setProblem(
        'Die Rechnung, für die der Betrag eingetragen war, ist nicht mehr offen. Bitte Rechnung und Betrag prüfen.',
      )

      return
    }

    const found =
      (open.isError
        ? 'Die offenen Rechnungen dieses Kunden ließen sich nicht laden. Bitte den Dialog schließen und noch einmal öffnen.'
        : null) ??
      (open.isFetching ? 'Die offenen Rechnungen dieses Kunden werden geladen.' : null) ??
      (invoice === undefined ? 'Bei diesem Kunden ist keine Rechnung offen.' : null) ??
      creditDayProblem(on, credit.receivedOn, today() as IsoDate) ??
      sharesProblem(credit.creditCents, [{ documentId, amountCents }]) ??
      (invoice && amountCents !== null && amountCents > invoice.openCents
        ? `So viel fordert die Rechnung ${invoice.number ?? ''} nicht. Offen ist noch ${euros(invoice.openCents)}.`
        : null)

    setProblem(
      found === 'Verteilt ist mehr, als eingegangen ist.'
        ? `Das Guthaben ist ${euros(credit.creditCents)}.`
        : found,
    )

    if (found !== null || amountCents === null) {
      return
    }

    await send({ documentId, amountCents, on: on as IsoDate, key: request.key })
  }

  async function send(body: Parameters<typeof setOffCredit>[1]) {
    const post = () => setOffCredit(credit.paymentId, body)

    setBusy(true)
    request.sending(body, {
      summary: `Verrechnung von ${euros(body.amountCents)} Guthaben von ${credit.customerName} am ${date(body.on)}`,
      post,
      changed: () => {
        paymentsChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(body)

      paymentsChanged(queries)

      if (stillHere) {
        onDone()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(body, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
        paymentsChanged(queries)
      } else if (body.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(body)
      }
    }
  }

  const left = invoice && amountCents !== null ? Math.max(invoice.openCents - amountCents, 0) : null

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="Guthaben verrechnen" onClose={busy ? ignore : close} width={520}>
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
    <Dialog title="Guthaben verrechnen" onClose={busy ? ignore : close} width={520}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <p className="m-0 text-[14px]">
            {`Guthaben von ${credit.customerName} aus der Zahlung vom ${date(credit.receivedOn)}: ${euros(credit.creditCents)}.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
            <SelectField
              label="Rechnung"
              required
              starred
              disabled={unclear !== null}
              value={documentId}
              options={invoices.map((each) => ({
                value: each.documentId,
                label: `${each.number ?? 'ohne Nummer'}, offen ${euros(each.openCents)}`,
              }))}
              onChange={(value) => {
                setChosen(value)
                setAmount(null)
                setProblem(null)
              }}
            />
            <Field
              label="Betrag in Euro"
              required
              starred
              numeric
              inputMode="decimal"
              disabled={unclear !== null}
              value={shown}
              onChange={(event) => {
                setAmount(event.target.value)
                setAmountFor(documentId)
                setProblem(null)
              }}
            />
          </div>
          <div className="sm:max-w-[170px]">
            <Field
              label="Verrechnet am"
              type="date"
              required
              starred
              min={credit.receivedOn}
              max={today()}
              hint="Nicht vor der Zahlung und nicht in der Zukunft."
              disabled={unclear !== null}
              value={on}
              onChange={(event) => {
                setOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          {open.isError ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted" role="status">
              Die offenen Rechnungen dieses Kunden ließen sich nicht laden. Bitte den Dialog
              schließen und noch einmal öffnen.
            </p>
          ) : null}
          {open.isSuccess && invoices.length === 0 ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              Bei diesem Kunden ist keine Rechnung offen. Das Guthaben lässt sich zurückzahlen.
            </p>
          ) : null}
          {invoices.length > 0 && invoice === undefined ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted" role="status">
              Die gewählte Rechnung ist nicht mehr offen. Bitte eine andere wählen.
            </p>
          ) : null}
          {invoice && left !== null ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              {`Danach sind von ${invoice.number ?? 'der Rechnung'} noch ${euros(left)} offen. Bei Ist-Versteuerung wird die Umsatzsteuer auf diesen Teil an diesem Tag fällig.`}
            </p>
          ) : null}
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button
              type="submit"
              tone="primary"
              icon={Check}
              disabled={
                busy ||
                (unclear === null && (invoice === undefined || open.isError || open.isFetching))
              }
            >
              {unclear === null ? 'Verrechnen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/** Recording that a credit was paid back from the bank. */
export function RefundDialog({
  credit,
  onClose,
  onDone,
}: {
  readonly credit: Credit
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const open = useQuery({
    queryKey: [...openItemsKey, credit.customerId, 'form'],
    queryFn: () => openItems(credit.customerId),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  // Drawn once: a refund sent again after a lost answer is recorded once.
  const request = useMoneyRequest<Parameters<typeof refundCredit>[1]>(
    `refund ${credit.paymentId}`,
    onClose,
  )
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<Parameters<typeof refundCredit>[1] | null>(null)
  const [amount, setAmount] = useState(() => centsAsInput(credit.creditCents))
  const [on, setOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Closed while it is open whether the last request arrived: the lists
  // load again and show whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      paymentsChanged(queries)
    }

    onClose()
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    const amountCents = parseEuros(amount)
    const found =
      (amountCents === null || !Number.isInteger(amountCents) || amountCents <= 0
        ? 'Der Betrag ist ein Betrag in Euro und Cent über null.'
        : null) ??
      (amountCents !== null && amountCents > credit.creditCents
        ? `Das Guthaben ist ${euros(credit.creditCents)}.`
        : null) ??
      creditDayProblem(on, credit.receivedOn, today() as IsoDate)

    setProblem(found)

    if (found !== null || amountCents === null) {
      return
    }

    await send({ amountCents, on: on as IsoDate, key: request.key })
  }

  async function send(body: Parameters<typeof refundCredit>[1]) {
    const post = () => refundCredit(credit.paymentId, body)

    setBusy(true)
    request.sending(body, {
      summary: `Rückzahlung von ${euros(body.amountCents)} an ${credit.customerName} am ${date(body.on)}`,
      post,
      changed: () => {
        paymentsChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(body)

      paymentsChanged(queries)

      if (stillHere) {
        onDone()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(body, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
        paymentsChanged(queries)
      } else if (body.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(body)
      }
    }
  }

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="Guthaben zurückzahlen" onClose={busy ? ignore : close} width={520}>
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
    <Dialog title="Guthaben zurückzahlen" onClose={busy ? ignore : close} width={520}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <p className="m-0 text-[14px]">
            {`Guthaben von ${credit.customerName} aus der Zahlung vom ${date(credit.receivedOn)}: ${euros(credit.creditCents)}.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-[170px_170px]">
            <Field
              label="Betrag in Euro"
              required
              starred
              numeric
              inputMode="decimal"
              disabled={unclear !== null}
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value)
                setProblem(null)
              }}
            />
            <Field
              label="Zurückgezahlt am"
              type="date"
              required
              starred
              min={credit.receivedOn}
              max={today()}
              disabled={unclear !== null}
              value={on}
              onChange={(event) => {
                setOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          <Facts>
            <Fact label="Von Konto">{bankOf(open.data)}</Fact>
          </Facts>
          <p className="m-0 text-[13px] leading-normal text-ink-muted">
            Erfasst wird die Überweisung, die schon hinausgegangen ist. OpenGewerk überweist nichts
            selbst.
          </p>
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              {unclear === null ? 'Rückzahlung buchen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/** What is sent to set a claim off, with the payment whose credit does it. */
type ClaimSetOff = Parameters<typeof setOffClaim>[1] & { readonly from: string }

/**
 * Setting a credit of the customer off against a claim on him (#1318), as the
 * board "Offene Posten, Forderung verrechnen" draws it. Without a credit, the
 * office records his payment first.
 */
export function ClaimSetOffDialog({
  claim,
  onClose,
  onDone,
}: {
  readonly claim: Claim
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const open = useQuery({
    queryKey: [...openItemsKey, claim.customerId, 'form'],
    queryFn: () => openItems(claim.customerId),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const credits = open.data?.credits ?? []
  // Drawn once: a set-off sent again after a lost answer is recorded once.
  const request = useMoneyRequest<ClaimSetOff>(`claim set-off ${claim.paymentId}`, onClose)
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<ClaimSetOff | null>(null)
  // Null until a first one is proposed; '' once the one chosen is used up, and
  // then somebody chooses again.
  const [chosen, setChosen] = useState<string | null>(null)
  const [amount, setAmount] = useState<string | null>(null)
  const [on, setOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The first one proposed stays the one chosen, also when the list comes back
  // in another order: what was looked at is what is set off.
  if (chosen === null && credits[0] !== undefined) {
    setChosen(credits[0].paymentId)
  }

  const credit = credits.find((each) => each.paymentId === chosen)
  // The claim as the server holds it now: covered in the meantime, it is gone.
  const current = open.isSuccess
    ? (open.data.claims ?? []).find((each) => each.paymentId === claim.paymentId)
    : claim
  const openCents = current?.openCents ?? 0
  // Sent and not answered, the dialog shows what it sends again.
  const shown =
    unclear !== null
      ? centsAsInput(unclear.amountCents)
      : (amount ?? centsAsInput(Math.min(openCents, credit?.creditCents ?? 0)))

  // Closed while it is open whether the last request arrived: the lists
  // load again and show whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      paymentsChanged(queries)
    }

    onClose()
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    // Used up elsewhere, while the customer still has another one.
    if (credit === undefined && credits.length > 0) {
      setChosen('')
      setAmount(null)
      setProblem('Das gewählte Guthaben ist nicht mehr da. Bitte Guthaben und Betrag prüfen.')

      return
    }

    const amountCents = parseEuros(shown)
    const found =
      (open.isError ? creditsUnread : null) ??
      (open.isFetching ? 'Die Guthaben dieses Kunden werden geladen.' : null) ??
      (current === undefined ? 'Die Forderung ist inzwischen gedeckt.' : null) ??
      (credit === undefined
        ? 'Der Kunde hat kein Guthaben. Seine Zahlung bitte an der Forderung erfassen.'
        : null) ??
      (amountCents === null || !Number.isInteger(amountCents) || amountCents <= 0
        ? 'Der Betrag ist ein Betrag in Euro und Cent über null.'
        : null) ??
      (credit && amountCents !== null && amountCents > credit.creditCents
        ? `Das Guthaben ist ${euros(credit.creditCents)}.`
        : null) ??
      (amountCents !== null && amountCents > openCents
        ? `So viel ist von der Forderung nicht offen. Offen ist noch ${euros(openCents)}.`
        : null) ??
      (credit ? creditDayProblem(on, credit.receivedOn, today() as IsoDate) : null) ??
      (on < claim.reversedOn
        ? 'Der Tag darf nicht vor dem Storno liegen, aus dem die Forderung stammt.'
        : null)

    setProblem(found)

    if (found !== null || amountCents === null || credit === undefined) {
      return
    }

    await send({
      from: credit.paymentId,
      claimPaymentId: claim.paymentId,
      amountCents,
      on: on as IsoDate,
      key: request.key,
    })
  }

  async function send(body: ClaimSetOff) {
    const { from, ...setOff } = body

    const post = () => setOffClaim(from, setOff)

    setBusy(true)
    request.sending(body, {
      summary: `Verrechnung von ${euros(body.amountCents)} mit der Forderung an ${claim.customerName} am ${date(body.on)}`,
      post,
      changed: () => {
        paymentsChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(body)

      paymentsChanged(queries)

      if (stillHere) {
        onDone()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(body, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
        paymentsChanged(queries)
      } else if (body.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(body)
      }
    }
  }

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="Forderung verrechnen" onClose={busy ? ignore : close} width={520}>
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
    <Dialog title="Forderung verrechnen" onClose={busy ? ignore : close} width={520}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <p className="m-0 text-[14px]">
            {`Forderung an ${claim.customerName}: ${euros(claim.refundedCents)} wurden zurückgezahlt, die Zahlung vom ${date(claim.receivedOn)} ist seitdem storniert. Das Geld hat die Bank verlassen.` +
              (!open.isError && openCents < claim.refundedCents
                ? ` Offen ist noch ${euros(openCents)}.`
                : '')}
          </p>
          <ClaimUnknown
            show={open.isError}
            onAgain={() => {
              // What was said about the loading goes with it, and nothing else.
              setProblem((before) => (before === creditsUnread ? null : before))
              void open.refetch()
            }}
          />
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
            <SelectField
              label="Guthaben"
              required
              starred
              disabled={unclear !== null}
              value={(unclear === null ? credit?.paymentId : unclear.from) ?? ''}
              options={[
                ...(unclear !== null && credit === undefined
                  ? [{ value: unclear.from, label: 'Das gesendete Guthaben' }]
                  : []),
                ...(credit === undefined && credits.length > 0
                  ? [{ value: '', label: 'Bitte wählen' }]
                  : []),
                ...credits.map((each) => ({
                  value: each.paymentId,
                  label: `aus der Zahlung vom ${date(each.receivedOn)}, ${euros(each.creditCents)}`,
                })),
              ]}
              onChange={(value) => {
                setChosen(value)
                setAmount(null)
                setProblem(null)
              }}
            />
            <Field
              label="Betrag in Euro"
              required
              starred
              numeric
              inputMode="decimal"
              disabled={unclear !== null}
              value={shown}
              onChange={(event) => {
                setAmount(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          <div className="sm:max-w-[170px]">
            <Field
              label="Verrechnet am"
              type="date"
              required
              starred
              min={
                credit && credit.receivedOn > claim.reversedOn
                  ? credit.receivedOn
                  : claim.reversedOn
              }
              max={today()}
              hint="Nicht vor der Zahlung des Guthabens, nicht vor dem Storno und nicht in der Zukunft."
              disabled={unclear !== null}
              value={on}
              onChange={(event) => {
                setOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          {open.isSuccess && credits.length === 0 ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              Der Kunde hat kein Guthaben. Zahlt er die Forderung zurück, wird seine Zahlung an der
              Forderung erfasst und deckt sie gleich.
            </p>
          ) : null}
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              {unclear === null ? 'Verrechnen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/** Said where the claim as it stands now did not load, with a way to ask again. */
function ClaimUnknown({ show, onAgain }: { readonly show: boolean; readonly onAgain: () => void }) {
  return show ? (
    <div className="flex flex-wrap items-center gap-2">
      <p className="m-0 text-[13px] leading-normal text-ink-muted" role="status">
        Wie viel von der Forderung noch offen ist, ließ sich nicht laden.
      </p>
      <Button size="small" onClick={onAgain}>
        Noch einmal laden
      </Button>
    </div>
  ) : null
}

/**
 * What the customer paid back of a claim on him (#1318), as the board
 * "Offene Posten, Zahlung zur Forderung erfassen" draws it: recorded at the
 * claim, it covers it at once. Also for a restricted customer, who is in no
 * list to choose from.
 */
export function ClaimRepaymentDialog({
  claim,
  onClose,
  onDone,
}: {
  readonly claim: Claim
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const open = useQuery({
    queryKey: [...openItemsKey, claim.customerId, 'form'],
    queryFn: () => openItems(claim.customerId),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  // Drawn once: a repayment sent again after a lost answer is recorded once.
  const request = useMoneyRequest<Parameters<typeof repayClaim>[1]>(
    `repayment ${claim.paymentId}`,
    onClose,
  )
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<Parameters<typeof repayClaim>[1] | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  // The claim as the server holds it now: covered in the meantime, it is gone.
  const current = open.isSuccess
    ? (open.data.claims ?? []).find((each) => each.paymentId === claim.paymentId)
    : claim
  const openCents = current?.openCents ?? 0
  // What is still open, as the server just said, as long as nobody typed what
  // came in; covered in the meantime, there is nothing to propose. Sent and not
  // answered, the dialog shows what it sends again.
  const amount =
    unclear !== null
      ? centsAsInput(unclear.amountCents)
      : (typed ?? (open.isSuccess && openCents > 0 ? centsAsInput(openCents) : ''))
  const [on, setOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Closed while it is open whether the last request arrived: the lists
  // load again and show whether it did.
  function close() {
    if (unclear !== null || request.earlier !== null) {
      paymentsChanged(queries)
    }

    onClose()
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      await send(unclear)

      return
    }

    const amountCents = parseEuros(amount)
    const found =
      (amountCents === null || !Number.isInteger(amountCents) || amountCents <= 0
        ? 'Der Betrag ist ein Betrag in Euro und Cent über null.'
        : null) ??
      // Also a day before the reversal: the money can have come back first.
      (on === '' ? 'Bitte eintragen, wann die Zahlung eingegangen ist.' : null) ??
      (on > today() ? 'Der Tag darf nicht in der Zukunft liegen.' : null)

    setProblem(found)

    if (found !== null || amountCents === null) {
      return
    }

    await send({ amountCents, receivedOn: on as IsoDate, key: request.key })
  }

  async function send(body: Parameters<typeof repayClaim>[1]) {
    const post = () => repayClaim(claim.paymentId, body)

    setBusy(true)
    request.sending(body, {
      summary: `Zahlung von ${claim.customerName} über ${euros(body.amountCents)} vom ${date(body.receivedOn)} zur Forderung`,
      post,
      changed: () => {
        paymentsChanged(queries)
      },
    })

    try {
      await post()
      const stillHere = request.written(body)

      paymentsChanged(queries)

      if (stillHere) {
        onDone()
      }
    } catch (error) {
      setBusy(false)

      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      setProblem(request.failed(body, error) ? sentenceFor(error) : null)

      if (no) {
        setUnclear(null)
        paymentsChanged(queries)
      } else if (body.key === request.key) {
        // One of a form before stays what it is, see `EarlierRequest`.
        setUnclear(body)
      }
    }
  }

  if (request.earlier !== null) {
    const { earlier } = request

    return (
      <Dialog title="Zahlung zur Forderung erfassen" onClose={busy ? ignore : close} width={520}>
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
    <Dialog title="Zahlung zur Forderung erfassen" onClose={busy ? ignore : close} width={520}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <p className="m-0 text-[14px]">
            {`Forderung an ${claim.customerName}${open.isError ? '' : `: ${euros(openCents)} offen`}, zurückgezahlt aus der Zahlung vom ${date(claim.receivedOn)}, die seitdem storniert ist.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-[170px_170px]">
            <Field
              label="Betrag in Euro"
              required
              starred
              numeric
              inputMode="decimal"
              disabled={unclear !== null}
              value={amount}
              onChange={(event) => {
                setTyped(event.target.value)
                setProblem(null)
              }}
            />
            <Field
              label="Eingegangen am"
              type="date"
              required
              starred
              max={today()}
              disabled={unclear !== null}
              value={on}
              onChange={(event) => {
                setOn(event.target.value)
                setProblem(null)
              }}
            />
          </div>
          <Facts>
            <Fact label="Auf Konto">{bankOf(open.data)}</Fact>
          </Facts>
          <p className="m-0 text-[13px] leading-normal text-ink-muted">
            Erfasst wird, was der Kunde von der Forderung überwiesen hat. Die Zahlung deckt sie
            gleich, auch bei einem gesperrten Kunden; was darüber hinausgeht, wird sein Guthaben.
          </p>
          {current === undefined ? (
            <p className="m-0 text-[13px] leading-normal text-ink-muted" role="status">
              Die Forderung ist inzwischen gedeckt. Was der Kunde überwiesen hat, wird ganz sein
              Guthaben.
            </p>
          ) : null}
          <ClaimUnknown show={open.isError} onAgain={() => void open.refetch()} />
          <Problem>{problem}</Problem>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Abbrechen
            </Button>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              {unclear === null ? 'Zahlung buchen' : 'Noch einmal senden'}
            </Button>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}

/**
 * Reversing a payment recorded by mistake, as a whole: every invoice it went
 * to is open again by that much, and its bookings stay in the journal with
 * their reversals.
 */
export function ReversePaymentDialog({
  payment,
  onClose,
  onDone,
}: {
  readonly payment: {
    readonly id: string
    readonly receivedOn: IsoDate
    readonly paymentCents: number
    readonly spread: Spread
    /** Whether it went to invoices of a restricted customer, which the spread does not name (#1169). */
    readonly onHiddenInvoices?: boolean
  }
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)

    try {
      await reversePayment(payment.id, {
        creditCents: payment.spread.creditCents,
        ...(payment.spread.releasedCents === undefined
          ? {}
          : { releasedCents: payment.spread.releasedCents }),
      })
      paymentsChanged(queries)
      onDone()
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
      paymentsChanged(queries)
    }
  }

  // A final invoice that takes off what the payment paid keeps it: the
  // server refuses, so the question says so before anybody confirms.
  const kept = payment.spread.invoices.find(
    (invoice) => invoice.takenOffBy !== undefined && invoice.takenOffBy !== null,
  )

  return (
    <Confirm
      open
      title="Zahlung stornieren"
      confirm={kept === undefined ? 'Stornieren' : 'Schließen'}
      tone={kept === undefined ? 'danger' : 'primary'}
      busy={busy}
      onCancel={busy ? ignore : onClose}
      onConfirm={kept === undefined ? () => void confirm() : onClose}
    >
      {problem ??
        (kept === undefined
          ? reversalSentence(payment)
          : `Die Schlussrechnung ${kept.takenOffBy ?? ''} zieht ab, was diese Zahlung auf die ` +
            `Rechnung ${kept.number ?? ''} gezahlt hat. Erst die Schlussrechnung stornieren, ` +
            'dann die Zahlung.')}
    </Confirm>
  )
}

/** What reversing a payment opens again, in the words of the board "Zahlung stornieren". */
function reversalSentence(payment: {
  readonly receivedOn: IsoDate
  readonly paymentCents: number
  readonly spread: Spread
  readonly onHiddenInvoices?: boolean
}): string {
  const { invoices, refundedCents, creditCents } = payment.spread
  const went = [
    ...invoices.map(
      (invoice) =>
        `${invoice.number ?? 'Rechnung ohne Nummer'} mit ${euros(invoice.amountCents)}` +
        // A cash discount granted with it goes with the reversal too (#329).
        ((invoice.discountCents ?? 0) > 0
          ? ` und ${euros(invoice.discountCents ?? 0)} Skonto`
          : ''),
    ),
    ...(refundedCents > 0 ? [`zurückgezahlt ${euros(refundedCents)}`] : []),
    // A claim it covers (#1318) opens again with its reversal.
    ...((payment.spread.claimedCents ?? 0) > 0
      ? [`mit einer Forderung verrechnet ${euros(payment.spread.claimedCents ?? 0)}`]
      : []),
    ...(creditCents > 0 ? [`Guthaben ${euros(creditCents)}`] : []),
  ]

  // All of it on invoices of a restricted customer, which are named nowhere (#1169).
  if (went.length === 0) {
    went.push(payment.onHiddenInvoices ? 'auf seine Rechnungen' : 'ohne Rechnung')
  }
  const opened = payment.onHiddenInvoices
    ? creditCents > 0
      ? 'Was sie auf seine Rechnungen gezahlt hat, ist danach wieder offen, und das Guthaben entfällt. '
      : 'Was sie auf seine Rechnungen gezahlt hat, ist danach wieder offen. '
    : invoices.length === 0
      ? // Paid back in full, it has no credit left to lose (#1165).
        creditCents > 0
        ? 'Das Guthaben entfällt. '
        : ''
      : invoices.length === 1
        ? 'Die Rechnung ist danach wieder um ihren Betrag offen. '
        : 'Jede dieser Rechnungen ist danach wieder um ihren Betrag offen. '
  // A refund made from it goes back with it.
  const refund = refundedCents > 0 ? ', auch die Rückzahlung' : ''
  const claimedCents = payment.spread.claimedCents ?? 0
  const claimed =
    claimedCents > 0
      ? `Die Forderung an den Kunden ist danach wieder um ${euros(claimedCents)} offen. `
      : ''

  return (
    `Zahlung vom ${date(payment.receivedOn)} über ${euros(payment.paymentCents)}: ${went.join(', ')}. ` +
    `Das Storno bucht die Zahlung mit allem zurück, was aus ihr gebucht ist${refund}. ${opened}${claimed}` +
    'Die Buchungen bleiben im Journal stehen.'
  )
}

/**
 * "Offene Posten" in the file of a customer: what is open, the credit and
 * what can be done with it, as the board "Kundenakte, offene Posten" draws it.
 */
export function OpenItemsCard({ customerId }: { readonly customerId: string }) {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')

  return (
    <>
      {/* Beside the items, not in them: what stays without an answer is kept
          here, also while the server cannot be asked for the items. */}
      {mayRead && mayWrite ? <UnansweredBookings /> : null}
      <ItemsOfCustomer customerId={customerId} />
    </>
  )
}

function ItemsOfCustomer({ customerId }: { readonly customerId: string }) {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  const items = useQuery({
    queryKey: [...openItemsKey, customerId],
    queryFn: () => openItems(customerId),
    enabled: mayRead,
  })
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = () => {
    setAsking(null)
  }

  if (!mayRead || items.isPending) {
    return null
  }

  // An answer this card does not understand is no answer either.
  const answer: OpenItems | undefined = items.data
  const understood =
    answer !== undefined && Array.isArray(answer.invoices) && Array.isArray(answer.credits)

  if (!understood) {
    return (
      <Panel title="Offene Posten">
        <p className="text-[13px] leading-[1.45] text-ink-muted">
          Die offenen Posten stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
        </p>
      </Panel>
    )
  }

  const { invoices, credits } = answer
  const claims = answer.claims ?? []
  const claimCents = claims.reduce((sum, claim) => sum + claim.openCents, 0)
  const openCents = invoices.reduce((sum, invoice) => sum + invoice.openCents, 0)
  const creditCents = credits.reduce((sum, credit) => sum + credit.creditCents, 0)
  const single = credits.length === 1 ? credits[0] : undefined

  return (
    <Panel title="Offene Posten">
      <div className="flex flex-col gap-[9px]">
        <Facts>
          <Fact label="Offen">{euros(openCents)}</Fact>
          <Fact label="Guthaben">{euros(creditCents)}</Fact>
          {claims.length > 0 ? <Fact label="Forderung">{euros(claimCents)}</Fact> : null}
        </Facts>
        {invoices.length + credits.length + claims.length > 0 ? (
          <ul className="text-[13px] text-ink">
            {invoices.map((invoice) => (
              <li key={invoice.documentId} className="border-b border-row py-1.5">
                <div className="flex items-baseline gap-2">
                  <Link
                    to={`/belege/${invoice.documentId}`}
                    className="text-copper-text underline underline-offset-2"
                  >
                    {invoice.number ?? 'ohne Nummer'}
                  </Link>
                  <span className="grow" />
                  <span className="numeric whitespace-nowrap font-semibold">
                    {euros(invoice.openCents)}
                  </span>
                </div>
                <div
                  className={`text-[12px] ${invoice.overdueDays !== null ? 'text-conflict' : 'text-ink-faint'}`}
                >
                  {`${documentKindLabel[invoice.kind]}${
                    invoice.overdueDays !== null
                      ? `, überfällig seit ${days(invoice.overdueDays)}`
                      : invoice.dueOn
                        ? `, fällig ${date(invoice.dueOn)}`
                        : ''
                  }`}
                </div>
              </li>
            ))}
            {credits.map((credit) => (
              <li key={credit.paymentId} className="border-b border-row py-1.5">
                <div className="flex items-baseline gap-2">
                  <span>Guthaben</span>
                  <span className="grow" />
                  <span className="numeric whitespace-nowrap font-semibold text-done">
                    {euros(-credit.creditCents)}
                  </span>
                </div>
                <div className="text-[12px] text-ink-faint">
                  {`aus der Zahlung vom ${date(credit.receivedOn)}`}
                  {credit.restricted ? <RestrictedMark /> : null}
                </div>
                {mayWrite && credits.length > 1 ? (
                  <div className="mt-1.5">
                    <CreditActions
                      credit={credit}
                      onSetOff={(chosen) => {
                        setAsking({ kind: 'set-off', credit: chosen })
                      }}
                      onRefund={(chosen) => {
                        setAsking({ kind: 'refund', credit: chosen })
                      }}
                    />
                  </div>
                ) : null}
              </li>
            ))}
            {claims.map((claim) => (
              <li key={claim.paymentId} className="border-b border-row py-1.5">
                <div className="flex items-baseline gap-2">
                  <span>Forderung</span>
                  <span className="grow" />
                  <span className="numeric whitespace-nowrap font-semibold">
                    {euros(claim.openCents)}
                  </span>
                </div>
                <div className="text-[12px] text-ink-faint">
                  {claimNote(claim)}
                  {claim.restricted ? <RestrictedMark /> : null}
                </div>
                {mayWrite ? (
                  <div className="mt-1.5">
                    <CoverAction
                      claim={claim}
                      onCover={(chosen) => {
                        setAsking({ kind: 'claim', claim: chosen })
                      }}
                      onRepay={(chosen) => {
                        setAsking({ kind: 'repay', claim: chosen })
                      }}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] leading-[1.45] text-ink-muted">Nichts offen, kein Guthaben.</p>
        )}
        {mayWrite ? (
          <div className="flex flex-wrap gap-1.5">
            {single ? (
              <>
                {single.restricted ? null : (
                  <Button
                    size="small"
                    onClick={() => {
                      setAsking({ kind: 'set-off', credit: single })
                    }}
                  >
                    Verrechnen
                  </Button>
                )}
                <Button
                  size="small"
                  onClick={() => {
                    setAsking({ kind: 'refund', credit: single })
                  }}
                >
                  Zurückzahlen
                </Button>
              </>
            ) : null}
            <Button
              size="small"
              icon={Plus}
              onClick={() => {
                setAsking({ kind: 'payment', customerId })
              }}
            >
              Zahlung erfassen
            </Button>
          </div>
        ) : null}
      </div>
      {asking?.kind === 'payment' ? (
        <PaymentDialog customerId={asking.customerId} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'set-off' ? (
        <SetOffDialog credit={asking.credit} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'refund' ? (
        <RefundDialog credit={asking.credit} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'claim' ? (
        <ClaimSetOffDialog claim={asking.claim} onClose={close} onDone={close} />
      ) : null}
      {asking?.kind === 'repay' ? (
        <ClaimRepaymentDialog claim={asking.claim} onClose={close} onDone={close} />
      ) : null}
    </Panel>
  )
}
