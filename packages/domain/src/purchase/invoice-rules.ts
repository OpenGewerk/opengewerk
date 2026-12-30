import type { InvoiceLine, InvoiceParty, InvoiceTax, ReceivedInvoice } from './received-invoice.js'

/**
 * What is wrong with an e-invoice a business received (#337), held against the
 * business rules of EN 16931 and, where the file says it is one, of XRechnung.
 *
 * Each finding carries the number the rule has in the standard, so that the
 * supplier finds it in their own validator, and a sentence somebody in an
 * office can pass on. The rules are the ones about what the invoice says: who,
 * what, when, how much, and whether it adds up. Whether a code is on its list
 * is left out but for the few the sums hang on.
 */
export interface InvoiceFinding {
  /** The number of the rule, "BR-CO-15". */
  readonly rule: string
  readonly text: string
  /** On the last of a list that was cut: how many more there were. */
  readonly more?: number
}

/** The categories of tax EN 16931 knows (BT-118), with what they are called here. */
export const taxCategoryLabels: Readonly<Record<string, string>> = {
  S: 'Steuersatz',
  Z: 'Nullsatz',
  E: 'steuerfrei',
  AE: 'Steuerschuldnerschaft des Leistungsempfängers',
  K: 'innergemeinschaftliche Lieferung',
  G: 'Ausfuhr',
  O: 'nicht steuerbar',
  L: 'Kanarische Inseln (IGIC)',
  M: 'Ceuta und Melilla (IPSI)',
}

/** The name of a category, or nothing for a code that is on no list. */
const labelOf = (category: string): string | undefined =>
  Object.hasOwn(taxCategoryLabels, category) ? taxCategoryLabels[category] : undefined

/** The categories that charge a tax, each rate of them in a row of its own. */
const withTax = new Set(['S', 'L', 'M'])

/** The categories that charge no tax and say why (BR-AE-10, BR-E-10 and so on). */
const withoutTax = new Set(['E', 'AE', 'K', 'G', 'O'])

/** The ways to pay that are a transfer, for which BR-61 asks for an account. */
const transfers = new Set(['30', '58'])

const euros = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A rate as a number, "19" and "19.00" alike, or null where it is none. */
export function rateOf(written: string | null): number | null {
  return written !== null && /^-?\d{1,9}(?:\.\d+)?$/.test(written) ? Number(written) : null
}

const sum = (cents: readonly (number | null)[]): number =>
  cents.reduce<number>((all, each) => all + (each ?? 0), 0)

/** The category and the rate an amount is taxed at, as one key. */
const taxedAt = (each: { readonly category: string | null; readonly rate: string | null }) =>
  `${each.category ?? ''} ${String(rateOf(each.rate) ?? 0)}`

/**
 * What the lines, the allowances and the charges come to for each rate, summed
 * up once: asked line by line for every rate, an invoice of a megabyte with
 * thousands of both would take minutes.
 */
function taxedSums(invoice: ReceivedInvoice): ReadonlyMap<string, number> {
  const sums = new Map<string, number>()
  const add = (key: string, cents: number) => {
    sums.set(key, (sums.get(key) ?? 0) + cents)
  }

  for (const line of invoice.lines) {
    add(taxedAt(line), line.netCents ?? 0)
  }

  for (const allowance of invoice.allowances) {
    add(taxedAt(allowance), (allowance.charge ? 1 : -1) * (allowance.amountCents ?? 0))
  }

  return sums
}

/** A text of the file inside a sentence, short enough to stay one. */
function said(written: string, most = 40): string {
  const characters = [...written.slice(0, 2 * most + 2)]

  return characters.length > most ? `${characters.slice(0, most).join('')}…` : written
}

