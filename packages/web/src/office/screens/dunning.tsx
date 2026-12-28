import {
  Button,
  Cell,
  Column,
  Dialog,
  DialogActions,
  Field,
  Panel,
  SelectField,
  TablePanel,
  useButtonLook,
} from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { Empty, FromBefore, missing, PageHead, Screen } from '@opengewerk/platform-web/office'
import { readAnew } from '@opengewerk/platform-web/session'
import { RequestRefused, useSync } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'

import { CustomerLink } from '../customer-link.js'
import { useMay } from '../../app/queries.js'
import {
  customerDunningMode,
  dunningProposals,
  type Held,
  holdFromDunning,
  type Proposal,
  setCustomerDunning,
  writeReminder,
} from '../../session/dunning.js'
import type { OpenInvoice } from '../../session/open-items.js'

const proposalsKey = ['dunning', 'proposals'] as const

const note =
  'Vorgeschlagen wird jede überfällige Rechnung, deren nächste Stufe dran ist. Im Verzug ist eine Rechnung ab der ersten Mahnung, ' +
  'sonst 30 Tage nach Fälligkeit und Zugang; erst dann laufen Zinsen. Gebühr, Zinsen und Pauschale stehen auf der Mahnung als eigene ' +
  'Forderung ohne Umsatzsteuer.'

function problemOf(error: unknown): string {
  return error instanceof RequestRefused && error.message
    ? error.message
    : 'Das ging gerade nicht. Bitte noch einmal versuchen.'
}

function invoiceLink(invoice: OpenInvoice) {
  return (
    <Link to={`/belege/${invoice.documentId}`} className="text-ink no-underline">
      {invoice.number ?? 'ohne Nummer'}
    </Link>
  )
}

function customerLink(invoice: OpenInvoice) {
  return <CustomerLink id={invoice.customerId} name={invoice.customerName} />
}

/** How far an invoice got, in the words of the board "Mahnwesen, Vorschlag". */
function soFar(proposal: Proposal): string {
  // A reminder written by itself that never went out: issued and booked, but
  // the customer has not seen it. The office sends it under the documents.
  const reached =
    proposal.reachedName === null
      ? 'noch nicht gemahnt'
      : proposal.lastUnsent || proposal.lastRemindedOn === null
        ? `${proposal.reachedName}, nicht verschickt`
        : `${proposal.reachedName} vom ${date(proposal.lastRemindedOn)}`

  return proposal.draftId === null ? reached : `${reached}, Entwurf liegt vor`
}

/**
 * The Mahnwesen of the office (#328), as the board "Mahnwesen, Vorschlag" has
 * it: the overdue invoices whose next level is due, each with what a reminder
 * would ask for on top, and apart from them the ones held back.
 */
