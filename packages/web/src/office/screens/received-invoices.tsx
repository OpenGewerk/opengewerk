import { type ReceivedInvoice } from '@opengewerk/domain/received-invoice'
import { isCreditNote } from '@opengewerk/domain/received-invoice'
import { Button, cardLink, Cell, Column, Status, TablePanel } from '@opengewerk/platform-web'
import { date } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { accountTurn, RequestRefused, stillTurn } from '@opengewerk/platform-web/sync'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus, TriangleAlert } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { uncheckedFiles } from '../../app/unchecked-files.js'
import {
  receivedInvoices,
  receivedInvoicesKey,
  type ReceivedInvoiceRow,
  takeInvoiceIn,
} from '../../session/received-invoices.js'
import { InvoiceViews } from './invoice-views.js'

/**
 * The e-invoices a business received (#337): the list, with the way to take
 * files in. Board "Eingangsrechnungen" of the canvas.
 */

const intro =
  'E-Rechnungen von Lieferanten und Dienstleistern: XRechnung als XML und ZUGFeRD als PDF. Jede Datei wird ' +
  'aufbewahrt, wie sie kam, und beim Aufnehmen geprüft.'

export const incomingInvoicesUnseen = 'Eingangsrechnungen sieht, wer sie ansehen darf.'

const figures = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** An amount in the currency of the invoice, which need not be the euro. */
export function invoiceMoney(cents: number | null, currency: string | null): string {
  if (cents === null) {
    return 'nicht angegeben'
  }

  return `${figures.format(cents / 100)} ${currency === null || currency === 'EUR' ? '€' : currency}`
}

/** What an invoice asks for, below nothing where it gives money back. */
export function askedFor(cents: number | null, type: string | null): number | null {
  return cents === null || cents === 0 || !isCreditNote({ type }) ? cents : -cents
}

export function invoiceKind(type: ReceivedInvoice['type']): 'Gutschrift' | 'Rechnung' {
  return isCreditNote({ type }) ? 'Gutschrift' : 'Rechnung'
}

export function sentenceOf(error: unknown): string {
  return error instanceof RequestRefused
    ? error.message
    : 'Das geht nur mit einer Verbindung zum Server.'
}

export function Found({ count }: { readonly count: number }) {
  return count === 0 ? (
    <Status tone="done">Ohne Befund</Status>
  ) : (
    <Status tone="waiting">{count === 1 ? '1 Befund' : `${String(count)} Befunde`}</Status>
  )
}

/** What became of a file that is not a new row in the list. */
interface Told {
  readonly key: string
  readonly name: string
  /** The invoice there already, or null for a file that was refused. */
  readonly id: string | null
  readonly refused: string
}

export function ReceivedInvoiceList() {
  const mayRead = useMay('incoming_invoice.read')
  const mayWrite = useMay('incoming_invoice.write')
  const queries = useQueryClient()
  const chooser = useRef<HTMLInputElement>(null)
  const [page, setPage] = useState(0)
  const [taking, setTaking] = useState<string | null>(null)
  const [told, setTold] = useState<readonly Told[]>([])
  const list = useQuery({
    queryKey: [...receivedInvoicesKey, 'list', page],
    queryFn: () => receivedInvoices(page),
    enabled: mayRead,
  })
  const data = mayRead ? list.data : undefined

  /** One after the other: the server reads and scans each before it answers. */
  async function takeIn(files: readonly File[]): Promise<void> {
    const tell = (each: Told) => {
      setTold((before) => [...before, each])
    }

    setTold([])

    const turn = accountTurn()

    for (const [index, file] of files.entries()) {
      const key = `${String(index)} ${file.name}`

      setTaking(
        files.length === 1
          ? `„${file.name}“ wird geprüft.`
          : `„${file.name}“ wird geprüft, ${String(index + 1)} von ${String(files.length)}.`,
      )

      try {
        const { id, already } = await takeInvoiceIn(file)

        if (already) {
          tell({ key, name: file.name, id, refused: '' })
        }
      } catch (error) {
        if (stillTurn(turn)) {
          tell({ key, name: file.name, id: null, refused: sentenceOf(error) })
        }
      }

      // Another tenant or another account since: the files after it belong to the one before.
      if (!stillTurn(turn)) {
        setTaking(null)
        setTold([])

        return
      }
    }

    setTaking(null)
    setPage(0)
    await queries.invalidateQueries({ queryKey: receivedInvoicesKey })
  }

  return (
    <Screen>
      <PageHead
        title="Eingangsrechnungen"
        actions={
          mayWrite ? (
            <>
              <input
                ref={chooser}
                type="file"
                multiple
                accept=".xml,.pdf,application/xml,text/xml,application/pdf"
                aria-label="E-Rechnungen auswählen"
                className="sr-only"
                tabIndex={-1}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]

                  // So that the same file can be chosen again after a refusal.
                  event.target.value = ''

                  if (files.length > 0) {
                    void takeIn(files)
                  }
                }}
              />
              <Button
                tone="primary"
                icon={Plus}
                disabled={taking !== null}
                onClick={() => {
                  chooser.current?.click()
                }}
              >
                E-Rechnung aufnehmen
              </Button>
            </>
          ) : null
        }
      />
      {!mayRead ? <Empty>{incomingInvoicesUnseen}</Empty> : <InvoiceViews current="files" />}
      {mayWrite && data?.scanned === false ? (
        <p className="m-0 text-[13px] leading-[1.4] text-ink-muted">{uncheckedFiles}</p>
      ) : null}
      {taking === null ? null : (
        <p role="status" className="m-0 text-[13px] text-ink-muted">
          {taking}
        </p>
      )}
      <div role="alert" className="flex flex-col gap-2 empty:hidden">
        {told.map((each) =>
          each.id === null ? (
            <NoteBox key={each.key} tone="conflict" icon={TriangleAlert}>
              {`„${each.name}“ ist nicht aufgenommen: ${each.refused}`}
            </NoteBox>
          ) : (
            <NoteBox key={each.key} tone="waiting" action={<ToInvoice id={each.id} />}>
              {`„${each.name}“ liegt schon vor.`}
            </NoteBox>
          ),
        )}
      </div>
      {mayRead && list.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : null}
      {mayRead && list.isError ? (
        <Empty>
          Eingangsrechnungen stehen auf dem Server und lassen sich ohne Verbindung nicht anzeigen.
        </Empty>
      ) : null}
      {data ? (
        <InvoicesTable
          rows={data.invoices}
          footer={
            page > 0 || data.more ? (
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
                  disabled={!data.more}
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
        />
      ) : null}
    </Screen>
  )
}