export function invoiceFindings(invoice: ReceivedInvoice): readonly InvoiceFinding[] {
  const findings: InvoiceFinding[] = []
  // Cut like every text of the file: it goes into each sentence with an amount.
  const currency = said(invoice.currency ?? 'EUR', 20)
  const money = (cents: number) =>
    `${euros.format(cents / 100)} ${currency === 'EUR' ? 'Euro' : currency}`
  const found = (rule: string, text: string) => {
    findings.push({ rule, text })
  }
  const asks = (rule: string, value: unknown, text: string) => {
    if (value === null) {
      found(rule, text)
    }
  }
  /** A total against what it has to come to; one that is missing is told on its own. */
  const addsUp = (rule: string, name: string, stated: number | null, due: number) => {
    if (stated !== null && stated !== due) {
      found(rule, `${name} ist mit ${money(stated)} angegeben, rechnerisch sind es ${money(due)}.`)
    }
  }

  for (const { term, value } of invoice.unread) {
    found(term, `${termLabels[term] ?? 'Eine Angabe'} ist nicht lesbar: „${said(value, 100)}“.`)
  }

  const unreadable = new Set(invoice.unread.map((each) => each.term))
  const unreadAt = new Set(invoice.unread.map((each) => `${each.term} ${String(each.place ?? '')}`))
  /** Whether a value is there and only illegible, which is told already. */
  const isUnread: IsUnread = (term, place) => unreadAt.has(`${term} ${String(place)}`)
  /** Whether every value a rule works with can be read; else it would reckon with nothing. */
  const legible = (...terms: readonly string[]) => terms.every((term) => !unreadable.has(term))
  const asksFor = (rule: string, term: string, value: unknown, text: string) => {
    if (!unreadable.has(term)) {
      asks(rule, value, text)
    }
  }

  asks('BR-01', invoice.specification, 'Es fehlt, nach welcher Norm die Rechnung geschrieben ist.')
  asks('BR-02', invoice.number, 'Die Rechnungsnummer fehlt.')
  asksFor('BR-03', 'BT-2', invoice.issuedOn, 'Das Rechnungsdatum fehlt.')
  asks('BR-04', invoice.type, 'Es fehlt, ob es eine Rechnung oder eine Gutschrift ist.')
  asks('BR-05', invoice.currency, 'Die Währung fehlt.')
  asks('BR-06', invoice.seller.name, 'Der Name des Rechnungsstellers fehlt.')
  asks('BR-07', invoice.buyer.name, 'Der Name des Rechnungsempfängers fehlt.')
  asks('BR-09', invoice.seller.country, 'Das Land des Rechnungsstellers fehlt.')
  asks('BR-11', invoice.buyer.country, 'Das Land des Rechnungsempfängers fehlt.')

  if (
    invoice.seller.vatId === null &&
    invoice.seller.identifier === null &&
    invoice.seller.registration === null
  ) {
    found(
      'BR-CO-26',
      'Der Rechnungssteller nennt weder eine USt-IdNr. noch eine Registernummer oder Kennung.',
    )
  }

  if (
    invoice.periodFrom !== null &&
    invoice.periodUntil !== null &&
    invoice.periodUntil < invoice.periodFrom
  ) {
    found('BR-29', 'Der Leistungszeitraum endet vor seinem Anfang.')
  }

  if (invoice.lines.length === 0) {
    found('BR-16', 'Die Rechnung hat keine Position.')
  }

  for (const [index, line] of invoice.lines.entries()) {
    lineFindings(line, index, isUnread, found)
  }

  for (const [place, allowance] of invoice.allowances.entries()) {
    const name = allowance.charge ? 'Zuschlag' : 'Nachlass'

    if (!isUnread(allowance.charge ? 'BT-99' : 'BT-92', place)) {
      asks(
        allowance.charge ? 'BR-36' : 'BR-31',
        allowance.amountCents,
        `Ein ${name} auf die ganze Rechnung hat keinen Betrag.`,
      )
    }

    asks(
      allowance.charge ? 'BR-38' : 'BR-33',
      allowance.reason,
      `Ein ${name} auf die ganze Rechnung nennt keinen Grund.`,
    )
  }

  const { totals } = invoice

  asksFor('BR-12', 'BT-106', totals.linesCents, 'Die Summe der Positionen fehlt.')
  asksFor('BR-13', 'BT-109', totals.netCents, 'Der Gesamtbetrag ohne Umsatzsteuer fehlt.')
  asksFor('BR-14', 'BT-112', totals.grossCents, 'Der Gesamtbetrag mit Umsatzsteuer fehlt.')
  asksFor('BR-15', 'BT-115', totals.payableCents, 'Der Zahlbetrag fehlt.')

  if (!unreadable.has('BT-131')) {
    addsUp(
      'BR-CO-10',
      'Die Summe der Positionen',
      totals.linesCents,
      sum(invoice.lines.map((line) => line.netCents)),
    )
  }

  for (const [rule, name, terms, charge, stated] of [
    ['BR-CO-11', 'Die Summe der Nachlässe', ['BT-92', 'BT-107'], false, totals.allowancesCents],
    ['BR-CO-12', 'Die Summe der Zuschläge', ['BT-99', 'BT-108'], true, totals.chargesCents],
  ] as const) {
    const due = sum(
      invoice.allowances.filter((each) => each.charge === charge).map((each) => each.amountCents),
    )

    if (legible(...terms)) {
      // Left out it says there is none, which is wrong where there is one.
      addsUp(rule, name, stated ?? (due === 0 ? null : 0), due)
    }
  }

  if (totals.linesCents !== null && legible('BT-107', 'BT-108')) {
    addsUp(
      'BR-CO-13',
      'Der Gesamtbetrag ohne Umsatzsteuer',
      totals.netCents,
      totals.linesCents - (totals.allowancesCents ?? 0) + (totals.chargesCents ?? 0),
    )
  }

  if (totals.taxGiven !== undefined) {
    found(
      'BR-CO-15',
      `Die Umsatzsteuer der ganzen Rechnung steht ${String(totals.taxGiven)}-mal in der Datei, erlaubt ist sie einmal.`,
    )
  }

  if (totals.taxWithoutCurrency === true) {
    found(
      'BR-CO-15',
      `Bei der Umsatzsteuer der ganzen Rechnung fehlt die Währung. Der Rechnungssteller muss am Betrag currencyID="${currency}" angeben.`,
    )
  }

  if (legible('BT-110', 'BT-117')) {
    const due = sum(invoice.taxes.map((tax) => tax.taxCents))

    if (totals.taxCents !== null) {
      addsUp('BR-CO-14', 'Die Umsatzsteuer', totals.taxCents, due)
    } else if (due !== 0) {
      found('BR-CO-14', `Die Summe der Umsatzsteuer fehlt, rechnerisch sind es ${money(due)}.`)
    }

    // Left out it may mean that there is none, which only its breakdown says.
    if (totals.netCents !== null && (totals.taxCents !== null || due === 0)) {
      addsUp(
        'BR-CO-15',
        'Der Gesamtbetrag mit Umsatzsteuer',
        totals.grossCents,
        totals.netCents + (totals.taxCents ?? 0),
      )
    }
  } else if (totals.netCents !== null && totals.taxCents !== null) {
    addsUp(
      'BR-CO-15',
      'Der Gesamtbetrag mit Umsatzsteuer',
      totals.grossCents,
      totals.netCents + totals.taxCents,
    )
  }

  if (totals.grossCents !== null && !unreadable.has('BT-113') && !unreadable.has('BT-114')) {
    addsUp(
      'BR-CO-16',
      'Der Zahlbetrag',
      totals.payableCents,
      totals.grossCents - (totals.prepaidCents ?? 0) + (totals.roundingCents ?? 0),
    )
  }

  const sums = taxedSums(invoice)

  if (invoice.taxes.length === 0) {
    found('BR-CO-18', 'Die Aufstellung der Umsatzsteuer nach Steuersätzen fehlt.')
  } else {
    breakdownFindings(invoice, sums, found)
  }

  for (const [place, tax] of invoice.taxes.entries()) {
    taxFindings(invoice, tax, sums, unreadable, (term) => isUnread(term, place), money, found)
  }

  for (const payment of invoice.payments) {
    asks('BR-49', payment.means, 'Eine Zahlungsweise ist ohne ihren Code angegeben.')

    if (payment.means !== null && transfers.has(payment.means) && payment.iban === null) {
      found('BR-61', 'Für die Überweisung fehlt die Kontonummer.')
    }
  }

  if (invoice.specification?.includes('xrechnung') === true) {
    germanFindings(invoice, found)
  }

  return findings
}

