import type { IncomingInvoiceState } from '@opengewerk/domain/incoming-invoice'
import { Button, cardLink, Cell, Column, Status, TablePanel } from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { useMay } from '../../app/queries.js'
import {
  incomingInvoices,
  incomingInvoicesKey,
  type IncomingInvoiceRow,
  paymentProposal,
  type ProposedPayment,
} from '../../session/incoming-invoices.js'
import { receivedInvoicesKey } from '../../session/received-invoices.js'
import { InvoiceViews, invoiceViewOf } from './invoice-views.js'
import { incomingInvoicesUnseen } from './received-invoices.js'

/**
 * What the business owes its suppliers (#338): the invoices by where they
 * stand, and what to pay first. Boards "Eingangsrechnungen, Kreditoren" and
 * "Eingangsrechnungen, zu zahlen" of the canvas.
 */

/** Everything that reads what is owed, read afresh after one step of an invoice. */
export function incomingChanged(queries: QueryClient): void {
  void queries.invalidateQueries({ queryKey: incomingInvoicesKey }).catch(() => undefined)
  void queries.invalidateQueries({ queryKey: ['journal'] }).catch(() => undefined)
  // An e-invoice says what it was entered as.
  void queries.invalidateQueries({ queryKey: receivedInvoicesKey }).catch(() => undefined)
}

/** A credit note gives money back: its amounts stand below nothing. */
export const signed = (cents: number, creditNote: boolean): number =>
  creditNote && cents !== 0 ? -cents : cents

export function IncomingInvoicesScreen() {
  const mayRead = useMay('incoming_invoice.read')
  const mayWrite = useMay('incoming_invoice.write')
  const navigate = useNavigate()
  const { stand } = useSearch({ strict: false }) as { readonly stand?: string }
  const view = invoiceViewOf(stand)

  return (
    <Screen>
      <PageHead
        title="Eingangsrechnungen"
        actions={
          mayWrite ? (
            <Button
              tone="primary"
              icon={Plus}
              onClick={() => {
                void navigate({ to: '/eingangsrechnungen/neu' })
              }}
            >
              Rechnung erfassen
            </Button>
          ) : null
        }
      />
      {!mayRead ? (
        <Empty>{incomingInvoicesUnseen}</Empty>
      ) : (
        <>
          <InvoiceViews current={view} />
          {view === 'proposal' ? (
            <Proposal />
          ) : (
            <Invoices key={view} state={view === 'all' ? null : 'entered'} />
          )}
        </>
      )}
    </Screen>
  )
}

function Loading({ list, children }: { readonly list: Asked; readonly children: ReactNode }) {
  if (list.isPending) {
    return <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
  }

  return list.isError ? (
    <Empty>
      Eingangsrechnungen stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
    </Empty>
  ) : (
    children
  )
}

interface Asked {
  readonly isPending: boolean
  readonly isError: boolean
}

/** Where an invoice stands, in the words and the colours of the board. */
export function StandOf({
  invoice,
}: {
  readonly invoice: Pick<IncomingInvoiceRow, 'state' | 'openCents' | 'overdue'>
}) {
  if (invoice.state !== 'approved') {
    const said: Readonly<Record<Exclude<IncomingInvoiceState, 'approved'>, ReactNode>> = {
      entered: <Status tone="waiting">Zu prüfen</Status>,
      rejected: <Status tone="conflict">Abgelehnt</Status>,
      cancelled: <Status tone="conflict">Storniert</Status>,
    }

    return said[invoice.state]
  }

  if (invoice.openCents === 0) {
    return <Status tone="done">Bezahlt</Status>
  }

  return invoice.overdue ? (
    <Status tone="conflict">Überfällig</Status>
  ) : (
    <Status tone="done">Freigegeben</Status>
  )
}

const named = (row: IncomingInvoiceRow) => `${row.number}${row.creditNote ? ', Gutschrift' : ''}`

function SupplierLink({
  row,
  className,
}: {
  readonly row: IncomingInvoiceRow
  readonly className: string
}) {
  return (
    <Link to="/eingangsrechnungen/$invoiceId" params={{ invoiceId: row.id }} className={className}>
      {row.supplierName}
    </Link>
  )
}

function SupplierCell({ row }: { readonly row: IncomingInvoiceRow }) {
  return (
    <Cell className="[overflow-wrap:anywhere]">
      <SupplierLink row={row} className="font-semibold text-inherit no-underline hover:underline" />
      <span className="mt-0.5 block text-[12px] text-ink-faint">{named(row)}</span>
    </Cell>
  )
}

const Without = () => <span className="text-ink-faint">ohne</span>

