import type { IsoDate } from '@opengewerk/domain'
import {
  type InvoiceAllowance,
  type InvoiceLine,
  type InvoiceParty,
  type InvoicePayment,
  invoiceSyntaxLabels,
  type InvoiceTax,
  isCreditNote,
  type ReceivedInvoice,
  taxCategoryLabels,
} from '@opengewerk/domain/received-invoice'
import { Button, Cell, Column, Panel, TablePanel } from '@opengewerk/platform-web'
import { date } from '@opengewerk/platform-web/format'
import { Empty, NoteBox, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { byAuthor, useAuthorName } from '../../app/defects.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  attachmentOf,
  originalOf,
  receivedInvoice,
  receivedInvoicesKey,
  type ReceivedInvoiceView,
} from '../../session/received-invoices.js'
import { Fact, Facts } from '../layout.js'
import {
  askedFor,
  Found,
  incomingInvoicesUnseen,
  invoiceKind,
  invoiceMoney,
  ToInvoice,
} from './received-invoices.js'

/**
 * A received e-invoice as its original says it (#337), with what the rules
 * found when it came. The original is the invoice; this is how somebody reads
 * it. Boards "Eingangsrechnung" and "Eingangsrechnung mit Befund" of the canvas.
 */

const checked =
  'Geprüft sind Pflichtangaben, Summen und Steuern nach EN 16931, bei einer XRechnung dazu die deutschen Regeln.'

const kept =
  'Die Datei ist trotzdem aufbewahrt. Der Rechnungssteller findet die Regeln unter ihrer Nummer in seinem Prüfprogramm ' +
  'und kann die Rechnung berichtigen.'

/** The word for a code of the file, which may be any text, or the code where there is none. */
function wordOf(words: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(words, code) ? (words[code] ?? code) : code
}

/** The units of UN/ECE a trade meets, in words; any other stays its code. */
const unitLabels: Readonly<Record<string, string>> = {
  C62: '',
  H87: 'Stück',
  EA: 'Stück',
  XPP: 'Stück',
  HUR: 'Std.',
  MIN: 'Min.',
  DAY: 'Tage',
  WEE: 'Wochen',
  MON: 'Monate',
  ANN: 'Jahre',
  MTR: 'm',
  CMT: 'cm',
  MMT: 'mm',
  MTK: 'm²',
  MTQ: 'm³',
  LTR: 'l',
  KGM: 'kg',
  GRM: 'g',
  TNE: 't',
  KWH: 'kWh',
  KMT: 'km',
  SET: 'Satz',
  PR: 'Paar',
  XPK: 'Paket',
  XBX: 'Kiste',
  XRO: 'Rolle',
  LS: 'pauschal',
}

/** The ways to pay of UNTDID 4461 that occur here. */
const meansLabels: Readonly<Record<string, string>> = {
  '10': 'Bar',
  '30': 'Überweisung',
  '48': 'Karte',
  '49': 'Lastschrift',
  '54': 'Kreditkarte',
  '55': 'Debitkarte',
  '57': 'Dauerauftrag',
  '58': 'SEPA-Überweisung',
  '59': 'SEPA-Lastschrift',
}

/** A number as a file writes it, with a comma and without places that say nothing. */
export function writtenNumber(written: string): string {
  const [whole = '', places = ''] = written.split('.')
  const rest = places.replace(/0+$/, '')

  return rest === '' ? whole : `${whole},${rest}`
}

/** The terms of payment, with the cash discounts XRechnung writes for a program in words. */
export function termsInWords(terms: string, currency: string | null): string {
  return terms
    .replace(
      /#SKONTO#TAGE=(\d+)#PROZENT=(\d+\.\d{2})#(?:BASISBETRAG=(-?\d+)\.(\d{2})#)?/g,
      (_, days: string, rate: string, base?: string, cents?: string) =>
        `${writtenNumber(rate)} % Skonto bei Zahlung binnen ${days} Tagen` +
        (base === undefined || cents === undefined
          ? ''
          : `, gerechnet auf ${invoiceMoney(Number(`${base}${cents}`), currency)}`),
    )
    .trim()
}