type IsUnread = (term: string, place: number) => boolean

/** Whether the breakdown has a row for every way of being taxed, and one only where there is one rate. */
function breakdownFindings(
  invoice: ReceivedInvoice,
  sums: ReadonlyMap<string, number>,
  found: (rule: string, text: string) => void,
): void {
  const rows = new Map<string, number>()

  for (const { category } of invoice.taxes) {
    if (category !== null) {
      rows.set(category, (rows.get(category) ?? 0) + 1)
    }
  }

  for (const category of new Set(
    [...invoice.lines, ...invoice.allowances].map((each) => each.category),
  )) {
    const label = category === null ? undefined : labelOf(category)

    if (category !== null && label !== undefined && !rows.has(category)) {
      found(
        `BR-${familyOf(category)}-01`,
        `In der Aufstellung der Umsatzsteuer fehlt die Zeile „${label}“.`,
      )
    }
  }

  for (const [category, count] of rows) {
    const label = labelOf(category)

    if (label !== undefined && count > 1 && !withTax.has(category)) {
      found(
        `BR-${familyOf(category)}-01`,
        `Die Aufstellung der Umsatzsteuer hat ${String(count)} Zeilen „${label}“, erlaubt ist eine.`,
      )
    }
  }

  rateFindings(invoice, sums, found)
}

