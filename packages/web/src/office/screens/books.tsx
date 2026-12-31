import { documentKindLabel } from '@opengewerk/domain'
import { Button, cardLink, Cell, Column, Panel, TablePanel } from '@opengewerk/platform-web'
import { date, euros } from '@opengewerk/platform-web/format'
import { FromBefore, missing, Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { Download, FileText } from 'lucide-react'
import { useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  accessLog,
  type AccessEntry,
  accessLogKey,
  type BookDocument,
  bookDocument,
  bookDocuments,
  bookFile,
  booksKey,
} from '../../session/books.js'
import { Fact, Facts } from '../layout.js'
import { InquiryPanel } from './inquiries.js'

/**
 * The issued invoices for the tax adviser (#326), where the office has its
 * documents: read from the server each time, so that nothing of the business
 * stays on the computer of the firm. And for the owner, what was shown to
 * them.
 */

const restrictedCustomer = 'Kunde gesperrt'
const unseen = 'Belege der Buchhaltung sieht, wer das Journal lesen darf.'
const back = { to: '/belege', label: 'Belege' }
/** On a page behind the last one, whose rows went meanwhile. */
const noneOlder = 'Ältere gibt es nicht mehr.'

/** "Älter" and "Neuer" under a list the server hands out page by page. */
function Pages({
  page,
  more,
  onPage,
}: {
  readonly page: number
  readonly more: boolean
  readonly onPage: (page: number) => void
}) {
  return page === 0 && !more ? null : (
    <div className="flex gap-2">
      <Button
        size="small"
        disabled={page === 0}
        onClick={() => {
          onPage(page - 1)
        }}
      >
        Neuer
      </Button>
      <Button
        size="small"
        disabled={!more}
        onClick={() => {
          onPage(page + 1)
        }}
      >
        Älter
      </Button>
    </div>
  )
}

export function BookDocumentsScreen() {
  const mayRead = useMay('journal.read')
  const [page, setPage] = useState(0)
  const asked = useQuery({
    queryKey: [...booksKey, 'list', page],
    queryFn: () => bookDocuments(page),
    enabled: mayRead,
  })
  const open = (count: number) => (count === 0 ? '' : `${String(count)} offen`)
  const whose = (each: BookDocument) => (each.restricted ? restrictedCustomer : each.recipient)

  return (
    <Screen>
      <PageHead title="Belege" sub="Die ausgestellten Rechnungen, wie sie hinausgegangen sind" />
      {!mayRead ? (
        <Empty>{unseen}</Empty>
      ) : asked.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : asked.isError ? (
        <>
          <Empty>{sentenceOf(asked.error)}</Empty>
          <Pages page={page} more={false} onPage={setPage} />
        </>
      ) : asked.data.documents.length === 0 ? (
        <>
          <Empty>{page === 0 ? 'Es ist noch keine Rechnung ausgestellt.' : noneOlder}</Empty>
          <Pages page={page} more={false} onPage={setPage} />
        </>
      ) : (
        <>
          <TablePanel
            caption="Ausgestellte Rechnungen"
            cards={asked.data.documents.map((each) => ({
              key: each.id,
              title: (
                <Link to={`/belege/${each.id}`} className={cardLink}>
                  {each.number}
                </Link>
              ),
              sub: [
                `${documentKindLabel[each.kind]}, ${whose(each)}`,
                date(each.documentDate),
                ...(each.inquiries === 0 ? [] : [`Rückfragen: ${open(each.inquiries)}`]),
              ].join(' · '),
              right: euros(each.grossCents),
            }))}
          >
            <thead>
              <tr>
                <Column>Nummer</Column>
                <Column>Art</Column>
                <Column>Empfänger</Column>
                <Column>Datum</Column>
                <Column>Rückfragen</Column>
                <Column numeric>Brutto</Column>
              </tr>
            </thead>
            <tbody>
              {asked.data.documents.map((each) => (
                <tr key={each.id}>
                  <Cell>
                    <Link
                      to={`/belege/${each.id}`}
                      className="text-copper-text underline underline-offset-2"
                    >
                      {each.number}
                    </Link>
                  </Cell>
                  <Cell>{documentKindLabel[each.kind]}</Cell>
                  <Cell>{whose(each)}</Cell>
                  <Cell>{date(each.documentDate)}</Cell>
                  <Cell>{open(each.inquiries)}</Cell>
                  <Cell numeric>{euros(each.grossCents)}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
          <Pages page={page} more={asked.data.more} onPage={setPage} />
        </>
      )}
    </Screen>
  )
}

export function BookDocumentScreen() {
  const { documentId = '' } = useParams({ strict: false }) as { readonly documentId?: string }
  const mayRead = useMay('journal.read')
  const [problem, setProblem] = useState<string | null>(null)
  const asked = useQuery({
    queryKey: [...booksKey, 'one', documentId],
    queryFn: () => bookDocument(documentId),
    enabled: mayRead,
  })
  const save = (kind: 'pdf' | 'xrechnung') => {
    setProblem(null)
    bookFile(documentId, kind).then(
      (file) => {
        saveFile(file, kind === 'pdf' ? 'Beleg.pdf' : 'Beleg.xml')
      },
      (error: unknown) => {
        setProblem(sentenceOf(error))
      },
    )
  }

  if (!mayRead || asked.data === undefined || missing(asked)) {
    return (
      <Screen>
        <PageHead title="Beleg" crumbs={[back]} phoneBack={back} />
        {!mayRead ? (
          <Empty>{unseen}</Empty>
        ) : asked.isError ? (
          <Empty>{sentenceOf(asked.error)}</Empty>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )}
      </Screen>
    )
  }

  const { kind, number, documentDate, grossCents, restricted } = asked.data
  const recipient = restricted ? restrictedCustomer : asked.data.recipient

  return (
    <Screen>
      <PageHead
        title={`${documentKindLabel[kind]} ${number}`}
        crumbs={[back]}
        phoneBack={back}
        sub={recipient}
        actions={
          restricted ? null : (
            <>
              <Button
                icon={Download}
                onClick={() => {
                  save('xrechnung')
                }}
              >
                E-Rechnung
              </Button>
              <Button
                tone="primary"
                icon={FileText}
                onClick={() => {
                  save('pdf')
                }}
              >
                PDF
              </Button>
            </>
          )
        }
      />
      <FromBefore asked={asked} />
      {problem === null ? null : (
        <p role="alert" className="m-0 text-body font-semibold text-conflict">
          {problem}
        </p>
      )}
      <Panel title="Angaben">
        <Facts>
          <Fact label="Datum">{date(documentDate)}</Fact>
          <Fact label="Empfänger">{recipient}</Fact>
          <Fact label="Brutto">{euros(grossCents)}</Fact>
        </Facts>
      </Panel>
      {restricted ? (
        <Empty>
          Der Kunde ist nach einer Löschanfrage gesperrt. Der Beleg wird aufbewahrt und nicht mehr
          gezeigt.
        </Empty>
      ) : (
        <InquiryPanel key={documentId} subject="document" id={documentId} />
      )}
    </Screen>
  )
}

/** What somebody looked at, by the first part of the address they asked. */
const places: Readonly<Record<string, string>> = {
  accounts: 'Konten',
  balances: 'Salden',
  bank: 'Bank',
  books: 'Belege',
  'cash-book': 'Kassenbuch',
  documents: 'Zahlungen einer Rechnung',
  dunning: 'Mahnwesen',
  'income-statements': 'EÜR',
  'incoming-invoices': 'Eingangsrechnungen',
  inquiries: 'Rückfragen',
  journal: 'Journal',
  'access-log': 'Zugriffsprotokoll',
  'mailbox-files': 'Dateien aus dem Rechnungspostfach',
  'monthly-analyses': 'BWA',
  // What the hub of a tax firm asks for has names of its own (#352).
  document: 'Belege',
  'open-items': 'Offene Posten',
  periods: 'Monate und Voranmeldung',
  payments: 'Zahlungen und offene Posten',
  'tax-audit-data': 'Prüfungsdaten',
  'received-invoices': 'E-Rechnungen von Lieferanten',
  'vat-returns': 'Umsatzsteuer',
}

/** The page of the office the record stands on, where it has one. */
function pageOf({ resourceType, resourceId }: AccessEntry): string | null {
  if (resourceId === null) {
    return null
  }

  switch (resourceType) {
    case 'books':
    case 'documents':
      return `/belege/${resourceId}`
    case 'incoming-invoices':
      return `/eingangsrechnungen/${resourceId}`
    case 'received-invoices':
      return `/e-rechnungen/${resourceId}`
    default:
      return null
  }
}

export function AccessLogScreen() {
  const mayRead = useMay('audit.read')
  const [page, setPage] = useState(0)
  const asked = useQuery({
    queryKey: [...accessLogKey, page],
    queryFn: () => accessLog(page),
    enabled: mayRead,
  })
  const settings = { to: '/einstellungen', label: 'Einstellungen' }
  const what = (entry: AccessEntry) => {
    const name = places[entry.resourceType] ?? entry.resourceType
    const to = pageOf(entry)

    return to === null ? (
      name
    ) : (
      <Link to={to} className="text-copper-text underline underline-offset-2">
        {`${name}, ein Beleg`}
      </Link>
    )
  }
  // A question or an answer is what the role writes; everything else it reads.
  const result = (entry: AccessEntry) =>
    entry.statusCode === 401
      ? // Only the hub of a firm gets this far with one (#351).
        'alter Zugangsschlüssel'
      : entry.statusCode >= 400
        ? 'abgelehnt'
        : entry.method === 'GET' || entry.method === 'HEAD'
          ? 'gezeigt'
          : 'geschrieben'

  return (
    <Screen>
      <PageHead
        title="Zugriffsprotokoll"
        crumbs={[settings]}
        phoneBack={settings}
        sub="Was Steuerkanzlei und Betriebsprüfung angesehen haben, jede Abfrage für sich"
      />
      {!mayRead ? (
        <Empty>Das Zugriffsprotokoll sieht nur der Inhaber.</Empty>
      ) : asked.isPending ? (
        <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
      ) : asked.isError ? (
        <>
          <Empty>{sentenceOf(asked.error)}</Empty>
          <Pages page={page} more={false} onPage={setPage} />
        </>
      ) : asked.data.entries.length === 0 ? (
        <>
          <Empty>{page === 0 ? 'Noch hat niemand von außen etwas angesehen.' : noneOlder}</Empty>
          <Pages page={page} more={false} onPage={setPage} />
        </>
      ) : (
        <>
          <TablePanel
            caption="Zugriffe"
            cards={asked.data.entries.map((entry) => ({
              key: entry.id,
              title: what(entry),
              sub: `${entry.who}, ${berlinMoment(entry.at)}`,
              right: result(entry),
            }))}
          >
            <thead>
              <tr>
                <Column>Zeitpunkt</Column>
                <Column>Wer</Column>
                <Column>Was</Column>
                <Column>Adresse</Column>
                <Column>Ergebnis</Column>
              </tr>
            </thead>
            <tbody>
              {asked.data.entries.map((entry) => (
                <tr key={entry.id}>
                  <Cell>{berlinMoment(entry.at)}</Cell>
                  <Cell>{entry.who}</Cell>
                  <Cell>{what(entry)}</Cell>
                  <Cell className="break-all text-ink-faint">{entry.path}</Cell>
                  <Cell>{result(entry)}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
          <Pages page={page} more={asked.data.more} onPage={setPage} />
        </>
      )}
    </Screen>
  )
}
