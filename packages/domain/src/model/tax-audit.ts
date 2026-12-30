import type { IsoDate } from '@opengewerk/platform-domain'

import { calendarYears } from './holiday.js'

/**
 * The data access of a tax audit (#345, section 147 (6) AO, GoBD section 11):
 * what an auditor gets to see, as tables. One list for both ways in, the
 * reading access in the application (Z1) and the files handed over (Z3), so
 * that neither shows something the other leaves out.
 */

export type AuditColumnKind = 'text' | 'date' | 'amount' | 'number'

export interface AuditColumn {
  readonly key: string
  /** Its heading, in the file as on the screen. */
  readonly label: string
  readonly kind: AuditColumnKind
}

export interface AuditTable {
  readonly key: AuditTableKey
  readonly title: string
  /** What is in it, for whoever opens the file without the application. */
  readonly about: string
  /** The columns that name one row together. */
  readonly primaryKey: readonly string[]
  readonly columns: readonly AuditColumn[]
  /** The columns that name a row of another table. */
  readonly references: readonly { readonly column: string; readonly table: AuditTableKey }[]
}

export const auditTableKeys = [
  'journal',
  'accounts',
  'invoices',
  'incoming_invoices',
  'incoming_positions',
  'payments',
  'allocations',
  'incoming_payments',
  'cash_book',
  'open_items',
  'customers',
  'suppliers',
] as const

export type AuditTableKey = (typeof auditTableKeys)[number]

const text = (key: string, label: string): AuditColumn => ({ key, label, kind: 'text' })
const date = (key: string, label: string): AuditColumn => ({ key, label, kind: 'date' })
const amount = (key: string, label: string): AuditColumn => ({ key, label, kind: 'amount' })
const number = (key: string, label: string): AuditColumn => ({ key, label, kind: 'number' })

const address = [
  text('name', 'Name'),
  text('street', 'Straße'),
  text('postalCode', 'PLZ'),
  text('city', 'Ort'),
  text('country', 'Land'),
]