/** Whether every rate the lines are taxed at has its row in the breakdown, and no more than one. */
function rateFindings(
  invoice: ReceivedInvoice,
  sums: ReadonlyMap<string, number>,
  found: (rule: string, text: string) => void,
): void {
  const rows = new Map<string, number>()
  // Without its rate a row may be the one that seems to be missing.
  const open = new Set(
    invoice.taxes.filter((tax) => rateOf(tax.rate) === null).map((tax) => tax.category),
  )

  const named = new Set(invoice.taxes.map((tax) => tax.category))

  for (const tax of invoice.taxes.filter((each) => rateOf(each.rate) !== null)) {
    rows.set(taxedAt(tax), (rows.get(taxedAt(tax)) ?? 0) + 1)
  }

  for (const [key, count] of [...rows, ...[...sums.keys()].map((each) => [each, 0] as const)]) {
    const [category = '', rate = '0'] = key.split(' ')
    const missing = count === 0 && !rows.has(key) && rate !== '0' && !open.has(category)

    if (withTax.has(category) && named.has(category) && (count > 1 || missing)) {
      found(
        `BR-${familyOf(category)}-08`,
        missing
          ? `In der Aufstellung der Umsatzsteuer fehlt der Satz ${rate.replace('.', ',')} %.`
          : `Die Aufstellung der Umsatzsteuer hat mehrere Zeilen zu ${rate.replace('.', ',')} %, erlaubt ist eine.`,
      )
    }
  }
}

function lineFindings(
  line: InvoiceLine,
  index: number,
  isUnread: IsUnread,
  found: (rule: string, text: string) => void,
): void {
  const name = `Position ${said(line.number ?? String(index + 1), 20)}`

  if (line.number === null) {
    found('BR-21', `${name} hat keine Nummer.`)
  }

  if (line.quantity === null && !isUnread('BT-129', index)) {
    found('BR-22', `${name} hat keine Menge.`)
  }

  if (line.unit === null) {
    found('BR-23', `${name} hat keine Einheit.`)
  }

  if (line.netCents === null && !isUnread('BT-131', index)) {
    found('BR-24', `${name} hat keinen Betrag.`)
  }

  if (line.name === null) {
    found('BR-25', `${name} sagt nicht, was geliefert oder geleistet wurde.`)
  }

  if (line.unitPrice === null) {
    if (!isUnread('BT-146', index)) {
      found('BR-26', `${name} hat keinen Einzelpreis.`)
    }
  } else if (line.unitPrice.startsWith('-') && /[1-9]/.test(line.unitPrice)) {
    found('BR-27', `${name} hat einen negativen Einzelpreis.`)
  }

  if (line.category === null) {
    found('BR-CO-04', `${name} sagt nicht, wie sie besteuert wird.`)
  } else if (labelOf(line.category) === undefined) {
    found(
      'BR-CL-18',
      `${name} nennt eine Art der Umsatzsteuer, die es nicht gibt: „${said(line.category, 20)}“.`,
    )
  } else if (line.category === 'S' && !isUnread('BT-152', index) && (rateOf(line.rate) ?? 0) <= 0) {
    found('BR-S-05', `${name} hat den normalen Steuersatz und nennt dafür keinen über 0 %.`)
  }
}

