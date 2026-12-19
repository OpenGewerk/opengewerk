import { Button, Panel } from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { type CustomerPayment, customerPayments } from '../../session/open-items.js'
import { ReversePaymentDialog } from './open-items.js'

/**
 * "Zahlungen" in the file of a customer (#1165), under "Offene Posten", as
 * the board "Kundenakte, Zahlungen" draws it: every payment of the customer,
 * newest first, also one set off or paid back in full that stands in no open
 * item, and one reversed, marked so. "Stornieren" asks what the open items
 * ask. Asked of the server under the key the open items renew after every
 * change of money.
 */
export function CustomerPaymentsCard({ customerId }: { readonly customerId: string }) {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  const payments = useQuery({
    queryKey: ['payments', 'customer', customerId],
    queryFn: () => customerPayments(customerId),
    enabled: mayRead,
  })
  const [reversing, setReversing] = useState<CustomerPayment | null>(null)

  if (!mayRead || payments.isPending) {
    return null
  }

  // An answer this card does not understand is no answer either.
  const answer: readonly CustomerPayment[] | undefined = payments.data

  if (!Array.isArray(answer)) {
    return (
      <Panel title="Zahlungen">
        <p className="text-[13px] leading-[1.45] text-ink-muted">
          Die Zahlungen stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
        </p>
      </Panel>
    )
  }

  return (
    <Panel title="Zahlungen">
      <div className="flex flex-col gap-[9px]">
        {answer.length === 0 ? (
          <p className="text-[13px] leading-[1.45] text-ink-muted">Noch keine Zahlung.</p>
        ) : (
          <ul className="text-[13px] text-ink">
            {answer.map((payment) => {
              const state = stateOf(payment)

              return (
                <li key={payment.paymentId} className="border-b border-row py-1.5">
                  <div className="flex items-baseline gap-2">
                    <span>{date(payment.receivedOn)}</span>
                    <span
                      className={`text-[12px] ${state === 'Guthaben' ? 'text-done' : 'text-ink-faint'}`}
                    >
                      {state}
                    </span>
                    <span className="grow" />
                    <span
                      className={`numeric whitespace-nowrap font-semibold ${state === 'Storniert' ? 'line-through' : ''}`}
                    >
                      {euros(payment.paymentCents)}
                    </span>
                  </div>
                  <div className="text-[12px] text-ink-faint">{whereItWent(payment)}</div>
                  {/* As in the open items: one a final invoice keeps is not offered for a
                      restricted customer, whose invoices the question would name (#1169). */}
                  {/* Cash is reversed in the cash book, with its line (#336). */}
                  {mayWrite &&
                  payment.reversedOn === null &&
                  (payment.account ?? 'bank') !== 'bank' ? (
                    <div className="mt-1 text-[12px] text-ink-faint">
                      Bar, im Kassenbuch zu stornieren
                    </div>
                  ) : null}
                  {mayWrite &&
                  payment.reversedOn === null &&
                  (payment.account ?? 'bank') === 'bank' &&
                  !(payment.restricted && payment.keptByFinal) ? (
                    <div className="mt-1">
                      <Button
                        size="small"
                        aria-label={`Zahlung vom ${date(payment.receivedOn)} über ${euros(payment.paymentCents)} stornieren`}
                        onClick={() => {
                          setReversing(payment)
                        }}
                      >
                        Stornieren
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
        <p className="text-[12px] leading-[1.5] text-ink-faint">
          Jede Zahlung des Kunden, auch erledigte. Ein Storno bucht sie mit allem zurück, was aus
          ihr gebucht ist. Nur wenn aus Bargeld schon etwas zurückgezahlt wurde, bleibt diese
          Rückzahlung beim Storno im Kassenbuch stehen und wird eine Forderung.
        </p>
      </div>
      {reversing ? (
        <ReversePaymentDialog
          payment={{
            id: reversing.paymentId,
            receivedOn: reversing.receivedOn,
            paymentCents: reversing.paymentCents,
            spread: reversing.spread,
            onHiddenInvoices: reversing.restricted && reversing.onInvoice,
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

/** Where a payment stands: reversed, still credit, or settled. */
function stateOf(payment: CustomerPayment): 'Storniert' | 'Guthaben' | 'Erledigt' {
  if (payment.reversedOn !== null) {
    return 'Storniert'
  }

  return payment.creditCents > 0 ? 'Guthaben' : 'Erledigt'
}

/** "RE-2026-0198 mit 1.250,00 €", "Ohne Rechnung, zurückgezahlt 120,00 €", and so on. */
export function whereItWent(payment: CustomerPayment): string {
  const { invoices, refundedCents, creditCents } = payment.spread
  const parts = [
    ...(invoices.length > 0
      ? invoices.map(
          (invoice) =>
            `${invoice.number ?? 'Rechnung ohne Nummer'} mit ${euros(invoice.amountCents)}`,
        )
      : [payment.restricted && payment.onInvoice ? 'Auf Rechnungen' : 'Ohne Rechnung']),
    ...(refundedCents > 0 ? [`zurückgezahlt ${euros(refundedCents)}`] : []),
    // A claim it covers (#1318) opens again with its reversal.
    ...((payment.spread.claimedCents ?? 0) > 0
      ? [`mit einer Forderung verrechnet ${euros(payment.spread.claimedCents ?? 0)}`]
      : []),
    ...(creditCents > 0 ? [`Guthaben ${euros(creditCents)}`] : []),
    ...(payment.reversedOn !== null ? [`storniert am ${date(payment.reversedOn)}`] : []),
    // The money left the bank, and the customer owes it (#1318).
    ...(payment.refundsKept === true ? ['die Rückzahlung blieb stehen'] : []),
  ]

  return parts.join(', ')
}