export const auditTables: readonly AuditTable[] = [
  {
    key: 'journal',
    title: 'Journal',
    about:
      'Jede Zeile jeder Buchung, in der Reihenfolge ihrer Nummern. Ein Storno steht als Gegenbuchung. Ein direkt gebuchter Bankumsatz, etwa eine Gebühr, steht auch dann hier, wenn nur sein Belegdatum im Zeitraum liegt, weil er erst später gebucht wurde.',
    primaryKey: ['entry', 'position'],
    columns: [
      text('entry', 'Buchung'),
      number('position', 'Zeile'),
      date('bookedOn', 'Buchungstag'),
      date('documentDate', 'Belegdatum'),
      text('kind', 'Art'),
      text('text', 'Buchungstext'),
      text('account', 'Konto'),
      text('side', 'Soll oder Haben'),
      amount('amount', 'Betrag'),
      text('taxKey', 'Steuerschlüssel'),
      text('document', 'Rechnung'),
      text('reverses', 'Storniert Buchung'),
      date('writtenOn', 'Erfasst am'),
    ],
    references: [
      { column: 'account', table: 'accounts' },
      { column: 'document', table: 'invoices' },
    ],
  },
  {
    key: 'accounts',
    title: 'Konten',
    about:
      'Die Konten der Buchungen im Journal, mit ihrem Namen im Kontenrahmen. Die Summen zählen, was im Zeitraum gebucht wurde.',
    primaryKey: ['account'],
    columns: [
      text('account', 'Konto'),
      text('name', 'Bezeichnung'),
      text('chart', 'Kontenrahmen'),
      amount('debit', 'Summe Soll'),
      amount('credit', 'Summe Haben'),
    ],
    references: [],
  },
  {
    key: 'invoices',
    title: 'Ausgangsrechnungen',
    about:
      'Jede ausgestellte Rechnung, Rechnungskorrektur, Stornorechnung und Mahnung, die im Zeitraum datiert oder gebucht ist. Netto, Umsatzsteuer und Brutto einer Schlussrechnung nennen die ganze Leistung. „Eigenes Netto“ und „Eigene Umsatzsteuer“ lassen weg, was die Abschläge davor berechnet haben, und nur diese beiden ergeben über alle Rechnungen eine Summe. Was eine Forderung mindert, trägt ein Minus.',
    primaryKey: ['number'],
    columns: [
      text('number', 'Rechnung'),
      text('kind', 'Art'),
      date('documentDate', 'Rechnungsdatum'),
      text('customer', 'Kunde Nr.'),
      text('customerName', 'Kunde'),
      amount('net', 'Netto'),
      amount('tax', 'Umsatzsteuer'),
      amount('gross', 'Brutto'),
      amount('ownNet', 'Eigenes Netto'),
      amount('ownTax', 'Eigene Umsatzsteuer'),
      amount('billed', 'Zahlbetrag'),
      text('follows', 'Bezieht sich auf'),
    ],
    references: [{ column: 'customer', table: 'customers' }],
  },
  {
    key: 'incoming_invoices',
    title: 'Eingangsrechnungen',
    about:
      'Jede erfasste Rechnung eines Lieferanten, die im Zeitraum datiert oder gebucht ist, auch abgelehnte und stornierte: Sie behalten ihren Betrag, und „Stand“ sagt, dass er nicht zählt. Gutschriften tragen ein Minus.',
    primaryKey: ['id'],
    columns: [
      text('id', 'Eingangsrechnung Nr.'),
      text('number', 'Rechnungsnummer'),
      text('supplier', 'Lieferant Nr.'),
      text('supplierName', 'Lieferant'),
      text('kind', 'Art'),
      date('issuedOn', 'Rechnungsdatum'),
      date('suppliedOn', 'Leistung am'),
      date('receivedOn', 'Eingegangen am'),
      date('dueOn', 'Fällig am'),
      amount('net', 'Netto'),
      amount('tax', 'Umsatzsteuer'),
      amount('gross', 'Brutto'),
      text('state', 'Stand'),
      text('reason', 'Grund'),
      text('entry', 'Buchung'),
      text('taxEntry', 'Buchung der eigenen Steuer'),
    ],
    references: [{ column: 'supplier', table: 'suppliers' }],
  },
  {
    key: 'incoming_positions',
    title: 'Positionen der Eingangsrechnungen',
    about:
      'Worauf eine Eingangsrechnung gebucht ist und wie sie besteuert wird, auch die Steuer, die der Betrieb selbst schuldet (§ 13b UStG, Einkauf in der EU).',
    primaryKey: ['invoice', 'position'],
    columns: [
      text('invoice', 'Eingangsrechnung Nr.'),
      number('position', 'Position'),
      text('account', 'Konto'),
      text('taxRate', 'Besteuerung'),
      amount('net', 'Netto'),
      amount('tax', 'Umsatzsteuer'),
    ],
    references: [{ column: 'invoice', table: 'incoming_invoices' }],
  },
  {
    key: 'payments',
    title: 'Zahlungen von Kunden',
    about:
      'Jede Zahlung, die im Zeitraum einging, gebucht oder storniert wurde. Welche Rechnung sie begleicht, steht in der Zuordnung.',
    primaryKey: ['id'],
    columns: [
      text('id', 'Zahlung Nr.'),
      date('receivedOn', 'Eingang am'),
      text('customer', 'Kunde Nr.'),
      text('customerName', 'Kunde'),
      amount('amount', 'Betrag'),
      text('account', 'Über'),
      date('reversedOn', 'Storniert am'),
    ],
    references: [{ column: 'customer', table: 'customers' }],
  },
  {
    key: 'allocations',
    title: 'Zuordnung der Zahlungen',
    about:
      'Wohin eine Zahlung ging: auf eine Rechnung, zurück an den Kunden oder als Guthaben weiter. Was eine Rechnungskorrektur von einer Rechnung wieder löst, trägt ein Minus. Mit dem Storno einer Zahlung ist auch ihre Zuordnung aufgehoben. Eine Rückzahlung an den Kunden, die dabei stehen blieb, gilt weiter und trägt keinen Tag. Kunde und Tage stehen dabei, weil Zahlung oder Rechnung von vor dem Zeitraum sein können.',
    primaryKey: ['id'],
    columns: [
      text('id', 'Zuordnung Nr.'),
      text('payment', 'Zahlung Nr.'),
      date('receivedOn', 'Eingang am'),
      text('customerName', 'Kunde'),
      date('allocatedOn', 'Zugeordnet am'),
      text('kind', 'Art'),
      text('document', 'Rechnung'),
      date('documentDate', 'Rechnungsdatum'),
      amount('amount', 'Betrag'),
      amount('discount', 'Skonto'),
      date('reversedOn', 'Aufgehoben am'),
    ],
    references: [],
  },
  {
    key: 'incoming_payments',
    title: 'Zahlungen an Lieferanten',
    about:
      'Jede Zahlung auf eine Eingangsrechnung, die im Zeitraum floss, gebucht oder storniert wurde. Geld, das auf eine Gutschrift hereinkam, trägt ein Minus. Nummer und Datum der Rechnung stehen dabei, weil sie von vor dem Zeitraum sein kann.',
    primaryKey: ['id'],
    columns: [
      text('id', 'Zahlung Nr.'),
      date('paidOn', 'Bezahlt am'),
      text('invoice', 'Eingangsrechnung Nr.'),
      text('number', 'Rechnungsnummer'),
      date('issuedOn', 'Rechnungsdatum'),
      text('supplierName', 'Lieferant'),
      amount('amount', 'Betrag'),
      amount('discount', 'Skonto'),
      date('cancelledOn', 'Storniert am'),
    ],
    references: [],
  },
  {
    key: 'cash_book',
    title: 'Kassenbuch',
    about: 'Jede Zeile des Kassenbuchs. Ein Storno steht als eigene Zeile.',
    primaryKey: ['number'],
    columns: [
      number('number', 'Nummer'),
      date('on', 'Tag'),
      text('kind', 'Art'),
      text('text', 'Text'),
      amount('amount', 'Betrag'),
      date('writtenOn', 'Erfasst am'),
    ],
    references: [],
  },
  {
    key: 'open_items',
    title: 'Offene Posten',
    about:
      'Was von den Rechnungen des Zeitraums am Tag des Abrufs noch offen war, bei Kunden und bei Lieferanten.',
    primaryKey: ['side', 'id'],
    columns: [
      text('side', 'Seite'),
      text('id', 'Beleg Nr.'),
      text('number', 'Rechnung'),
      text('name', 'Kunde oder Lieferant'),
      amount('open', 'Offen'),
    ],
    references: [],
  },
  {
    key: 'customers',
    title: 'Kunden',
    about: 'Die Kunden, die in einer Rechnung oder Zahlung des Zeitraums vorkommen.',
    primaryKey: ['id'],
    columns: [text('id', 'Kunde Nr.'), ...address, text('vatId', 'USt-IdNr.')],
    references: [],
  },
  {
    key: 'suppliers',
    title: 'Lieferanten',
    about: 'Die Lieferanten, die in einer Eingangsrechnung des Zeitraums vorkommen.',
    primaryKey: ['id'],
    columns: [
      text('id', 'Lieferant Nr.'),
      ...address,
      text('customerNumber', 'Unsere Kundennummer'),
    ],
    references: [],
  },
]