function taxFindings(
  invoice: ReceivedInvoice,
  tax: InvoiceTax,
  sums: ReadonlyMap<string, number>,
  unreadable: ReadonlySet<string>,
  isUnread: (term: string) => boolean,
  money: (cents: number) => string,
  found: (rule: string, text: string) => void,
): void {
  const category = tax.category
  const rate = rateOf(tax.rate)

  const amounts = (name: string) => {
    if (tax.taxableCents === null && !isUnread('BT-116')) {
      found('BR-45', `${name} nennt keinen Betrag, auf den die Steuer anfällt.`)
    }

    if (tax.taxCents === null && !isUnread('BT-117')) {
      found('BR-46', `${name} nennt keine Steuer.`)
    }

    if (tax.taxableCents !== null && tax.taxCents !== null && rate !== null) {
      // Rounded without its sign: half a cent given back goes the way of one asked for.
      const due =
        Math.sign(tax.taxableCents) * Math.round((Math.abs(tax.taxableCents) * rate) / 100)
      const off = Math.abs(tax.taxCents - due)

      // The standard leaves a whole unit of the currency for the way it was
      // rounded, in CII that unit itself as well. The standard rate has a rule of
      // its own beside it, which stops short of the unit in both; and a rate of
      // nothing leaves only what rounds to nothing, half a unit given back as well.
      const wholeUnit = invoice.syntax === 'cii' && rate !== 0

      const wrong =
        rate === 0
          ? Math.round(tax.taxCents / 100) !== 0
          : off >= 100 && (!wholeUnit || category === 'S' || off > 100)

      if (wrong) {
        found(
          wholeUnit && off === 100 ? 'BR-S-09' : 'BR-CO-17',
          `${name} ergibt auf ${money(tax.taxableCents)} eine Steuer von ${money(due)}, angegeben sind ${money(tax.taxCents)}.`,
        )
      }
    }
  }

  if (category === null) {
    found('BR-47', 'Eine Zeile der Umsatzsteuer sagt nicht, welche Art von Steuer sie ist.')
    amounts('Eine Zeile der Umsatzsteuer')

    return
  }

  const label = labelOf(category)

  if (label === undefined) {
    found('BR-CL-18', `Eine Art der Umsatzsteuer gibt es nicht: „${said(category, 20)}“.`)
    amounts(`Die Zeile „${said(category, 20)}“`)

    return
  }

  const name =
    category === 'S' && rate !== null
      ? `Der Steuersatz ${String(rate).replace('.', ',')} %`
      : `Die Zeile „${label}“`

  if (tax.rate === null && category !== 'O' && !isUnread('BT-119')) {
    found('BR-48', `${name} der Umsatzsteuer nennt keinen Satz.`)
  }

  amounts(name)

  if (category === 'S' && rate !== null && rate <= 0) {
    found(
      'BR-S-05',
      rate === 0
        ? 'Ein Steuersatz von 0 % ist als normaler Steuersatz angegeben.'
        : `${name} ist kleiner als 0 %.`,
    )
  }

  if (!withTax.has(category)) {
    if (rate !== null && rate !== 0) {
      found(`BR-${familyOf(category)}-05`, `${name} nennt einen Steuersatz über 0 %.`)
    }

    if (tax.taxCents !== null && tax.taxCents !== 0) {
      found(`BR-${familyOf(category)}-09`, `${name} weist trotzdem eine Steuer aus.`)
    }
  }

  if (withoutTax.has(category) && tax.exemption === null) {
    found(`BR-${familyOf(category)}-10`, `${name} nennt keinen Grund, warum keine Steuer anfällt.`)
  }

  if (!withoutTax.has(category) && tax.exemption !== null) {
    found(
      `BR-${familyOf(category)}-10`,
      `${name} nennt einen Grund für eine Befreiung, obwohl es keine ist.`,
    )
  }

  if (
    (category === 'AE' || category === 'K') &&
    (invoice.seller.vatId ??
      invoice.representativeVatId ??
      (category === 'AE' ? invoice.seller.taxNumber : null)) === null
  ) {
    found(
      `BR-${familyOf(category)}-02`,
      `${name} verlangt die ${category === 'AE' ? 'Steuernummer oder ' : ''}USt-IdNr. des Rechnungsstellers.`,
    )
  }

  if (
    (category === 'AE' || category === 'K') &&
    invoice.buyer.vatId === null &&
    (category === 'K' || invoice.buyer.registration === null)
  ) {
    found(
      `BR-${familyOf(category)}-02`,
      `${name} verlangt die USt-IdNr.${category === 'AE' ? ' oder Registernummer' : ''} des Rechnungsempfängers.`,
    )
  }

  if (
    tax.taxableCents === null ||
    ['BT-92', 'BT-96', 'BT-99', 'BT-103', 'BT-119', 'BT-131', 'BT-152'].some((term) =>
      unreadable.has(term),
    )
  ) {
    return
  }

  const due = sums.get(taxedAt(tax)) ?? 0

  // The sums of a rate may differ by a whole unit of the currency as well; what
  // is not taxed adds up to the cent.
  if (Math.abs(tax.taxableCents - due) >= (withTax.has(category) ? 100 : 1)) {
    found(
      `BR-${familyOf(category)}-08`,
      `${name} rechnet mit ${money(tax.taxableCents)}, die Positionen dazu ergeben ${money(due)}.`,
    )
  }
}

