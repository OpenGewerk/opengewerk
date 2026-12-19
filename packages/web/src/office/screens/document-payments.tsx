import type { DeductionContent, DocumentKind, IsoDate } from '@opengewerk/domain'
import { paymentProblem } from '@opengewerk/domain'
import { Button, Field, Panel } from '@opengewerk/platform-web'
import { centsAsInput, date, euros, parseEuros, today } from '@opengewerk/platform-web/format'
import { RequestRefused, useRelated } from '@opengewerk/platform-web/sync'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'

import { useMay } from '../../app/queries.js'
import { answeredNo, unclearSentence, useMoneyRequest } from '../../app/money-request.js'
import { type InvoicePayment, paymentsOf, recordPayment } from '../../session/documents.js'
import { EarlierRequest } from '../earlier-request.js'
import { Fact, Facts } from '../layout.js'
import { StepText } from './document-frame.js'
import { paymentsChanged, ReversePaymentDialog } from './open-items.js'

/** What went wrong with a call about payments, in a sentence somebody can act on. */
function reasonOf(error: unknown): string {
  return error instanceof RequestRefused
    ? error.message
    : 'Keine Verbindung. Zahlungseingänge werden mit Verbindung erfasst, sie stehen auf dem Server.'
}

/** A payment sent before, by its amount and its day. */
function earlierPayment(payment: {
  readonly amountCents: number
  readonly receivedOn: IsoDate
}): string {
  return `Zahlung über ${euros(payment.amountCents)} vom ${date(payment.receivedOn)}`
}

/**
 * What came in on an issued invoice (#189), recorded by hand in the office
 * until the bank is matched (#333). What is more than the invoice asks for
 * becomes the customer's credit (#327), which the open items set off or pay
 * back.
 *
 * The final invoice takes off what came in on each progress invoice before
 * it, section 14 (5) UStG, and not what they billed. A payment is never
 * changed. A wrong one is reversed as a whole and recorded again; its
 * bookings stay in the journal with their reversals.
 *
 * Without a connection the card says so instead of showing nothing received:
 * the payments are on the server, and "nothing" would be a guess.
 */