/** A value as the server reads it: cents for an amount, a day as ISO 8601. */
export type AuditValue = string | number | null
export type AuditRow = Readonly<Record<string, AuditValue>>

export function auditTable(key: string): AuditTable | undefined {
  return auditTables.find((table) => table.key === key)
}

/** The days an audit looks at, both included. */
export interface AuditPeriod {
  readonly from: IsoDate
  readonly until: IsoDate
}

function isDay(value: unknown): value is IsoDate {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    // The database has no year 0, and nobody audits one before the calendar here.
    Number(value.slice(0, 4)) >= calendarYears.first &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  )
}

/** Why an audit cannot be set up like this, or null. */
export function taxAuditProblem(
  values: { readonly from: unknown; readonly until: unknown; readonly openUntil: unknown },
  today: IsoDate,
): string | null {
  const { from, until, openUntil } = values

  if (!isDay(from) || !isDay(until)) {
    return 'Der Prüfungszeitraum braucht einen ersten und einen letzten Tag.'
  }

  if (until < from) {
    return 'Der Prüfungszeitraum endet vor seinem Anfang.'
  }

  if (!isDay(openUntil)) {
    return 'Es fehlt der Tag, bis zu dem der Prüfer Zugang hat.'
  }

  return openUntil < today ? 'Der Tag, bis zu dem der Prüfer Zugang hat, ist schon vorbei.' : null
}

/* ------------------------------------------------------------------ files */

const germanDay = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`

/**
 * A text as text: a table program runs what begins with one of these as a
 * formula, and number and name of an incoming invoice are written by somebody
 * else. The description of the files says what the apostrophe is.
 */
const asText = (value: string): string => (/^\s*[=+\-@]/.test(value) ? `'${value}` : value)

function inFile(value: AuditValue | undefined, kind: AuditColumnKind): string {
  if (value === null || value === undefined) {
    return ''
  }

  switch (kind) {
    case 'amount': {
      const cents = Number(value)
      const whole = String(Math.abs(cents)).padStart(3, '0')

      return `${cents < 0 ? '-' : ''}${whole.slice(0, -2)},${whole.slice(-2)}`
    }
    case 'number':
      return String(value)
    case 'date':
      return germanDay(String(value))
    case 'text':
      // A line break would end the record for a reader that looks at no quotes.
      return `"${asText(String(value))
        .replaceAll(/[\r\n]+/g, ' ')
        .replaceAll('"', '""')}"`
  }
}

export const auditFileOf = (key: AuditTableKey) => `${key}.csv`

