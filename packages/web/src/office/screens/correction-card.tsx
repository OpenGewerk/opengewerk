import type { RecordState } from '@opengewerk/domain'
import { Panel } from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { documentKindLabel, documentKindOf } from '../../app/labels.js'
import { useMay } from '../../app/queries.js'
import { paymentsOf } from '../../session/documents.js'
import { Fact, Facts } from '../layout.js'
import { useDocumentFigures } from './document-lines.js'

/**
 * What a Rechnungskorrektur does to the invoice it corrects (#330), beside it
 * as the boards "Rechnungskorrektur, Entwurf" and "festgeschrieben" have it:
 * the invoice, what it asked for, what came in, and what is open. On the
 * draft what is open now and after the correction, once issued what is open.
 *
 * What came in and what is open the server knows, as the card of payments at
 * the invoice does, and only to whoever may read payments; the invoice and
 * what it asked for stand there for everybody.
 */
export function CorrectionCard({
  invoice,
  correctionCents,
  issued,
}: {
  readonly invoice: RecordState
  /** What the correction lessens the invoice by, with its minus sign. */
  readonly correctionCents: number | null
  readonly issued: boolean
}) {
  const invoiceId = String(invoice['id'])
  const figures = useDocumentFigures(invoice)
  const mayRead = useMay('payment.read')
  const answer = useQuery({
    queryKey: ['payments', invoiceId],
    queryFn: () => paymentsOf(invoiceId),
    enabled: mayRead,
  })
  const kind = documentKindOf(invoice)
  const title =
    kind === 'final_invoice' && figures.deductions.length > 0
      ? 'Schlussrechnung'
      : documentKindLabel[kind]
  const number = typeof invoice['number'] === 'string' ? invoice['number'] : ''
  // Without the right, nothing of what an earlier person loaded.
  const paid = mayRead ? answer.data : undefined
  // What the invoice asks for after the corrections issued so far, less what
  // settled it; what goes beyond is the customer's credit, not a minus here.
  const open = paid ? Math.max(paid.billedCents - paid.receivedCents - paid.discountCents, 0) : null
  const after =
    open !== null && correctionCents !== null ? Math.max(open + correctionCents, 0) : null

  return (
    <Panel title="Korrigiert">
      <div className="flex flex-col gap-2.5">
        <Facts>
          <Fact label="Rechnung">
            <Link
              to={`/belege/${invoiceId}`}
              className="text-copper-text underline underline-offset-2"
            >
              {`${title} ${number}`}
            </Link>
          </Fact>
          <Fact label="vom">{date(invoice['documentDate'])}</Fact>
          {figures.billedCents === null ? null : (
            <Fact label="Gefordert">{euros(figures.billedCents)}</Fact>
          )}
          {paid ? <Fact label="Eingegangen">{euros(paid.receivedCents)}</Fact> : null}
          {paid?.takenOffBy ? (
            // A final invoice took it off: what is open there, not here.
            <Fact label="Abgezogen">{`von der Schlussrechnung ${paid.takenOffBy}`}</Fact>
          ) : open === null ? null : (
            <Fact label={issued ? 'Offen' : 'Offen jetzt'}>
              <span className={open > 0 ? 'font-bold text-waiting' : undefined}>{euros(open)}</span>
            </Fact>
          )}
          {!issued && after !== null && !paid?.takenOffBy ? (
            <Fact label="Nach der Korrektur">{euros(after)}</Fact>
          ) : null}
        </Facts>
        {mayRead && answer.isError ? (
          <p role="status" className="text-[13px] text-ink">
            Keine Verbindung: Was auf die Rechnung eingegangen und offen ist, weiß der Server.
          </p>
        ) : null}
        <p className="text-[12px] leading-[1.45] text-ink-muted">
          Die Rechnungskorrektur mindert den offenen Posten der Rechnung. Was über den offenen
          Betrag hinausgeht, wird Guthaben des Kunden und lässt sich unter „Offene Posten“
          zurückzahlen oder verrechnen.
        </p>
      </div>
    </Panel>
  )
}