export function PaymentsCard({
  documentId,
  number,
  kind,
}: {
  readonly documentId: string
  readonly number: string | null
  readonly kind: DocumentKind
}) {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  const queries = useQueryClient()
  const answer = useQuery({
    queryKey: ['payments', documentId],
    queryFn: () => paymentsOf(documentId),
    enabled: mayRead,
  })
  const [amount, setAmount] = useState('')
  const [receivedOn, setReceivedOn] = useState<string>(today())
  // Whether the customer took the cash discount the invoice offers (#329).
  const [discounted, setDiscounted] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)
  // Drawn per payment: one sent again after a lost answer is recorded once,
  // and a new one is drawn once it is recorded.
  const request = useMoneyRequest<Parameters<typeof recordPayment>[1]>(
    `payment ${documentId}`,
    emptied,
  )
  // What was sent when no answer came, sent again exactly so.
  const [unclear, setUnclear] = useState<Parameters<typeof recordPayment>[1] | null>(null)

  const [reversing, setReversing] = useState<InvoicePayment | null>(null)

  /** Ready for the next payment: the one before is recorded, or dealt with elsewhere. */
  function emptied() {
    setUnclear(null)
    setAmount('')
    setDiscounted(false)
    setTrouble(null)
  }

  function changed() {
    // The card itself, the open items, the list of documents, and what a
    // final invoice further down the chain will take off.
    paymentsChanged(queries)
  }

  const record = useMutation({
    mutationFn: (payment: Parameters<typeof recordPayment>[1]) =>
      recordPayment(documentId, payment),
    onMutate: (payment) => {
      request.sending(payment, {
        summary: `${earlierPayment(payment)}${number === null ? '' : `, Rechnung ${number}`}`,
        post: () => recordPayment(documentId, payment),
        changed,
      })
    },
    onSuccess: (_, payment) => {
      if (request.written(payment)) {
        emptied()
      }

      changed()
    },
    onError: (error, payment) => {
      const no = answeredNo(error)

      // Settled by another try meanwhile, there is nothing to say about this one.
      if (!request.failed(payment, error)) {
        setUnclear(null)
        setTrouble(null)
      } else if (no) {
        setUnclear(null)
        setTrouble(reasonOf(error))
      } else {
        // One of the card before stays what it is, see `EarlierRequest`.
        if (payment.key === request.key) {
          setUnclear(payment)
        }

        setTrouble(unclearSentence(error))
      }
    },
  })

  if (!mayRead || answer.isPending) {
    return null
  }

  // An answer this screen does not understand is no answer either.
  if (!answer.data || !Array.isArray(answer.data.payments)) {
    return (
      <Panel title="Zahlungseingänge">
        <p className="text-[13px] leading-[1.45] text-ink-muted">
          Die Zahlungseingänge stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
        </p>
      </Panel>
    )
  }

  const { payments, billedCents, receivedCents } = answer.data
  // A cash discount granted settles as the money does (#329); an answer from
  // a server before it names none.
  const discountCents = answer.data.discountCents ?? 0
  // Taken off by a final invoice, it is open no more: the final invoice asks
  // for the rest, and the server records and reverses nothing on it (#327).
  const takenOffBy = answer.data.takenOffBy ?? null
  const open = takenOffBy === null ? Math.max(billedCents - receivedCents - discountCents, 0) : 0
  // The cash discount the invoice offers on the day the money came in (#329),
  // as the server worked out its last day; null after it, or for none.
  const offered =
    answer.data.cashDiscount && receivedOn <= answer.data.cashDiscount.lastDay
      ? answer.data.cashDiscount
      : null
  const taking = discounted && offered !== null

  /** Somebody looked what became of the payment sent before. */
  function settle() {
    request.forget()
    setTrouble(null)
  }

  function submit(event: FormEvent) {
    event.preventDefault()

    if (unclear !== null) {
      record.mutate(unclear)

      return
    }

    const amountCents = parseEuros(amount)
    // With the discount ticked, what the payment leaves open is the discount,
    // and that is not more than the invoice offered; the server says the same.
    const discount = taking && amountCents !== null ? Math.max(open - amountCents, 0) : 0
    // More than is open is no mistake: the rest becomes the customer's credit (#327).
    const found =
      paymentProblem({ amountCents, receivedOn }, today() as IsoDate) ??
      (taking && discount > (offered?.amountCents ?? 0)
        ? `Die Rechnung bietet höchstens ${euros(offered?.amountCents ?? 0)} Skonto an. Mit Skonto zahlt der Kunde ${euros(open - (offered?.amountCents ?? 0))} oder mehr.`
        : null)

    setProblem(found)

    if (found === null && amountCents !== null) {
      record.mutate({
        amountCents,
        receivedOn: receivedOn as IsoDate,
        key: request.key,
        ...(discount > 0 ? { discountCents: discount } : {}),
      })
    }
  }

  return (
    <Panel title="Zahlungseingänge">
      <div className="flex flex-col gap-2.5">
        {kind === 'progress_invoice' ? (
          <p className="text-[13px] leading-[1.45] text-ink">
            Die Schlussrechnung zieht ab, was hier bis zu ihrem Festschreiben eingegangen ist, und
            nicht, was diese Abschlagsrechnung gestellt hat.
          </p>
        ) : null}
        <Facts>
          <Fact label="Gefordert">{euros(billedCents)}</Fact>
          <Fact label="Eingegangen">{euros(receivedCents)}</Fact>
          {discountCents > 0 ? <Fact label="Skonto">{euros(discountCents)}</Fact> : null}
          {takenOffBy === null ? (
            <Fact label="Offen">
              {open > 0 ? (
                <span className="font-bold text-waiting">{euros(open)}</span>
              ) : (
                euros(open)
              )}
            </Fact>
          ) : (
            <Fact label="Abgezogen">{`von der Schlussrechnung ${takenOffBy}`}</Fact>
          )}
        </Facts>
        {payments.length > 0 ? (
          <ul className="text-[13px] text-ink">
            {payments.map((payment) => (
              <li
                key={payment.allocationId}
                className="flex flex-wrap items-center gap-2.5 border-b border-row py-1.5 first:border-t"
              >
                <span className="numeric grow">
                  {`${date(payment.receivedOn)}: ${euros(payment.amountCents)}`}
                  {payment.fromCredit ? (
                    <span className="block text-[12px] text-ink-faint">
                      aus einem Guthaben verrechnet
                    </span>
                  ) : payment.paymentCents > payment.amountCents ? (
                    <span className="block text-[12px] text-ink-faint">
                      {`aus einer Zahlung über ${euros(payment.paymentCents)}`}
                    </span>
                  ) : null}
                  {(payment.releasedCents ?? 0) > 0 ? (
                    <span className="block text-[12px] text-ink-faint">
                      {`davon ${euros(payment.releasedCents ?? 0)} durch eine Rechnungskorrektur wieder Guthaben`}
                    </span>
                  ) : null}
                  {(payment.discountCents ?? 0) > 0 ? (
                    <span className="block text-[12px] text-ink-faint">
                      {`mit ${euros(payment.discountCents)} Skonto`}
                    </span>
                  ) : null}
                </span>
                {/* Cash is reversed in the cash book, with its line (#336). */}
                {mayWrite && takenOffBy === null && (payment.account ?? 'bank') !== 'bank' ? (
                  <span className="text-[12px] text-ink-faint">
                    Bar, im Kassenbuch zu stornieren
                  </span>
                ) : null}
                {mayWrite && takenOffBy === null && (payment.account ?? 'bank') === 'bank' ? (
                  <Button
                    size="small"
                    aria-label={`Zahlung vom ${date(payment.paymentReceivedOn)} über ${euros(payment.paymentCents)} stornieren`}
                    onClick={() => {
                      setReversing(payment)
                    }}
                  >
                    Stornieren
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] leading-[1.45] text-ink-muted">
            {kind === 'dunning_notice'
              ? 'Auf diese Mahnung ist nichts eingegangen.'
              : 'Auf diese Rechnung ist nichts eingegangen.'}
          </p>
        )}
        {mayWrite && request.earlier !== null && open > 0 ? (
          <EarlierRequest
            summary={request.earlier.booking.summary}
            problem={null}
            busy={record.isPending}
            onAgain={() => {
              if (request.earlier !== null) {
                record.mutate(request.earlier.body)
              }
            }}
            onNew={settle}
          />
        ) : mayWrite && request.earlier !== null ? (
          // Neither sent again here nor put aside: nothing is open on the invoice,
          // and arriving now the payment becomes credit, which this card does not
          // show. The list at the open items does both.
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 text-[14px]" role="status">
              {request.earlier.running
                ? `Eine Anfrage von vorhin ist noch unterwegs: ${request.earlier.booking.summary}.`
                : `Auf eine Anfrage von vorhin kam noch keine Antwort: ${request.earlier.booking.summary}.`}
            </p>
            {/* On its way for the first time it is in no list yet, only once its answer is lost. */}
            <p className="m-0 text-[13px] leading-normal text-ink-muted">
              {kind === 'dunning_notice' ? 'Auf der Mahnung' : 'Auf der Rechnung'} ist nichts mehr
              offen. Steht die Zahlung in der Liste oder als Guthaben unter{' '}
              <Link to="/offene-posten">Offene Posten</Link>, ist sie gebucht.{' '}
              {request.earlier.running
                ? 'Denselben Eingang bitte nicht neu erfassen. Bleibt die Antwort aus, lässt er sich dort noch einmal senden.'
                : 'Steht sie noch nirgends, kann sie noch ankommen: Denselben Eingang bitte nicht neu erfassen, sondern dort noch einmal senden.'}{' '}
              Ein weiterer Eingang wird dort eigens erfasst.
            </p>
          </div>
        ) : mayWrite && (open > 0 || unclear !== null) ? (
          <form className="flex flex-col gap-2.5" onSubmit={submit} noValidate>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Betrag in Euro"
                numeric
                inputMode="decimal"
                placeholder={centsAsInput(taking ? open - (offered?.amountCents ?? 0) : open)}
                disabled={unclear !== null || record.isPending}
                value={amount}
                {...(problem === null ? {} : { problem })}
                onChange={(event) => {
                  setAmount(event.target.value)
                  setProblem(null)
                }}
              />
              <Field
                label="Eingegangen am"
                type="date"
                max={today()}
                disabled={unclear !== null || record.isPending}
                value={receivedOn}
                onChange={(event) => {
                  setReceivedOn(event.target.value)
                  setProblem(null)
                }}
              />
            </div>
            {offered !== null ? (
              <label className="flex items-start gap-2 text-[14px]">
                <input
                  type="checkbox"
                  className="mt-[3px]"
                  checked={discounted}
                  disabled={unclear !== null || record.isPending}
                  onChange={(event) => {
                    setDiscounted(event.target.checked)
                    setProblem(null)
                  }}
                />
                <span>
                  {`Skonto ${euros(offered.amountCents)} abziehen`}
                  <span className="block text-[13px] text-ink-muted">
                    {`bis ${date(offered.lastDay)}`}
                  </span>
                </span>
              </label>
            ) : null}
            <Button type="submit" tone="primary" icon={Plus} wide disabled={record.isPending}>
              {record.isPending
                ? 'Einen Moment'
                : unclear === null
                  ? 'Eingang erfassen'
                  : 'Noch einmal senden'}
            </Button>
            <p className="text-[12px] leading-[1.4] text-ink-faint">
              Was über den offenen Betrag hinausgeht, wird Guthaben des Kunden.
            </p>
          </form>
        ) : null}
        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </div>
      {reversing ? (
        <ReversePaymentDialog
          payment={{
            id: reversing.id,
            receivedOn: reversing.paymentReceivedOn,
            paymentCents: reversing.paymentCents,
            spread: reversing.spread,
          }}
          onClose={() => {
            setReversing(null)
          }}
          onDone={() => {
            setReversing(null)
          }}
        />
      ) : null}
    </Panel>
  )
}

/**
 * What a progress invoice is confirmed with before the final invoice goes
 * out: its number and what came in on it, as one key. A payment recorded
 * after the box was ticked changes the key, and the box is empty again.
 */
export function confirmationKey(deduction: DeductionContent): string {
  // The discount granted on it too (#1254): one changed with the same amount
  // received empties the box as well.
  return `${deduction.number}:${String(deduction.received?.grossCents ?? 0)}:${String(deduction.discounted?.grossCents ?? 0)}`
}

/** What came in on a progress invoice, in the words of the PDF. */
function cameIn(deduction: DeductionContent): string {
  const billed = `gestellt ${euros(deduction.billed.grossCents)}`
  const received = deduction.received?.grossCents ?? 0
  const until = deduction.receivedOn === null ? '' : ` bis ${date(deduction.receivedOn)}`

  // The cash discount granted on it, which the final invoice takes off too
  // (#1226), named also where nothing came in any more: it is confirmed with it.
  const discount = deduction.discounted?.grossCents ?? 0
  const granted = discount === 0 ? '' : `, Skonto ${euros(discount)}`

  if (received === 0) {
    return `${billed}, nichts eingegangen${granted}`
  }

  return discount === 0 && received === deduction.billed.grossCents
    ? `${billed}, voll eingegangen${until}`
    : `${billed}, eingegangen ${euros(received)}${until}${granted}`
}

/**
 * The part of issuing a final invoice that is only there for one (#189): for
 * each progress invoice it takes off, what came in on it, and a box to say
 * that this is right. The final invoice takes off exactly that, so a payment
 * nobody recorded would be asked for again; ticking the boxes is where
 * somebody looks.
 */
export function PaymentConfirmation({
  deductions,
  confirmed,
  onChange,
}: {
  readonly deductions: readonly DeductionContent[]
  readonly confirmed: ReadonlySet<string>
  readonly onChange: (key: string, checked: boolean) => void
}) {
  return (
    <>
      <StepText muted>
        Die Schlussrechnung zieht je Abschlagsrechnung ab, was darauf eingegangen ist, und nicht,
        was sie gestellt hat (§ 14 Abs. 5 UStG). Bitte je Abschlagsrechnung bestätigen, dass der
        erfasste Eingang stimmt. Fehlt einer, zuerst an der Abschlagsrechnung erfassen.
      </StepText>
      <ul className="flex flex-col gap-1.5">
        {deductions.map((deduction) => (
          <ConfirmedDeduction
            key={deduction.number}
            deduction={deduction}
            checked={confirmed.has(confirmationKey(deduction))}
            onChange={(checked) => {
              onChange(confirmationKey(deduction), checked)
            }}
          />
        ))}
      </ul>
    </>
  )
}

function ConfirmedDeduction({
  deduction,
  checked,
  onChange,
}: {
  readonly deduction: DeductionContent
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  // The progress invoice is on this device like every document; the link
  // leads to where its payments are recorded.
  const [invoice] = useRelated('documents', 'number', deduction.number)

  return (
    <li className="flex flex-col gap-1.5">
      <label className="flex items-start gap-[9px] text-[14px] leading-[1.4]">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-copper-solid max-lg:size-5"
          checked={checked}
          onChange={(event) => {
            onChange(event.target.checked)
          }}
        />
        <span>
          {`Abschlagsrechnung ${deduction.number} vom ${date(deduction.documentDate)}: ${cameIn(deduction)}`}
        </span>
      </label>
      {invoice ? (
        <p className="ml-[25px] text-[13px] max-lg:ml-[29px]">
          <Link
            to={`/belege/${String(invoice['id'])}`}
            className="text-copper-text underline underline-offset-2"
          >
            {`Eingänge an der Abschlagsrechnung ${deduction.number}`}
          </Link>
        </p>
      ) : null}
    </li>
  )
}