function Invoices({ state }: { readonly state: IncomingInvoiceState | null }) {
  const [page, setPage] = useState(0)
  const list = useQuery({
    queryKey: [...incomingInvoicesKey, 'list', state, page],
    queryFn: () => incomingInvoices(page, state),
  })
  const rows = list.data?.invoices ?? []
  const none =
    state === null ? 'Noch keine Eingangsrechnung erfasst.' : 'Keine Rechnung wartet auf Freigabe.'

  return (
    <Loading list={list}>
      <TablePanel
        caption="Eingangsrechnungen"
        note="Gebucht wird eine Rechnung mit der Freigabe. Danach lässt sie sich nur noch stornieren."
        footer={
          page > 0 || list.data?.more === true ? (
            <span className="flex items-center gap-2">
              <Button
                size="small"
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1)
                }}
              >
                Neuere
              </Button>
              <Button
                size="small"
                disabled={list.data?.more !== true}
                onClick={() => {
                  setPage(page + 1)
                }}
              >
                Ältere
              </Button>
              <span className="text-ink-faint">{`Seite ${String(page + 1)}`}</span>
            </span>
          ) : undefined
        }
        cards={rows.map((row) => ({
          key: row.id,
          title: <SupplierLink row={row} className={cardLink} />,
          sub: (
            <>
              {`${named(row)}, ${date(row.issuedOn)}`}
              <span className="mt-1 block">
                <StandOf invoice={row} />
              </span>
            </>
          ),
          right: (
            <span className="numeric font-semibold">
              {euros(signed(row.grossCents, row.creditNote))}
            </span>
          ),
        }))}
        cardsEmpty={<p className="m-0 text-[13px] text-ink-muted">{none}</p>}
      >
        <thead>
          <tr>
            <Column className="min-w-[180px]">Lieferant und Nummer</Column>
            <Column className="w-[110px]">Rechnung vom</Column>
            <Column className="w-[100px]">Fällig</Column>
            <Column numeric className="w-[110px]">
              Betrag
            </Column>
            <Column numeric className="w-[110px]">
              Offen
            </Column>
            <Column className="w-[140px]">Stand</Column>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <SupplierCell row={row} />
              <Cell>{date(row.issuedOn)}</Cell>
              <Cell>{row.dueOn === null ? <Without /> : date(row.dueOn)}</Cell>
              <Cell numeric className="font-semibold">
                {euros(signed(row.grossCents, row.creditNote))}
              </Cell>
              <Cell numeric>
                {row.openCents === null ? '' : euros(signed(row.openCents, row.creditNote))}
              </Cell>
              <Cell>
                <StandOf invoice={row} />
              </Cell>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <Cell colSpan={6} className="text-ink-muted">
                {none}
              </Cell>
            </tr>
          ) : null}
        </tbody>
      </TablePanel>
    </Loading>
  )
}

/** What a payment of the rest would be, with the discount that is still to be had. */
const toPay = (row: ProposedPayment) => signed(row.openCents - row.discountCents, row.creditNote)

function Proposal() {
  const list = useQuery({
    queryKey: [...incomingInvoicesKey, 'proposal'],
    queryFn: () => paymentProposal(),
  })
  const rows = list.data ?? []
  const none = 'Nichts ist zu zahlen.'
  const payBy = (row: ProposedPayment) =>
    row.payBy === null ? (
      <Without />
    ) : (
      <>
        {row.overdue ? (
          <span className="font-semibold text-conflict">
            {date(row.payBy)}
            <span className="block text-[12px] font-normal">überfällig</span>
          </span>
        ) : (
          date(row.payBy)
        )}
        {row.discountUntil === null ? null : (
          <span className="block text-[12px] text-ink-faint">
            {row.overdue
              ? `Skonto noch bis ${date(row.discountUntil)}`
              : `mit Skonto${row.dueOn === null ? '' : `, sonst ${date(row.dueOn)}`}`}
          </span>
        )}
      </>
    )

  return (
    <Loading list={list}>
      <TablePanel
        caption="Zu zahlen"
        note="Oben steht, was zuerst zu zahlen ist: der letzte Tag mit Skonto, sonst die Fälligkeit. Überwiesen wird bei der Bank; hier wird die Zahlung danach an der Rechnung erfasst."
        footer={
          rows.length === 0 ? undefined : (
            <span className="flex w-full justify-between gap-3">
              <span>Zu zahlen, mit Skonto</span>
              <strong className="numeric text-ink">
                {euros(rows.reduce((sum, row) => sum + toPay(row), 0))}
              </strong>
            </span>
          )
        }
        cards={rows.map((row) => ({
          key: row.id,
          title: <SupplierLink row={row} className={cardLink} />,
          sub: (
            <>
              {named(row)}
              <span className="mt-1 block">{payBy(row)}</span>
            </>
          ),
          right: <span className="numeric font-semibold">{euros(toPay(row))}</span>,
        }))}
        cardsEmpty={<p className="m-0 text-[13px] text-ink-muted">{none}</p>}
      >
        <thead>
          <tr>
            <Column className="min-w-[180px]">Lieferant und Nummer</Column>
            <Column className="w-[190px]">Zahlen bis</Column>
            <Column numeric className="w-[110px]">
              Offen
            </Column>
            <Column numeric className="w-[90px]">
              Skonto
            </Column>
            <Column numeric className="w-[110px]">
              Zu zahlen
            </Column>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <SupplierCell row={row} />
              <Cell>{payBy(row)}</Cell>
              <Cell numeric>{euros(signed(row.openCents, row.creditNote))}</Cell>
              <Cell numeric>{row.discountCents === 0 ? '' : euros(-row.discountCents)}</Cell>
              <Cell numeric className="font-semibold">
                {euros(toPay(row))}
              </Cell>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <Cell colSpan={5} className="text-ink-muted">
                {none}
              </Cell>
            </tr>
          ) : null}
        </tbody>
      </TablePanel>
    </Loading>
  )
}