export function DunningScreen() {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  const mayWriteDocuments = useMay('document.write')
  const mayReadDrafts = useMay('document.read')
  const maySettings = useMay('settings.read')
  const queries = useQueryClient()
  const navigate = useNavigate()
  const client = useSync()
  const proposals = useQuery({
    queryKey: proposalsKey,
    queryFn: () => dunningProposals(),
    enabled: mayRead,
  })
  const [holding, setHolding] = useState<OpenInvoice | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const data = mayRead ? proposals.data : undefined
  const settingsLook = useButtonLook()

  async function remind(invoice: OpenInvoice) {
    setBusy(invoice.documentId)
    setProblem(null)

    try {
      const { id } = await writeReminder([invoice.documentId])

      // Written on the server: the device gets it with the next pull. A pull
      // that fails does not undo the draft, so the draft is opened all the
      // same rather than offered to be written a second time.
      await client.synchronise().catch(() => undefined)
      void queries.invalidateQueries({ queryKey: proposalsKey })
      void navigate({ to: `/belege/${id}` })
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(null)
    }
  }

  async function release(held: Held) {
    setBusy(held.invoice.documentId)
    setProblem(null)

    try {
      await holdFromDunning(held.invoice.documentId, null)
      await queries.invalidateQueries({ queryKey: proposalsKey })
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(null)
    }
  }

  /** What can be done with a proposal, in its row and on its card. */
  const proposalActions = (proposal: Proposal) => (
    <span className="inline-flex gap-1.5">
      {mayWrite ? (
        <Button
          size="small"
          aria-label={`Rechnung ${proposal.invoice.number ?? ''} sperren`}
          disabled={busy !== null}
          onClick={() => {
            setHolding(proposal.invoice)
          }}
        >
          Sperren
        </Button>
      ) : null}
      {proposal.draftId !== null ? (
        mayReadDrafts ? (
          <Button
            size="small"
            aria-label={`Entwurf der Mahnung zur Rechnung ${proposal.invoice.number ?? ''} öffnen`}
            onClick={() => {
              void navigate({ to: `/belege/${proposal.draftId ?? ''}` })
            }}
          >
            Entwurf öffnen
          </Button>
        ) : null
      ) : mayWriteDocuments ? (
        <Button
          size="small"
          aria-label={`Mahnung zur Rechnung ${proposal.invoice.number ?? ''} anlegen`}
          disabled={busy !== null}
          onClick={() => {
            void remind(proposal.invoice)
          }}
        >
          Mahnung anlegen
        </Button>
      ) : null}
    </span>
  )

  /** What can be done with a held invoice, in its row and on its card. */
  const heldActions = (held: Held) =>
    mayWrite ? (
      <Button
        size="small"
        aria-label={`Mahnsperre der Rechnung ${held.invoice.number ?? ''} aufheben`}
        disabled={busy !== null}
        onClick={() => {
          void release(held)
        }}
      >
        Sperre aufheben
      </Button>
    ) : null

  return (
    <Screen>
      <PageHead
        title="Mahnwesen"
        count={
          data
            ? `${String(data.proposed.length)} ${data.proposed.length === 1 ? 'Vorschlag' : 'Vorschläge'}, ` +
              `${String(data.held.length)} gesperrt`
            : undefined
        }
        actions={
          maySettings ? (
            <Link to="/einstellungen/mahnwesen" className={settingsLook}>
              Mahnstufen
            </Link>
          ) : null
        }
      />
      {!mayRead ? <Empty>Das Mahnwesen sieht, wer Zahlungen sehen darf.</Empty> : null}
      {mayRead && proposals.isPending ? (
        <p className="text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && proposals.isError ? (
        <Empty>
          Das Mahnwesen steht auf dem Server und lässt sich ohne Verbindung nicht anzeigen.
        </Empty>
      ) : null}
      {problem ? (
        <p role="alert" className="text-[13px] font-semibold text-conflict">
          {problem}
        </p>
      ) : null}
      {data ? (
        <>
          {data.proposed.length === 0 ? (
            <Empty>Keine überfällige Rechnung ist für eine Mahnung dran.</Empty>
          ) : (
            <TablePanel
              caption="Vorschläge"
              note={note}
              cards={data.proposed.map((proposal) => ({
                key: proposal.invoice.documentId,
                title: invoiceLink(proposal.invoice),
                sub: (
                  <>
                    {proposal.invoice.customerName}
                    <span className="block">{`fällig ${date(proposal.invoice.dueOn ?? '')}, ${soFar(proposal)}`}</span>
                    <span className="block font-semibold">{proposal.level.name}</span>
                  </>
                ),
                right: (
                  <span className="numeric font-semibold text-conflict">
                    {euros(proposal.invoice.openCents)}
                    <span className="block text-[12px] font-normal text-ink-muted">
                      {proposal.claimCents === null
                        ? 'dazu noch nicht bekannt'
                        : `dazu ${euros(proposal.claimCents)}`}
                    </span>
                  </span>
                ),
                actions: proposalActions(proposal),
              }))}
            >
              <thead>
                <tr>
                  <Column className="w-[124px]">Rechnung</Column>
                  <Column className="w-[170px]">Kunde</Column>
                  <Column className="w-[86px]">Fällig</Column>
                  <Column numeric className="w-[86px]">
                    Offen
                  </Column>
                  <Column className="min-w-[200px]">Bisher</Column>
                  <Column className="w-[132px]">Vorschlag</Column>
                  <Column numeric className="w-[112px]">
                    Gebühr und Zinsen
                  </Column>
                  <Column className="w-[220px] text-right">
                    <span className="sr-only">Aktionen</span>
                  </Column>
                </tr>
              </thead>
              <tbody>
                {data.proposed.map((proposal) => (
                  <tr key={proposal.invoice.documentId}>
                    <Cell className="font-semibold">{invoiceLink(proposal.invoice)}</Cell>
                    <Cell>{customerLink(proposal.invoice)}</Cell>
                    <Cell className="font-semibold text-conflict">
                      {proposal.invoice.dueOn ? date(proposal.invoice.dueOn) : ''}
                    </Cell>
                    <Cell numeric className="font-semibold text-conflict">
                      {euros(proposal.invoice.openCents)}
                    </Cell>
                    <Cell className="text-[13px] text-ink-muted">{soFar(proposal)}</Cell>
                    <Cell className="font-semibold">{proposal.level.name}</Cell>
                    <Cell numeric>
                      {proposal.claimCents === null
                        ? 'noch nicht bekannt'
                        : euros(proposal.claimCents)}
                    </Cell>
                    <Cell className="text-right">{proposalActions(proposal)}</Cell>
                  </tr>
                ))}
              </tbody>
            </TablePanel>
          )}
          {data.held.length > 0 ? (
            <TablePanel
              title="Nicht vorgeschlagen"
              caption="Nicht vorgeschlagen"
              cards={data.held.map((held) => ({
                key: held.invoice.documentId,
                title: invoiceLink(held.invoice),
                sub: (
                  <>
                    {held.invoice.customerName}
                    <span className="block">{`Mahnsperre: ${held.reason}`}</span>
                  </>
                ),
                right: <span className="numeric">{euros(held.invoice.openCents)}</span>,
                actions: heldActions(held),
              }))}
            >
              <thead>
                <tr>
                  <Column className="w-[124px]">Rechnung</Column>
                  <Column className="w-[170px]">Kunde</Column>
                  <Column className="w-[86px]">Fällig</Column>
                  <Column numeric className="w-[86px]">
                    Offen
                  </Column>
                  <Column className="w-[130px]">Stand</Column>
                  <Column>Grund</Column>
                  <Column className="w-[150px] text-right">
                    <span className="sr-only">Aktionen</span>
                  </Column>
                </tr>
              </thead>
              <tbody>
                {data.held.map((held) => (
                  <tr key={held.invoice.documentId}>
                    <Cell className="font-semibold">{invoiceLink(held.invoice)}</Cell>
                    <Cell>{customerLink(held.invoice)}</Cell>
                    <Cell>{held.invoice.dueOn ? date(held.invoice.dueOn) : ''}</Cell>
                    <Cell numeric>{euros(held.invoice.openCents)}</Cell>
                    <Cell>Mahnsperre</Cell>
                    <Cell className="text-[13px] text-ink-muted">{held.reason}</Cell>
                    <Cell className="text-right">{heldActions(held)}</Cell>
                  </tr>
                ))}
              </tbody>
            </TablePanel>
          ) : null}
        </>
      ) : null}
      {holding ? (
        <HoldDialog
          invoice={holding}
          onClose={() => {
            setHolding(null)
          }}
          onDone={() => {
            setHolding(null)
            void queries.invalidateQueries({ queryKey: proposalsKey })
          }}
        />
      ) : null}
    </Screen>
  )
}