/** The document type of the standard `index.xml` is written after, handed over beside it. */
export const auditDtdFile = 'gdpdu-01-09-2004.dtd'

/** How many rows of a table the auditor sees at once. */
export const taxAuditPageSize = 100

/** How long a text to search for may be. */
export const taxAuditFindLength = 200

const grouped = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** The ways a value is written: as in the file and as on the screen, for whoever searches for one of them. */
export function auditValueWritten(value: AuditValue | undefined, kind: AuditColumnKind): string {
  if (value === null || value === undefined) {
    return ''
  }

  switch (kind) {
    case 'amount':
      return `${inFile(value, kind)} ${grouped.format(Number(value) / 100)}`
    case 'date':
      return `${String(value)} ${germanDay(String(value))}`
    default:
      return String(value)
  }
}

/** One table as the file handed over: UTF-8, a heading, semicolons and quoted texts. */
export function auditCsv(table: AuditTable, rows: readonly AuditRow[]): string {
  return [
    table.columns.map((column) => `"${column.label}"`),
    ...rows.map((row) => table.columns.map((column) => inFile(row[column.key], column.kind))),
  ]
    .map((cells) => `${cells.join(';')}\r\n`)
    .join('')
}

/** XML 1.0 has no way to write a control character, not even escaped: a blank stands for it. */
function escaped(value: string): string {
  return value
    .replace(/[\p{Cc}\uFFFE\uFFFF]+/gu, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const typeOf: Readonly<Record<AuditColumnKind, string>> = {
  text: '<AlphaNumeric/>',
  date: '<Date><Format>DD.MM.YYYY</Format></Date>',
  amount: '<Numeric><Accuracy>2</Accuracy></Numeric>',
  number: '<Numeric/>',
}

/**
 * The description of the files, `index.xml`, after the standard for handing
 * data over ("Beschreibungsstandard für die Datenüberlassung", annex to the
 * GoBD): which files there are, how they are written and which column names a
 * row of another file. The order of the elements is the standard's.
 */
export function auditIndex(about: {
  readonly business: string
  readonly place: string
  readonly period: AuditPeriod
  readonly madeOn: IsoDate
}): string {
  const { from, until } = about.period
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!DOCTYPE DataSet SYSTEM "${auditDtdFile}">`,
    '<DataSet>',
    '<Version>1.0</Version>',
    '<DataSupplier>',
    `<Name>${escaped(about.business)}</Name>`,
    `<Location>${escaped(about.place)}</Location>`,
    `<Comment>${escaped(`Erzeugt mit OpenGewerk am ${germanDay(about.madeOn)}. Beginnt ein Text mit =, +, - oder @, steht ein Apostroph davor, der nicht zum Wert gehört.`)}</Comment>`,
    '</DataSupplier>',
    '<Media>',
    `<Name>${germanDay(from)} bis ${germanDay(until)}</Name>`,
    ...auditTables.flatMap((table) => {
      const isKey = (column: AuditColumn) => table.primaryKey.includes(column.key)
      const described = (column: AuditColumn, element: string) =>
        `<${element}><Name>${escaped(column.label)}</Name>${typeOf[column.kind]}</${element}>`

      return [
        '<Table>',
        `<URL>${auditFileOf(table.key)}</URL>`,
        `<Name>${escaped(table.title)}</Name>`,
        `<Description>${escaped(table.about)}</Description>`,
        `<Validity><Range><From>${germanDay(from)}</From><To>${germanDay(until)}</To></Range><Format>DD.MM.YYYY</Format></Validity>`,
        '<UTF8/>',
        '<DecimalSymbol>,</DecimalSymbol>',
        '<DigitGroupingSymbol>.</DigitGroupingSymbol>',
        // The heading is the first record.
        '<Range><From>2</From></Range>',
        '<VariableLength>',
        '<ColumnDelimiter>;</ColumnDelimiter>',
        '<RecordDelimiter>&#13;&#10;</RecordDelimiter>',
        '<TextEncapsulator>&quot;</TextEncapsulator>',
        ...table.columns.map((column) =>
          described(column, isKey(column) ? 'VariablePrimaryKey' : 'VariableColumn'),
        ),
        ...table.references.map(({ column, table: to }) => {
          const named = table.columns.find((each) => each.key === column)?.label ?? ''

          return `<ForeignKey><Name>${escaped(named)}</Name><References>${escaped(auditTable(to)?.title ?? '')}</References></ForeignKey>`
        }),
        '</VariableLength>',
        '</Table>',
      ]
    }),
    '</Media>',
    '</DataSet>',
  ]

  return `${lines.join('\r\n')}\r\n`
}