/** The way to another invoice, at the right of a note about it. */
export function ToInvoice({ id }: { readonly id: string }) {
  return (
    <Link
      to="/e-rechnungen/$invoiceId"
      params={{ invoiceId: id }}
      className="inline-flex items-center text-copper-text underline underline-offset-2 max-lg:min-h-10"
    >
      Ansehen
    </Link>
  )
}

function Without() {
  return <span className="text-ink-faint">ohne</span>
}

function InvoicesTable({
  rows,
  footer,
}: {
  readonly rows: readonly ReceivedInvoiceRow[]
  readonly footer: ReactNode
}) {
  const none = 'Noch keine E-Rechnung aufgenommen.'
  const seller = (row: ReceivedInvoiceRow, className: string) => (
    <Link to="/e-rechnungen/$invoiceId" params={{ invoiceId: row.id }} className={className}>
      {row.sellerName ?? 'Ohne Namen'}
    </Link>
  )
  const amount = (row: ReceivedInvoiceRow) =>
    invoiceMoney(askedFor(row.grossCents, row.type), row.currency)

  return (
    <TablePanel
      caption="Empfangene E-Rechnungen"
      note={intro}
      footer={footer}
      cards={rows.map((row) => ({
        key: row.id,
        title: seller(row, cardLink),
        sub: (
          <>
            {`${row.number ?? 'ohne Nummer'}, ${row.issuedOn === null ? 'ohne Datum' : date(row.issuedOn)}`}
            <span className="mt-1 block">
              <Found count={row.findingCount} />
            </span>
          </>
        ),
        right: <span className="numeric font-semibold">{amount(row)}</span>,
      }))}
      cardsEmpty={<p className="m-0 text-[13px] text-ink-muted">{none}</p>}
    >
      <thead>
        <tr>
          <Column className="w-[90px]">Empfangen</Column>
          <Column className="min-w-[160px]">Rechnungssteller</Column>
          <Column className="w-[170px]">Nummer</Column>
          <Column className="w-[86px]">Datum</Column>
          <Column className="w-[86px]">Fällig</Column>
          <Column numeric className="w-[96px]">
            Betrag
          </Column>
          <Column className="w-[120px]">Prüfung</Column>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <Cell>{berlinMoment(row.receivedAt).slice(0, 10)}</Cell>
            <Cell className="font-semibold [overflow-wrap:anywhere]">
              {seller(row, 'text-inherit no-underline hover:underline')}
            </Cell>
            <Cell className="[overflow-wrap:anywhere]">
              {row.number ?? <Without />}
              <span className="mt-0.5 block text-[12px] text-ink-faint">
                {`${invoiceKind(row.type)}, ${row.container === 'pdf' ? 'ZUGFeRD' : 'XML'}`}
              </span>
            </Cell>
            <Cell>{row.issuedOn === null ? <Without /> : date(row.issuedOn)}</Cell>
            <Cell>{row.dueOn === null ? <Without /> : date(row.dueOn)}</Cell>
            <Cell numeric className="font-semibold">
              {amount(row)}
            </Cell>
            <Cell>
              <Found count={row.findingCount} />
            </Cell>
          </tr>
        ))}
        {rows.length === 0 ? (
          <tr>
            <Cell colSpan={7} className="text-ink-muted">
              {none}
            </Cell>
          </tr>
        ) : null}
      </tbody>
    </TablePanel>
  )
}