/** The name the rules of a category carry, which differs from its code for three of them. */
function familyOf(category: string): string {
  return { K: 'IC', L: 'IG', M: 'IP' }[category] ?? category
}

/** The categories for which a seller names the tax number it is registered under (BR-DE-16). */
const registered = new Set(['S', 'Z', 'E', 'AE', 'K', 'G', 'L', 'M'])

/** What XRechnung asks for beyond the standard, its rules BR-DE. */
function germanFindings(
  invoice: ReceivedInvoice,
  found: (rule: string, text: string) => void,
): void {
  const { seller, buyer } = invoice
  const contact = (party: InvoiceParty) =>
    party.contactName !== null || party.phone !== null || party.email !== null

  if (invoice.payments.length === 0) {
    found('BR-DE-1', 'Es fehlt, wie zu zahlen ist.')
  }

  if (!contact(seller)) {
    found('BR-DE-2', 'Der Ansprechpartner des Rechnungsstellers fehlt.')
  } else {
    if (seller.contactName === null) {
      found('BR-DE-5', 'Der Name des Ansprechpartners beim Rechnungssteller fehlt.')
    }

    if (seller.phone === null) {
      found('BR-DE-6', 'Die Telefonnummer des Ansprechpartners beim Rechnungssteller fehlt.')
    }

    if (seller.email === null) {
      found('BR-DE-7', 'Die E-Mail-Adresse des Ansprechpartners beim Rechnungssteller fehlt.')
    }
  }

  if (seller.city === null) {
    found('BR-DE-3', 'Der Ort des Rechnungsstellers fehlt.')
  }

  if (seller.postalCode === null) {
    found('BR-DE-4', 'Die Postleitzahl des Rechnungsstellers fehlt.')
  }

  if (buyer.city === null) {
    found('BR-DE-8', 'Der Ort des Rechnungsempfängers fehlt.')
  }

  if (buyer.postalCode === null) {
    found('BR-DE-9', 'Die Postleitzahl des Rechnungsempfängers fehlt.')
  }

  if (invoice.buyerReference === null) {
    found('BR-DE-15', 'Die Käuferreferenz fehlt, bei Behörden die Leitweg-ID.')
  }

  if (
    seller.vatId === null &&
    seller.taxNumber === null &&
    invoice.representativeVatId === null &&
    [...invoice.taxes, ...invoice.lines, ...invoice.allowances].some(
      ({ category }) => category !== null && registered.has(category),
    )
  ) {
    found('BR-DE-16', 'Der Rechnungssteller nennt weder seine Steuernummer noch seine USt-IdNr.')
  }
}

/** The values a file may write so that they say nothing, by their business term. */
const termLabels: Readonly<Record<string, string>> = {
  'BT-2': 'Das Rechnungsdatum',
  'BT-9': 'Das Fälligkeitsdatum',
  'BT-26': 'Das Datum einer früheren Rechnung',
  'BT-72': 'Der Tag der Lieferung',
  'BT-73': 'Der Anfang des Leistungszeitraums',
  'BT-74': 'Das Ende des Leistungszeitraums',
  'BT-92': 'Der Betrag eines Nachlasses',
  'BT-96': 'Der Steuersatz eines Nachlasses',
  'BT-99': 'Der Betrag eines Zuschlags',
  'BT-103': 'Der Steuersatz eines Zuschlags',
  'BT-106': 'Die Summe der Positionen',
  'BT-107': 'Die Summe der Nachlässe',
  'BT-108': 'Die Summe der Zuschläge',
  'BT-109': 'Der Gesamtbetrag ohne Umsatzsteuer',
  'BT-110': 'Die Umsatzsteuer',
  'BT-112': 'Der Gesamtbetrag mit Umsatzsteuer',
  'BT-113': 'Der schon gezahlte Betrag',
  'BT-114': 'Der Rundungsbetrag',
  'BT-125': 'Ein Anhang',
  'BT-115': 'Der Zahlbetrag',
  'BT-116': 'Ein Betrag, auf den Umsatzsteuer anfällt',
  'BT-117': 'Ein Betrag der Umsatzsteuer',
  'BT-119': 'Ein Steuersatz',
  'BT-129': 'Die Menge einer Position',
  'BT-131': 'Der Betrag einer Position',
  'BT-146': 'Der Einzelpreis einer Position',
  'BT-149': 'Die Preiseinheit einer Position',
  'BT-152': 'Der Steuersatz einer Position',
}