/** Holds an invoice back from dunning, with the reason the office gives. */
function HoldDialog({
  invoice,
  onClose,
  onDone,
}: {
  readonly invoice: OpenInvoice
  readonly onClose: () => void
  readonly onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(event: FormEvent) {
    event.preventDefault()

    if (reason.trim() === '') {
      setProblem('Eine Mahnsperre braucht einen Grund.')

      return
    }

    setBusy(true)

    try {
      await holdFromDunning(invoice.documentId, reason.trim())
      onDone()
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Mahnsperre"
      sub={invoice.number ?? undefined}
      // Not closed while the hold is saved: its answer closes it.
      onClose={() => {
        if (!busy) {
          onClose()
        }
      }}
      width={520}
    >
      <form onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
        <Field
          label="Grund"
          name="reason"
          value={reason}
          maxLength={300}
          onChange={(event) => {
            setReason(event.target.value)
          }}
          {...(problem ? { problem } : {})}
          hint="Etwa eine Reklamation. Die Rechnung erscheint in keinem Vorschlag, bis die Sperre aufgehoben ist."
        />
        <DialogActions>
          <Button tone="primary" type="submit" disabled={busy}>
            Sperren
          </Button>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}

/** What each way of dunning a customer means, under the choice. */
const hintOf = {
  proposed: 'Seine überfälligen Rechnungen erscheinen im Mahnwesen, das Büro legt die Mahnung an.',
  automatic:
    'OpenGewerk schreibt jede fällige Mahnung selbst fest und schickt sie per E-Mail an seine Adresse.',
  none: 'Seine Rechnungen erscheinen in keinem Vorschlag des Mahnwesens.',
} as const

/**
 * Whether the invoices of a customer are proposed for dunning (#328), in his
 * file under his payments. Saved as soon as it is chosen.
 */
export function CustomerDunningCard({ customerId }: { readonly customerId: string }) {
  const mayRead = useMay('payment.read')
  const mayWrite = useMay('payment.write')
  // Automatically the server issues his reminders, as whoever may issue.
  const mayIssue = useMay('document.issue')
  const queries = useQueryClient()
  const key = ['dunning', 'customer', customerId] as const
  const mode = useQuery({
    queryKey: key,
    queryFn: () => customerDunningMode(customerId),
    enabled: mayRead,
  })
  const [problem, setProblem] = useState<string | null>(null)
  // Held while a choice is saved, so that two choices never cross on the way.
  const [saving, setSaving] = useState(false)

  // A failed reading says so instead of leaving the card out (#1262).
  if (mayRead && missing(mode)) {
    return (
      <Panel title="Mahnwesen">
        <p role="alert" className="text-[13px] text-ink-muted">
          {mode.error instanceof RequestRefused && mode.error.message
            ? mode.error.message
            : 'Wie dieser Kunde gemahnt wird, steht auf dem Server und lässt sich ohne Verbindung nicht anzeigen.'}
        </p>
      </Panel>
    )
  }

  if (mode.data === undefined) {
    return null
  }

  return (
    <Panel title="Mahnwesen">
      <FromBefore asked={mode} locked={mayWrite} />
      <SelectField
        label="Mahnen"
        value={mode.data.mode}
        disabled={!mayWrite || saving || mode.isError}
        options={[
          { value: 'proposed', label: 'Vorschlagen' },
          ...(mayIssue || mode.data.mode === 'automatic'
            ? [{ value: 'automatic', label: 'Automatisch' }]
            : []),
          { value: 'none', label: 'Nicht mahnen' },
        ]}
        onChange={(value) => {
          setProblem(null)
          setSaving(true)
          setCustomerDunning(
            customerId,
            value === 'none' || value === 'automatic' ? value : 'proposed',
          )
            // Until it is read, the choice before it would stand there as the one that holds.
            .then(() => readAnew(queries, key))
            .catch((error: unknown) => {
              setProblem(problemOf(error))
            })
            .finally(() => {
              setSaving(false)
            })
        }}
        {...(problem ? { problem } : {})}
        hint={hintOf[mode.data.mode]}
      />
    </Panel>
  )
}
