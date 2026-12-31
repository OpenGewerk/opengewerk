import type { IsoDate } from '@opengewerk/domain'
import {
  discountBeside,
  discountOnDay,
  discountWithin,
  incomingRatesOn,
  incomingTaxDay,
  incomingTaxLabel,
  invoiceParticularLabels,
} from '@opengewerk/domain/incoming-invoice'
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
  TablePanel,
} from '@opengewerk/platform-web'
import { centsAsInput, date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Check, Download, TriangleAlert } from 'lucide-react'
import { type FormEvent, useRef, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { byAuthor, useAuthorName } from '../../app/defects.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import { uncheckedFiles } from '../../app/unchecked-files.js'
import { cashBookKey } from '../../session/cash-book.js'
import {
  approveIncomingInvoice,
  attachIncomingFile,
  cancelIncomingInvoice,
  cancelIncomingPayment,
  incomingFileOf,
  incomingInvoice,
  incomingInvoicesKey,
  type IncomingInvoiceView,
  type IncomingPaymentView,
  payIncomingInvoice,
  rejectIncomingInvoice,
} from '../../session/incoming-invoices.js'
import { JobLink } from '../job-link.js'
import { Fact, Facts } from '../layout.js'
import { incomingChanged, signed, StandOf } from './incoming-invoices.js'
import { InquiryPanel } from './inquiries.js'
import { incomingInvoicesUnseen } from './received-invoices.js'

/**
 * One invoice of a supplier (#338), after the board "Eingangsrechnung
 * freigeben": what it says, where it is booked, the step it waits for and
 * what was paid on it.
 */

const back = { to: '/eingangsrechnungen', label: 'Eingangsrechnungen' }

export function IncomingInvoiceScreen() {
  const { invoiceId = '' } = useParams({ strict: false }) as { readonly invoiceId?: string }
  const mayRead = useMay('incoming_invoice.read')
  const asked = useQuery({
    queryKey: [...incomingInvoicesKey, 'one', invoiceId],
    queryFn: () => incomingInvoice(invoiceId),
    enabled: mayRead,
  })

  if (mayRead && asked.data !== undefined) {
    return <InvoicePage key={asked.data.id} invoice={asked.data} />
  }

  return (
    <Screen>
      <PageHead title="Eingangsrechnung" crumbs={[back]} phoneBack={back} />
      {!mayRead ? <Empty>{incomingInvoicesUnseen}</Empty> : null}
      {mayRead && asked.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && asked.isError ? <Empty>{sentenceOf(asked.error)}</Empty> : null}
    </Screen>
  )
}

type Asking =
  | { readonly kind: 'approve' | 'reject' | 'cancel' | 'pay' | 'buy' }
  | { readonly kind: 'take back'; readonly payment: IncomingPaymentView }

function InvoicePage({ invoice }: { readonly invoice: IncomingInvoiceView }) {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const author = useAuthorName()
  const mayWrite = useMay('incoming_invoice.write')
  const mayApprove = useMay('incoming_invoice.approve')
  const mayPay = useMay('payment.write')
  const chooser = useRef<HTMLInputElement>(null)
  const [asked, setAsked] = useState<{ readonly version: number; readonly what: Asking } | null>(
    null,
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const waits = invoice.state === 'entered'
  const kind = invoice.creditNote ? 'Gutschrift' : 'Rechnung'
  const money = (cents: number) => euros(signed(cents, invoice.creditNote))
  // Asked about what the screen shows: once the invoice is another, so is the question.
  const asking = asked?.version === invoice.version ? asked.what : null
  const setAsking = (what: Asking | null) => {
    setProblem(null)
    setAsked(what === null ? null : { version: invoice.version, what })
  }
  const close = () => {
    setAsked(null)
  }
  // Refused, a dialog stays with what was typed into it, and says why.
  const closeOnYes = (made: boolean) => {
    if (made) {
      close()
    }
  }

  /**
   * One step of the invoice. Whatever comes of it, the invoice is read afresh:
   * after a lost answer it shows whether the step was made.
   */
  async function step(run: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setProblem(null)

    try {
      await run()

      return true
    } catch (error) {
      setProblem(sentenceOf(error))

      return false
    } finally {
      setBusy(false)
      incomingChanged(queries)
    }
  }

  return (
    <Screen>
      <PageHead
        title={`${kind} ${invoice.number}`}
        crumbs={[back]}
        phoneBack={back}
        badges={<StandOf invoice={invoice} />}
        sub={`${invoice.supplierName}, ${money(invoice.grossCents)}`}
        actions={
          <>
            {waits && mayWrite ? (
              <Button
                onClick={() => {
                  void navigate({ to: `/eingangsrechnungen/${invoice.id}/bearbeiten` })
                }}
              >
                Ändern
              </Button>
            ) : null}
            {waits && mayApprove ? (
              <>
                <Button
                  onClick={() => {
                    setAsking({ kind: 'reject' })
                  }}
                >
                  Ablehnen
                </Button>
                {mayPay ? (
                  <Button
                    onClick={() => {
                      setAsking({ kind: 'buy' })
                    }}
                  >
                    {invoice.creditNote
                      ? 'Freigeben und bar erhalten'
                      : 'Freigeben und bar bezahlen'}
                  </Button>
                ) : null}
                <Button
                  tone="primary"
                  icon={Check}
                  onClick={() => {
                    setAsking({ kind: 'approve' })
                  }}
                >
                  Freigeben und buchen
                </Button>
              </>
            ) : null}
            {invoice.state === 'approved' && mayApprove ? (
              <Button
                onClick={() => {
                  setAsking({ kind: 'cancel' })
                }}
              >
                Stornieren
              </Button>
            ) : null}
            {invoice.state === 'approved' && mayPay && (invoice.openCents ?? 0) > 0 ? (
              <Button
                tone="primary"
                onClick={() => {
                  setAsking({ kind: 'pay' })
                }}
              >
                {invoice.creditNote ? 'Eingang erfassen' : 'Zahlung erfassen'}
              </Button>
            ) : null}
          </>
        }
      />
      {problem === null || asking !== null ? null : (
        <p role="alert" className="m-0 text-body font-semibold text-conflict">
          {problem}
        </p>
      )}
      {invoice.missing.length === 0 ? null : (
        <NoteBox tone="waiting" icon={TriangleAlert}>
          {`Auf der Rechnung fehlt: ${invoice.missing.map((each) => invoiceParticularLabels[each]).join('; ')}. ` +
            withoutParticulars(invoice)}
        </NoteBox>
      )}
      {invoice.reason === null ? null : (
        <NoteBox tone="conflict" icon={TriangleAlert}>
          {`${invoice.state === 'cancelled' ? 'Storniert' : 'Abgelehnt'}: ${invoice.reason}`}
        </NoteBox>
      )}
      <Panel title="Angaben">
        <Facts>
          <Fact label="Rechnungsdatum">{date(invoice.issuedOn)}</Fact>
          {invoice.suppliedOn === null ? null : (
            <Fact label="Leistung">{date(invoice.suppliedOn)}</Fact>
          )}
          <Fact label="Eingegangen am">{date(invoice.receivedOn)}</Fact>
          <Fact label="Fällig am">
            {invoice.dueOn === null ? 'nicht angegeben' : date(invoice.dueOn)}
          </Fact>
          {invoice.discounts.length === 0 ? null : (
            <Fact label="Skonto">
              {invoice.discounts
                .map(
                  (each) =>
                    `${(each.hundredths / 100).toLocaleString('de-DE')} % bis ${date(each.until)}` +
                    (each.baseCents === null ? '' : ` auf ${euros(each.baseCents)}`),
                )
                .join(', ')}
            </Fact>
          )}
          <Fact label={invoice.receivedInvoiceId === null ? 'Datei' : 'E-Rechnung'}>
            {invoice.receivedInvoiceId !== null ? (
              <Link
                to="/e-rechnungen/$invoiceId"
                params={{ invoiceId: invoice.receivedInvoiceId }}
                className="text-copper-text underline underline-offset-2"
              >
                Ansehen
              </Link>
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                {invoice.fileName ?? 'noch keine'}
                {invoice.fileName === null ? null : (
                  <Button
                    size="small"
                    icon={Download}
                    onClick={() => {
                      const name = invoice.fileName ?? 'Rechnung'

                      incomingFileOf(invoice.id).then(
                        (file) => {
                          saveFile(file, name)
                        },
                        (error: unknown) => {
                          setProblem(sentenceOf(error))
                        },
                      )
                    }}
                  >
                    Herunterladen
                  </Button>
                )}
                {waits && mayWrite ? (
                  <>
                    <input
                      ref={chooser}
                      type="file"
                      accept=".pdf,image/*,application/pdf"
                      aria-label="Datei der Rechnung auswählen"
                      className="sr-only"
                      tabIndex={-1}
                      onChange={(event) => {
                        const file = event.target.files?.[0]

                        event.target.value = ''

                        if (file !== undefined) {
                          void step(() => attachIncomingFile(invoice.id, invoice.version, file))
                        }
                      }}
                    />
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={() => {
                        chooser.current?.click()
                      }}
                    >
                      {invoice.fileName === null ? 'Datei hinzufügen' : 'Ersetzen'}
                    </Button>
                  </>
                ) : null}
                {waits && mayWrite && !invoice.scanned ? (
                  <span className="basis-full text-[13px] leading-[1.4] text-ink-muted">
                    {uncheckedFiles}
                  </span>
                ) : null}
              </span>
            )}
          </Fact>
          <Fact label="Erfasst">
            {`${berlinMoment(invoice.createdAt)}, ${byAuthor(author(invoice.createdBy))}`}
          </Fact>
          {invoice.decidedAt === null ? null : (
            <Fact label={invoice.state === 'rejected' ? 'Abgelehnt' : 'Freigegeben'}>
              {`${berlinMoment(invoice.decidedAt)}, ${byAuthor(author(invoice.decidedBy))}`}
            </Fact>
          )}
        </Facts>
      </Panel>
      <Positions invoice={invoice} />
      <Payments
        invoice={invoice}
        mayCancel={mayPay && invoice.state === 'approved'}
        onCancel={(payment) => {
          setAsking({ kind: 'take back', payment })
        }}
      />
      <InquiryPanel subject="incoming_invoice" id={invoice.id} quiet={mayWrite} />
      <Confirm
        open={asking?.kind === 'approve'}
        title={`${kind} ${invoice.number} freigeben?`}
        confirm="Freigeben und buchen"
        tone="primary"
        busy={busy}
        onCancel={close}
        onConfirm={() => {
          void step(() => approveIncomingInvoice(invoice.id, invoice.version)).then(close)
        }}
      >
        Damit wird sie gebucht und steht unter „Zu zahlen“. Ändern lässt sie sich danach nicht mehr,
        nur stornieren.
      </Confirm>
      <Confirm
        open={asking?.kind === 'take back'}
        title="Zahlung stornieren?"
        confirm="Stornieren"
        busy={busy}
        onCancel={close}
        onConfirm={() => {
          if (asking?.kind === 'take back') {
            void step(() => cancelIncomingPayment(invoice.id, asking.payment.id)).then(close)
          }
        }}
      >
        Ihre Buchung wird mit einer Gegenbuchung aufgehoben, das Skonto mit ihr. Die Rechnung ist
        danach wieder offen.
      </Confirm>
      {asking?.kind === 'reject' || asking?.kind === 'cancel' ? (
        <ReasonDialog
          key={asking.kind}
          title={`${kind} ${invoice.number} ${asking.kind === 'reject' ? 'ablehnen' : 'stornieren'}`}
          text={
            asking.kind === 'reject'
              ? 'Sie wird nicht gebucht und nicht bezahlt. Kommt sie berichtigt noch einmal, lässt sie sich neu erfassen.'
              : 'Ihre Buchung wird mit einer Gegenbuchung aufgehoben. Kommt sie berichtigt noch einmal, lässt sie sich neu erfassen.'
          }
          confirm={asking.kind === 'reject' ? 'Ablehnen' : 'Stornieren'}
          refusal={problem}
          busy={busy}
          onClose={close}
          onGiven={(reason) => {
            const run = asking.kind === 'reject' ? rejectIncomingInvoice : cancelIncomingInvoice

            void step(() => run(invoice.id, invoice.version, reason)).then(closeOnYes)
          }}
        />
      ) : null}
      {asking?.kind === 'pay' || asking?.kind === 'buy' ? (
        <PayDialog
          key={asking.kind}
          invoice={invoice}
          approving={asking.kind === 'buy'}
          refusal={problem}
          busy={busy}
          onClose={close}
          onGiven={(payment) => {
            void step(() =>
              payIncomingInvoice(invoice.id, {
                ...payment,
                version: invoice.version,
                ...(asking.kind === 'buy' ? { approve: true as const } : {}),
              }),
            ).then((made) => {
              void queries.invalidateQueries({ queryKey: cashBookKey }).catch(() => undefined)
              closeOnYes(made)
            })
          }}
        />
      ) : null}
    </Screen>
  )
}

/** What follows from a particular that is missing, for the tax and for what to do. */
function withoutParticulars({ state, taxWithheld, positions }: IncomingInvoiceView): string {
  // That one is deducted with the notice of the customs office (#1473).
  const ofImports = positions.some(({ tax }) => tax === 'import')
    ? ' Die Einfuhrumsatzsteuer zählt trotzdem.'
    : ''

  if (taxWithheld && state === 'entered') {
    return `Ohne das erkennt das Finanzamt die Vorsteuer nicht an, deshalb bucht die Freigabe sie nicht. Besser vorher eine berichtigte Rechnung anfordern.${ofImports}`
  }

  return taxWithheld && state === 'approved'
    ? `Ohne das erkennt das Finanzamt die Vorsteuer nicht an, deshalb ist sie nicht gebucht. Kommt die berichtigte Rechnung, diese stornieren und neu erfassen. Eine Stornorechnung des Lieferanten dazu nicht als Gutschrift erfassen.${ofImports}`
    : 'Der Lieferant kann die Rechnung berichtigen.'
}

function Positions({ invoice }: { readonly invoice: IncomingInvoiceView }) {
  const rates = incomingRatesOn(incomingTaxDay(invoice))

  return (
    <TablePanel
      caption="Beträge"
      footer={
        <span className="numeric">
          {`${euros(invoice.netCents)} netto, ${euros(invoice.taxCents)} Steuer, ${euros(invoice.grossCents)} brutto`}
        </span>
      }
      cards={invoice.positions.map((position, index) => ({
        key: String(index),
        title: `Konto ${position.account}`,
        sub: `${incomingTaxLabel(position.tax, rates)}${position.jobDesignation === null ? '' : `, ${position.jobDesignation}`}`,
        // The tax on imports has no net amount: it is all there is.
        right: (
          <span className="numeric font-semibold">
            {euros(position.tax === 'import' ? position.taxCents : position.netCents)}
          </span>
        ),
      }))}
    >
      <thead>
        <tr>
          <Column className="w-[90px]">Konto</Column>
          <Column className="min-w-[140px]">Umsatzsteuer</Column>
          <Column numeric className="w-[120px]">
            Netto
          </Column>
          <Column numeric className="w-[110px]">
            Steuer
          </Column>
          <Column className="min-w-[160px]">Auftrag</Column>
        </tr>
      </thead>
      <tbody>
        {invoice.positions.map((position, index) => (
          <tr key={String(index)}>
            <Cell>{position.account}</Cell>
            <Cell>{incomingTaxLabel(position.tax, rates)}</Cell>
            <Cell numeric>{euros(position.netCents)}</Cell>
            <Cell numeric>{euros(position.taxCents)}</Cell>
            <Cell className="[overflow-wrap:anywhere]">
              {position.jobId === null ? (
                <span className="text-ink-faint">ohne</span>
              ) : (
                <JobLink id={position.jobId}>
                  {[position.jobNumber, position.jobDesignation]
                    .filter((each) => each !== null)
                    .join(' ') || 'Auftrag'}
                </JobLink>
              )}
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

function Payments({
  invoice,
  mayCancel,
  onCancel,
}: {
  readonly invoice: IncomingInvoiceView
  readonly mayCancel: boolean
  readonly onCancel: (payment: IncomingPaymentView) => void
}) {
  return (
    <Panel title="Zahlungen">
      {invoice.openCents === null ? null : (
        <Facts>
          <Fact label="Offen">
            <strong>{euros(signed(invoice.openCents, invoice.creditNote))}</strong>
          </Fact>
        </Facts>
      )}
      {invoice.payments.length === 0 ? (
        <p className="m-0 text-[13px] text-ink-muted">
          {invoice.state === 'entered'
            ? 'Zahlungen kommen nach der Freigabe.'
            : 'Auf diese Rechnung ist nichts gezahlt.'}
        </p>
      ) : (
        <ul className="m-0 mt-2 list-none p-0 text-[14px]" aria-label="Zahlungen">
          {invoice.payments.map((payment) => (
            <li
              key={payment.id}
              className="flex flex-wrap items-center gap-2 border-b border-row py-1.5 first:border-t last:border-b-0"
            >
              <span className="numeric min-w-0 grow">
                {`${date(payment.paidOn)}: ${euros(payment.amountCents)}`}
                {payment.discountCents === 0 ? null : ` mit ${euros(payment.discountCents)} Skonto`}
              </span>
              {payment.cancelledAt !== null ? (
                <span className="text-[13px] text-ink-faint">storniert</span>
              ) : payment.cashNumber !== null ? (
                // Its line is cancelled in the cash book, and the payment with it (#1324).
                <span className="text-[13px] text-ink-faint">
                  {`Bar, im `}
                  <Link to="/kassenbuch" className="text-copper-text underline underline-offset-2">
                    Kassenbuch
                  </Link>
                  {` Nr. ${String(payment.cashNumber)}`}
                </span>
              ) : mayCancel ? (
                <Button
                  size="small"
                  aria-label={`Zahlung vom ${date(payment.paidOn)} über ${euros(payment.amountCents)} stornieren`}
                  onClick={() => {
                    onCancel(payment)
                  }}
                >
                  Stornieren
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

/** Why the server refused what a dialog sent. */
function Refusal({ text }: { readonly text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="m-0 text-body font-semibold text-conflict">
      {text}
    </p>
  )
}

function ReasonDialog({
  title,
  text,
  confirm,
  refusal,
  busy,
  onClose,
  onGiven,
}: {
  readonly title: string
  readonly text: string
  readonly confirm: string
  readonly refusal: string | null
  readonly busy: boolean
  readonly onClose: () => void
  readonly onGiven: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<string | undefined>()

  return (
    <Dialog title={title} onClose={onClose} width={520}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()

          if (reason.trim() === '') {
            setProblem('Bitte einen Grund nennen.')
          } else if (!busy) {
            onGiven(reason.trim())
          }
        }}
      >
        <p className="m-0 text-[14px] leading-normal">{text}</p>
        <Field
          label="Grund"
          required
          starred
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value)
            setProblem(undefined)
          }}
          {...(problem === undefined ? {} : { problem })}
        />
        <Refusal text={refusal} />
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button type="submit" tone="danger" disabled={busy}>
            {confirm}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/**
 * Records what was paid, with the discount of the day it was paid on: a
 * transfer in time may be recorded days after it. A part of the invoice takes
 * its part of the discount along. Out of the cash it gets its line in the cash
 * book (#1324), and a purchase at a counter is let through in the same step.
 */
function PayDialog({
  invoice,
  approving,
  refusal,
  busy,
  onClose,
  onGiven,
}: {
  readonly invoice: IncomingInvoiceView
  readonly approving: boolean
  readonly refusal: string | null
  readonly busy: boolean
  readonly onClose: () => void
  readonly onGiven: (payment: {
    readonly from: 'bank' | 'cash'
    readonly paidOn: string
    readonly amountCents: number
    readonly discountCents: number
  }) => void
}) {
  // Nothing is paid on one that waits: all of it is open.
  const open = invoice.openCents ?? (approving ? invoice.grossCents : 0)
  const [from, setFrom] = useState<'bank' | 'cash'>(approving ? 'cash' : 'bank')
  const [taking, setTaking] = useState(true)
  const [typed, setTyped] = useState<string | null>(null)
  const [paidOn, setPaidOn] = useState<string>(() => today())
  const [problem, setProblem] = useState<string | null>(null)
  const offered =
    invoice.creditNote || paidOn === ''
      ? null
      : discountOnDay(invoice.discountSteps, paidOn as IsoDate)
  const discounted = {
    grossCents: invoice.grossCents,
    steps: invoice.discountSteps,
    payments: invoice.payments.filter((payment) => payment.cancelledAt === null),
  }
  const whole = offered === null ? 0 : discountWithin(discounted, paidOn as IsoDate, open)
  const paid = typed === null ? null : parseEuros(typed)
  const offeredCents =
    offered === null || paid === null || paid <= 0
      ? whole
      : Math.max(
          0,
          Math.min(whole, open - paid, discountBeside(discounted, paidOn as IsoDate, paid)),
        )
  // Nothing would be left to pay, and a payment is of some money.
  const covered = whole > 0 && whole === open
  const discountCents = taking && !covered ? offeredCents : 0
  const amount = typed ?? centsAsInput(open - discountCents)

  function submit(event: FormEvent) {
    event.preventDefault()

    const cents = parseEuros(amount)
    const found =
      cents === null || cents <= 0
        ? 'Der Betrag ist ein Betrag in Euro und Cent über null.'
        : cents + discountCents > open
          ? `So viel ist nicht offen. Offen ist noch ${euros(open)}.`
          : paidOn === ''
            ? 'Bitte eintragen, wann gezahlt wurde.'
            : paidOn > today()
              ? 'Der Tag darf nicht in der Zukunft liegen.'
              : null

    setProblem(found)

    if (found === null && cents !== null && !busy) {
      onGiven({ from, paidOn, amountCents: cents, discountCents })
    }
  }

  return (
    <Dialog
      title={
        approving
          ? invoice.creditNote
            ? 'Freigeben und bar erhalten'
            : 'Freigeben und bar bezahlen'
          : invoice.creditNote
            ? 'Eingang erfassen'
            : 'Zahlung erfassen'
      }
      onClose={onClose}
      width={520}
    >
      <form noValidate className="flex flex-col gap-3" onSubmit={submit}>
        <p className="m-0 text-[14px] leading-normal">
          {`${invoice.creditNote ? 'Gutschrift' : 'Rechnung'} ${invoice.number} von ${invoice.supplierName}, offen ${euros(open)}. ` +
            (approving
              ? 'Sie wird freigegeben und gebucht, und das Kassenbuch bekommt ihre Zeile.'
              : from === 'cash'
                ? 'Das Kassenbuch bekommt ihre Zeile.'
                : 'Gebucht wird über die Bank.')}
        </p>
        {approving ? null : (
          <SelectField
            label={invoice.creditNote ? 'Das Geld kam' : 'Bezahlt'}
            value={from}
            options={[
              { value: 'bank', label: invoice.creditNote ? 'auf die Bank' : 'über die Bank' },
              { value: 'cash', label: invoice.creditNote ? 'in die Kasse' : 'bar aus der Kasse' },
            ]}
            onChange={(value) => {
              setFrom(value as 'bank' | 'cash')
              setProblem(null)
            }}
          />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Betrag in Euro"
            required
            starred
            numeric
            inputMode="decimal"
            value={amount}
            onChange={(event) => {
              setTyped(event.target.value)
              setProblem(null)
            }}
          />
          <Field
            label={invoice.creditNote ? 'Eingegangen am' : 'Gezahlt am'}
            type="date"
            required
            starred
            min={invoice.issuedOn}
            max={today()}
            value={paidOn}
            onChange={(event) => {
              setPaidOn(event.target.value)
              setProblem(null)
            }}
          />
        </div>
        {covered ? (
          <p className="m-0 text-[13px] leading-normal text-ink-muted">
            Das Skonto, das noch zusteht, deckt den ganzen Rest. Damit es gebucht wird, bitte die
            frühere Zahlung stornieren und mit Skonto neu erfassen.
          </p>
        ) : null}
        {offered !== null && whole > 0 && !covered ? (
          <label className="flex items-start gap-2.5 text-[14px] leading-[1.4]">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-copper-solid"
              checked={taking}
              onChange={(event) => {
                setTaking(event.target.checked)
                setProblem(null)
              }}
            />
            <span>
              {`Skonto ${euros(offeredCents)} abgezogen`}
              <span className="block text-[13px] text-ink-muted">{`bis ${date(offered.lastDay)}`}</span>
            </span>
          </label>
        ) : null}
        <Refusal text={problem ?? refusal} />
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button type="submit" tone="primary" icon={Check} disabled={busy}>
            {approving
              ? 'Freigeben und buchen'
              : invoice.creditNote
                ? 'Eingang buchen'
                : 'Zahlung buchen'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