const back = { to: '/e-rechnungen', label: 'E-Rechnungen' }

export function ReceivedInvoiceScreen() {
  const { invoiceId = '' } = useParams({ strict: false }) as { readonly invoiceId?: string }
  const mayRead = useMay('incoming_invoice.read')
  const asked = useQuery({
    queryKey: [...receivedInvoicesKey, invoiceId],
    queryFn: () => receivedInvoice(invoiceId),
    enabled: mayRead,
  })

  if (mayRead && asked.data !== undefined) {
    return <InvoicePage key={asked.data.id} view={asked.data} />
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

function InvoicePage({ view }: { readonly view: ReceivedInvoiceView }) {
  const author = useAuthorName()
  const navigate = useNavigate()
  const mayWrite = useMay('incoming_invoice.write')
  const [problem, setProblem] = useState<string | null>(null)
  const { invoice } = view
  const { currency } = invoice
  const kind = invoiceKind(view.type)
  const received = berlinMoment(view.receivedAt)
  const supplied = suppliedOn(invoice)

  async function save(file: ReturnType<typeof originalOf>, name: string): Promise<void> {
    setProblem(null)

    try {
      saveFile(await file, name)
    } catch (error) {
      setProblem(sentenceOf(error))
    }
  }

  return (
    <Screen>
      <PageHead
        title={`${kind} ${view.number ?? 'ohne Nummer'}`}
        crumbs={[back]}
        phoneBack={back}
        badges={<Found count={view.findings.length} />}
        sub={`${view.sellerName ?? 'Ohne Namen'}, ${invoiceMoney(askedFor(view.grossCents, view.type), currency)}`}
        actions={
          <>
            <Button
              icon={Download}
              onClick={() => {
                void save(originalOf(view.id), view.fileName)
              }}
            >
              Original herunterladen
            </Button>
            {view.incomingInvoiceId !== null ? (
              <Button
                onClick={() => {
                  void navigate({ to: `/eingangsrechnungen/${view.incomingInvoiceId ?? ''}` })
                }}
              >
                Zur Eingangsrechnung
              </Button>
            ) : mayWrite ? (
              <Button
                tone="primary"
                onClick={() => {
                  void navigate({ to: `/eingangsrechnungen/neu?e-rechnung=${view.id}` })
                }}
              >
                Als Eingangsrechnung erfassen
              </Button>
            ) : null}
          </>
        }
      />
      {problem === null ? null : (
        <p role="alert" className="m-0 text-body font-semibold text-conflict">
          {problem}
        </p>
      )}
      {view.sameNumber.map((other) => (
        <NoteBox key={other.id} tone="waiting" action={<ToInvoice id={other.id} />}>
          {'Dieselbe Nummer vom selben Rechnungssteller liegt schon vor: ' +
            `${other.issuedOn === null ? 'ohne Datum' : `vom ${date(other.issuedOn)}`} über ` +
            `${invoiceMoney(other.grossCents, other.currency)}, empfangen am ${berlinMoment(other.receivedAt)}.`}
        </NoteBox>
      ))}
      <Panel title="Prüfung">
        {view.findings.length === 0 ? (
          <p className="m-0 text-[14px]">
            {`Kein Befund bei der Aufnahme am ${received.slice(0, 10)}.`}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Befunde">
            {view.findings.map((finding, index) => (
              <li
                key={`${String(index)} ${finding.rule}`}
                className="flex gap-3 border-b border-row py-1.5 text-[14px] last:border-b-0"
              >
                <span className="numeric w-[92px] shrink-0 text-ink-faint">{finding.rule}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{finding.text}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 mt-1.5 text-[12px] leading-[1.5] text-ink-faint">
          {view.findings.length === 0 ? checked : `${kept} ${checked}`}
        </p>
      </Panel>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <PartyPanel title="Rechnungssteller" party={invoice.seller} />
        <PartyPanel title="Rechnungsempfänger" party={invoice.buyer} />
      </div>
      <Panel title="Angaben">
        <Facts>
          <Fact label="Datum">{day(invoice.issuedOn)}</Fact>
          {supplied === null ? null : <Fact label="Leistung">{supplied}</Fact>}
          {invoice.dueOn === null ? null : <Fact label="Fällig am">{day(invoice.dueOn)}</Fact>}
          {invoice.buyerReference === null ? null : (
            <Fact label="Käuferreferenz">{invoice.buyerReference}</Fact>
          )}
          {invoice.orderReference === null ? null : (
            <Fact label="Bestellnummer">{invoice.orderReference}</Fact>
          )}
          {invoice.precedes.length === 0 ? null : (
            <Fact label="Bezieht sich auf">
              {invoice.precedes
                .map(
                  (each) =>
                    `${each.number ?? 'ohne Nummer'}${each.on === null ? '' : ` vom ${date(each.on)}`}`,
                )
                .join(', ')}
            </Fact>
          )}
          <Fact label="Format">{`${formatOf(view)}, ${invoiceSyntaxLabels[invoice.syntax]}`}</Fact>
          <Fact label="Datei">
            {`${view.fileName}, empfangen am ${received}, ${byAuthor(author(view.createdBy))}`}
          </Fact>
          <Fact label="SHA-256">{view.fileSha256}</Fact>
        </Facts>
      </Panel>
      <LinesPanel lines={invoice.lines} currency={currency} />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-3">
          <PaymentPanel
            payments={invoice.payments}
            terms={invoice.paymentTerms}
            currency={invoice.currency}
          />
          {invoice.notes.length === 0 ? null : (
            <Panel title="Bemerkungen">
              <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[14px]">
                {invoice.notes.map((note, index) => (
                  <li
                    key={`${String(index)} ${note.slice(0, 20)}`}
                    className="whitespace-pre-line [overflow-wrap:anywhere]"
                  >
                    {note}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <SumsPanel invoice={invoice} />
          {invoice.attachments.length === 0 ? null : (
            <Panel title="Anhänge">
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {invoice.attachments.map((each, place) => (
                  <li key={`${String(place)} ${each.name ?? ''}`}>
                    <button
                      type="button"
                      className="cursor-pointer border-0 bg-transparent p-0 text-left text-[14px] text-copper-text underline underline-offset-2 [overflow-wrap:anywhere] max-lg:min-h-10"
                      onClick={() => {
                        void save(attachmentOf(view.id, place), each.name ?? 'Anhang')
                      }}
                    >
                      {each.name ?? `Anhang ${String(place + 1)}`}
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </Screen>
  )
}

const day = (on: IsoDate | null) => (on === null ? null : date(on))

/** When it was delivered: the period where there is one, else the day. */
function suppliedOn(invoice: ReceivedInvoice): string | null {
  const { periodFrom, periodUntil, deliveredOn } = invoice

  if (periodFrom !== null && periodUntil !== null && periodFrom !== periodUntil) {
    return `${date(periodFrom)} bis ${date(periodUntil)}`
  }

  return day(deliveredOn ?? periodFrom ?? periodUntil)
}

function formatOf(view: ReceivedInvoiceView): string {
  if (view.invoice.specification?.includes('xrechnung') === true) {
    return view.container === 'pdf' ? 'XRechnung im PDF' : 'XRechnung'
  }

  return view.container === 'pdf' ? 'ZUGFeRD' : 'EN 16931'
}

function PartyPanel({ title, party }: { readonly title: string; readonly party: InvoiceParty }) {
  const town = [party.postalCode, party.city].filter((each) => each !== null).join(' ')
  const lines = [
    party.tradingName,
    party.street,
    party.addition,
    [town, party.country === 'DE' ? null : party.country]
      .filter((each) => each !== null && each !== '')
      .join(', '),
    party.vatId === null ? null : `USt-IdNr. ${party.vatId}`,
    party.taxNumber === null ? null : `Steuernummer ${party.taxNumber}`,
    party.registration,
    [party.contactName, party.phone].filter((each) => each !== null).join(', '),
    party.email ?? party.electronicAddress,
  ].filter((each): each is string => each !== null && each !== '')

  return (
    <Panel title={title}>
      <p className="m-0 text-[14px] leading-[1.5] [overflow-wrap:anywhere]">
        <strong className="font-semibold">{party.name ?? 'Ohne Namen'}</strong>
        {lines.map((line, index) => (
          <span key={`${String(index)} ${line}`} className="block">
            {line}
          </span>
        ))}
      </p>
    </Panel>
  )
}

function quantityOf(line: InvoiceLine): string {
  if (line.quantity === null) {
    return ''
  }

  const unit = line.unit === null ? '' : wordOf(unitLabels, line.unit)

  return `${writtenNumber(line.quantity)} ${unit}`.trim()
}

/** The net price with at least two places, and what it is for where that is not one. */
function priceOf(line: InvoiceLine, currency: string | null): string {
  if (line.unitPrice === null) {
    return ''
  }

  const [whole = '', places = ''] = line.unitPrice.split('.')
  const rest = places.replace(/0+$/, '').padEnd(2, '0')
  const unit = currency === null || currency === 'EUR' ? '€' : currency
  const base = line.priceBase === null ? '1' : writtenNumber(line.priceBase)

  return `${whole},${rest} ${unit}${base === '1' ? '' : ` je ${base}`}`
}

/** "19 %", and in words where the standard rate is not charged. */
function taxOf(tax: { readonly category: string | null; readonly rate: string | null }): string {
  const label =
    tax.category === null || tax.category === 'S' || !Object.hasOwn(taxCategoryLabels, tax.category)
      ? undefined
      : taxCategoryLabels[tax.category]

  return label ?? (tax.rate === null ? '' : `${writtenNumber(tax.rate)} %`)
}

function aboutLine(line: InvoiceLine): string {
  return [
    line.description,
    line.sellerArticle === null ? null : `Artikel ${line.sellerArticle}`,
    line.note,
  ]
    .filter((each) => each !== null)
    .join(', ')
}

function LinesPanel({
  lines,
  currency,
}: {
  readonly lines: readonly InvoiceLine[]
  readonly currency: string | null
}) {
  return (
    <TablePanel
      title="Positionen"
      caption="Positionen der Rechnung"
      cards={lines.map((line, index) => ({
        key: `${String(index)} ${line.number ?? ''}`,
        title: line.name ?? 'Ohne Bezeichnung',
        sub: (
          <>
            {[quantityOf(line), priceOf(line, currency), taxOf(line)]
              .filter((each) => each !== '')
              .join(', ')}
            {aboutLine(line) === '' ? null : <span className="block">{aboutLine(line)}</span>}
          </>
        ),
        right: (
          <span className="numeric font-semibold">{invoiceMoney(line.netCents, currency)}</span>
        ),
      }))}
      cardsEmpty={<p className="m-0 text-[13px] text-ink-muted">Keine Position.</p>}
    >
      <thead>
        <tr>
          <Column className="w-[40px]">Nr.</Column>
          <Column className="min-w-[160px]">Leistung</Column>
          <Column numeric className="w-[96px]">
            Menge
          </Column>
          <Column numeric className="w-[130px]">
            Einzelpreis
          </Column>
          <Column numeric className="w-[90px]">
            Steuer
          </Column>
          <Column numeric className="w-[100px]">
            Netto
          </Column>
        </tr>
      </thead>
      <tbody>
        {lines.map((line, index) => (
          <tr key={`${String(index)} ${line.number ?? ''}`}>
            <Cell className="font-semibold">{line.number ?? ''}</Cell>
            <Cell className="[overflow-wrap:anywhere]">
              {line.name ?? 'Ohne Bezeichnung'}
              {aboutLine(line) === '' ? null : (
                <span className="mt-0.5 block text-[12px] text-ink-faint">{aboutLine(line)}</span>
              )}
            </Cell>
            <Cell numeric>{quantityOf(line)}</Cell>
            <Cell numeric>{priceOf(line, currency)}</Cell>
            <Cell numeric>{taxOf(line)}</Cell>
            <Cell numeric className="font-semibold">
              {invoiceMoney(line.netCents, currency)}
            </Cell>
          </tr>
        ))}
      </tbody>
    </TablePanel>
  )
}

/** An IBAN in groups of four, as a bank prints it. */
const grouped = (iban: string) => iban.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ')

function PaymentPanel({
  payments,
  terms,
  currency,
}: {
  readonly payments: readonly InvoicePayment[]
  readonly terms: string | null
  readonly currency: string | null
}) {
  return (
    <Panel title="Zahlung">
      <div className="flex flex-col gap-3">
        {payments.map((payment, index) => (
          <Facts key={`${String(index)} ${payment.iban ?? ''}`}>
            <Fact label="Zahlungsweise">
              {payment.means === null ? null : wordOf(meansLabels, payment.means)}
            </Fact>
            {payment.iban === null ? null : <Fact label="IBAN">{grouped(payment.iban)}</Fact>}
            {payment.bic === null ? null : <Fact label="BIC">{payment.bic}</Fact>}
            {payment.accountName === null ? null : (
              <Fact label="Kontoinhaber">{payment.accountName}</Fact>
            )}
            {payment.reference === null ? null : (
              <Fact label="Verwendung">{payment.reference}</Fact>
            )}
          </Facts>
        ))}
        {terms === null ? null : (
          <Facts>
            <Fact label="Bedingungen">
              <span className="whitespace-pre-line">{termsInWords(terms, currency)}</span>
            </Fact>
          </Facts>
        )}
        {payments.length === 0 && terms === null ? (
          <p className="m-0 text-[13px] text-ink-muted">Zur Zahlung steht nichts in der Datei.</p>
        ) : null}
      </div>
    </Panel>
  )
}

function Sum({
  label,
  cents,
  currency,
  strong = false,
}: {
  readonly label: string
  readonly cents: number | null
  readonly currency: string | null
  readonly strong?: boolean
}) {
  return cents === null ? null : (
    <div
      className={`flex justify-between gap-3 py-1 text-[14px] ${strong ? 'border-t border-line font-semibold first:border-t-0' : ''}`}
    >
      <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
      <dd className="numeric m-0 shrink-0">{invoiceMoney(cents, currency)}</dd>
    </div>
  )
}

/** An amount that comes off, as the sum below it reads it. */
const off = (cents: number | null) => (cents === null || cents === 0 ? cents : -cents)

function SumsPanel({ invoice }: { readonly invoice: ReceivedInvoice }) {
  const { totals, currency } = invoice
  const allowance = (each: InvoiceAllowance) =>
    `${each.charge ? 'Zuschlag' : 'Nachlass'}${each.reason === null ? '' : `: ${each.reason}`}`
  const tax = (each: InvoiceTax) =>
    (each.category === null || each.category === 'S'
      ? `Umsatzsteuer ${taxOf(each)}`
      : `Ohne Umsatzsteuer, ${taxOf(each)},`) +
    ` auf ${invoiceMoney(each.taxableCents, currency)}` +
    (each.exemption === null ? '' : `: ${each.exemption}`)

  return (
    <Panel title="Summen">
      <dl className="m-0 flex flex-col">
        <Sum label="Summe der Positionen" cents={totals.linesCents} currency={currency} />
        {invoice.allowances.map((each, index) => (
          <Sum
            key={`allowance ${String(index)}`}
            label={allowance(each)}
            cents={each.charge ? each.amountCents : off(each.amountCents)}
            currency={currency}
          />
        ))}
        <Sum label="Netto" cents={totals.netCents} currency={currency} strong />
        {invoice.taxes.map((each, index) => (
          <Sum
            key={`tax ${String(index)}`}
            label={tax(each)}
            cents={each.taxCents}
            currency={currency}
          />
        ))}
        <Sum label="Gesamtbetrag" cents={totals.grossCents} currency={currency} strong />
        <Sum label="Schon bezahlt" cents={off(totals.prepaidCents)} currency={currency} />
        <Sum label="Rundung" cents={totals.roundingCents} currency={currency} />
        <Sum
          label={isCreditNote(invoice) ? 'Wird gutgeschrieben' : 'Zu zahlen'}
          cents={totals.payableCents}
          currency={currency}
          strong
        />
      </dl>
    </Panel>
  )
}
