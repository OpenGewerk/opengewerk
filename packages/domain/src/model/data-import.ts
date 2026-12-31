import {
  dayOfCell,
  type IsoDate,
  type TableField,
  tableLimits,
  tableNameKey,
  type TableRecord,
} from '@opengewerk/platform-domain'

import { countryProblem } from './address.js'
import { articleProblems, priceCentsMax } from './article.js'
import type { Permission } from './authorization.js'
import { type CustomerKind, customerKinds } from './customer.js'
import { type LineUnit, lumpSumPriceBaseProblem, priceBases } from './document-line.js'
import { type InstallationKind, installationKindLabel, installationKinds } from './installation.js'
import { lineUnitLabel, valueWords } from './value-words.js'

/**
 * Master data from a table and back into one (#349): what a list of
 * customers, sites, installations or articles may hold, what a row of it
 * becomes, and which of them are there already. Pure, so that the preview, the
 * import and a form that warns of a double all ask the same question.
 *
 * A row refers to a customer by his name and to a site by its designation:
 * that is what the lists people keep hold. Where a name fits two, the address
 * beside it says which, as a list of our own has it, and without one the row
 * is refused rather than hung on one of them.
 *
 * In the order a business moves in: what hangs on something comes behind it.
 */
export const importKinds = ['customers', 'sites', 'contacts', 'installations', 'articles'] as const

export type ImportKind = (typeof importKinds)[number]

export const isImportKind = (value: unknown): value is ImportKind =>
  importKinds.some((kind) => kind === value)

export interface ImportKindWords {
  readonly title: string
  /** "3 Kunden" */
  readonly one: string
  readonly many: string
  /**
   * What somebody needs to take such a list over, all of them: beside the
   * writing also the reading of what a row is compared with and hangs on,
   * since the preview says what is there already, by its name.
   */
  readonly write: readonly Permission[]
  /** And to take it away. */
  readonly read: Permission
  readonly fields: readonly TableField[]
}

const address: readonly TableField[] = [
  {
    key: 'street',
    label: 'Straße',
    names: ['Anschrift', 'Adresse', 'Straße und Hausnummer'],
  },
  { key: 'houseNumber', label: 'Hausnummer', names: ['Hausnr', 'Hausnr.', 'Nr.'] },
  { key: 'postalCode', label: 'PLZ', names: ['Postleitzahl'] },
  { key: 'city', label: 'Ort', names: ['Stadt', 'Wohnort'] },
  { key: 'country', label: 'Land', names: ['Ländercode', 'Länderkürzel'] },
]

const contact: readonly TableField[] = [
  { key: 'givenName', label: 'Vorname Ansprechpartner', names: ['Vorname'] },
  { key: 'familyName', label: 'Nachname Ansprechpartner', names: ['Nachname', 'Ansprechpartner'] },
  { key: 'contactEmail', label: 'E-Mail Ansprechpartner' },
  { key: 'contactPhone', label: 'Telefon Ansprechpartner' },
]

const customerName = ['Kundenname', 'Firma', 'Name des Kunden']

/** What a row hangs on, with the address that tells two of one name apart. */
const ofCustomer: readonly TableField[] = [
  { key: 'customer', label: 'Kunde', names: customerName, required: true },
  { key: 'customerAddress', label: 'Anschrift des Kunden' },
]
const siteAddress: TableField = { key: 'siteAddress', label: 'Anschrift des Objekts' }

export const importKindWords: Readonly<Record<ImportKind, ImportKindWords>> = {
  customers: {
    title: 'Kunden',
    one: 'Kunde',
    many: 'Kunden',
    write: ['customer.create', 'customer.read'],
    read: 'customer.read',
    fields: [
      { key: 'name', label: 'Name', names: [...customerName, 'Kunde'], required: true },
      { key: 'kind', label: 'Art', names: ['Kundenart', 'Kundentyp', 'Typ'] },
      { key: 'email', label: 'E-Mail', names: ['Mail', 'E-Mail-Adresse'] },
      { key: 'phone', label: 'Telefon', names: ['Telefonnummer', 'Tel', 'Tel.', 'Mobil'] },
      ...address,
      { key: 'vatId', label: 'USt-IdNr.', names: ['USt-ID', 'UStID', 'Umsatzsteuer-ID'] },
      { key: 'notes', label: 'Notizen', names: ['Notiz', 'Bemerkung', 'Bemerkungen'] },
      ...contact,
    ],
  },
  sites: {
    title: 'Objekte',
    one: 'Objekt',
    many: 'Objekte',
    write: ['site.write', 'site.read', 'customer.read'],
    read: 'site.read',
    fields: [
      ...ofCustomer,
      { key: 'designation', label: 'Bezeichnung', names: ['Objekt', 'Name'], required: true },
      ...address,
      { key: 'notes', label: 'Notizen', names: ['Notiz', 'Bemerkung', 'Bemerkungen'] },
    ],
  },
  contacts: {
    title: 'Ansprechpartner',
    one: 'Ansprechpartner',
    many: 'Ansprechpartner',
    write: ['customer.write', 'customer.read', 'site.read'],
    read: 'customer.read',
    fields: [
      ...ofCustomer,
      { key: 'site', label: 'Objekt' },
      siteAddress,
      { key: 'givenName', label: 'Vorname' },
      { key: 'familyName', label: 'Nachname', names: ['Name'], required: true },
      { key: 'role', label: 'Funktion', names: ['Position', 'Rolle'] },
      { key: 'contactEmail', label: 'E-Mail', names: ['Mail', 'E-Mail-Adresse'] },
      { key: 'contactPhone', label: 'Telefon', names: ['Telefonnummer', 'Festnetz'] },
      { key: 'contactMobile', label: 'Mobil', names: ['Mobilnummer', 'Handy'] },
    ],
  },
  installations: {
    title: 'Anlagen',
    one: 'Anlage',
    many: 'Anlagen',
    write: ['installation.write', 'installation.read', 'site.read', 'customer.read'],
    read: 'installation.read',
    fields: [
      ...ofCustomer,
      { key: 'site', label: 'Objekt', required: true },
      siteAddress,
      { key: 'kind', label: 'Art', names: ['Anlagenart', 'Typ'], required: true },
      { key: 'designation', label: 'Bezeichnung', names: ['Anlage', 'Name'], required: true },
      { key: 'manufacturer', label: 'Hersteller' },
      { key: 'model', label: 'Modell' },
      { key: 'serialNumber', label: 'Seriennummer', names: ['Seriennr', 'Seriennr.'] },
      { key: 'commissionedOn', label: 'Inbetriebnahme', names: ['Inbetriebnahme am'] },
      { key: 'warrantyEndsOn', label: 'Gewährleistung bis' },
      { key: 'notes', label: 'Notizen', names: ['Notiz', 'Bemerkung', 'Bemerkungen'] },
    ],
  },
  articles: {
    title: 'Artikel',
    one: 'Artikel',
    many: 'Artikel',
    write: ['article.write', 'article.read'],
    read: 'article.read',
    fields: [
      {
        key: 'number',
        label: 'Nummer',
        names: ['Artikelnummer', 'Artikelnr', 'Art.-Nr.'],
        required: true,
      },
      {
        key: 'designation',
        label: 'Bezeichnung',
        names: ['Artikel', 'Name', 'Kurztext'],
        required: true,
      },
      { key: 'unit', label: 'Einheit', names: ['ME', 'Mengeneinheit'], required: true },
      {
        key: 'price',
        label: 'Verkaufspreis netto',
        names: ['Verkaufspreis', 'VK', 'Preis', 'VK netto'],
      },
      { key: 'priceBase', label: 'Preiseinheit', names: ['PE', 'Preis je', 'Preis pro'] },
      { key: 'description', label: 'Beschreibung', names: ['Langtext'] },
      { key: 'ean', label: 'EAN', names: ['GTIN'] },
      { key: 'groupOfGoods', label: 'Warengruppe' },
    ],
  },
}

// --- A row as values ------------------------------------------------------------------------

/** What a row becomes: the columns of its record, and a contact beside a customer. */
export interface ImportValues {
  readonly [column: string]: string | number | boolean | null
}

/** Why a row cannot be taken over, in a sentence for whoever keeps the list. */
class RowProblem extends Error {}

const kindWords: readonly (readonly [string, CustomerKind])[] = [
  ['privat', 'private'],
  ['privatkunde', 'private'],
  ['firma', 'business'],
  ['firmenkunde', 'business'],
  ['geschäftskunde', 'business'],
  ['gewerbe', 'business'],
  ['gewerbekunde', 'business'],
  ['unternehmen', 'business'],
  ['hausverwaltung', 'property_management'],
  ['generalunternehmer', 'general_contractor'],
]

/** The legal forms a name of a business ends with or holds. */
const legalForm =
  /(^|[\s.,&])(gmbh|ag|kg|kgaa|ohg|ug|gbr|se|eg|partg|mbb|e\.?\s?k\.?|e\.?\s?v\.?)($|[\s.,)&])/iu

const unitWords: Readonly<Record<LineUnit, readonly string[]>> = {
  piece: ['stück', 'stk', 'st', 'stck'],
  hour: ['stunde', 'stunden', 'std', 'h'],
  day: ['tag', 'tage'],
  metre: ['meter', 'm', 'lfm', 'lfdm'],
  square_metre: ['quadratmeter', 'm2', 'm²', 'qm'],
  cubic_metre: ['kubikmeter', 'm3', 'm³', 'cbm'],
  kilogram: ['kilogramm', 'kg'],
  litre: ['liter', 'l', 'ltr'],
  package: ['paket', 'pak', 'pack', 'packung', 've', 'pkg'],
  flat_rate: ['pauschal', 'pauschale', 'psch', 'pau'],
}

const countryWords: Readonly<Record<string, string>> = {
  deutschland: 'DE',
  germany: 'DE',
  d: 'DE',
  österreich: 'AT',
  austria: 'AT',
  a: 'AT',
  schweiz: 'CH',
  switzerland: 'CH',
}

const longest = 200
/** A longer cell has lost its end before it comes here (`cellText`). */
const longestNotes = tableLimits.cellLength

/** A text of a row, or null where the cell is empty or has no column. */
function textOf(record: TableRecord, key: string, label: string, most = longest): string | null {
  const cell = record.values[key] ?? ''
  const text = cell.trim()

  if (text.length > most || cell.length > tableLimits.cellLength) {
    throw new RowProblem(`„${label}“ hat mehr als ${most.toLocaleString('de-DE')} Zeichen.`)
  }

  return text === '' ? null : text
}

function needed(record: TableRecord, key: string, label: string): string {
  const text = textOf(record, key, label)

  if (text === null) {
    throw new RowProblem(`„${label}“ fehlt.`)
  }

  return text
}

function emailOf(record: TableRecord, key: string): string | null {
  const text = textOf(record, key, 'E-Mail')

  if (
    text !== null &&
    !/^[^\s\p{Cc}@<>",;]+@[^\s\p{Cc}@<>"',;.]+(?:\.[^\s\p{Cc}@<>"',;.]+)+$/u.test(text)
  ) {
    throw new RowProblem(
      /\p{Cc}/u.test(text)
        ? `„${text.replace(/\p{Cc}/gu, '')}“ enthält ein unsichtbares Zeichen und muss neu eingetippt werden.`
        : `„${text}“ ist keine E-Mail-Adresse.`,
    )
  }

  return text
}

function dayOf(record: TableRecord, key: string, label: string): IsoDate | null {
  const text = textOf(record, key, label)
  const day = text === null ? null : dayOfCell(text)

  if (text !== null && day === null) {
    throw new RowProblem(`„${label}“ ist kein Tag: „${text}“. Geschrieben wird 02.10.2026.`)
  }

  return day
}

/**
 * The postal code. A spreadsheet that takes it for a number drops the nought
 * of "01067": four digits in Germany are that, and without a country they may
 * as well be a place in Austria.
 */
function postalCodeOf(record: TableRecord, country: string | null): string | null {
  const text = textOf(record, 'postalCode', 'PLZ')

  if (text === null || !/^\d{4}$/.test(text) || (country !== null && country !== 'DE')) {
    return text
  }

  if (country === null) {
    throw new RowProblem(
      `Die PLZ „${text}“ hat nur vier Ziffern. Vielleicht fehlt vorne die Null, sonst braucht die Tabelle eine Spalte „Land“.`,
    )
  }

  return `0${text}`
}

/**
 * The address of a row. Many lists hold street and number in one column: where
 * none is given for the number, the one at the end of the street is it.
 */
function addressOf(record: TableRecord): ImportValues {
  let street = textOf(record, 'street', 'Straße')
  let houseNumber = textOf(record, 'houseNumber', 'Hausnummer')
  // As little street as leaves a number behind, or "Kai 12 / 14" would end in the 14 alone.
  const together = /^(.*?\D)\s+(\d+\s?[a-zA-Z]?(?:\s?[-/]\s?\d+\s?[a-zA-Z]?)?)$/.exec(street ?? '')

  if (houseNumber === null && together !== null) {
    street = (together[1] ?? '').trim()
    houseNumber = together[2] ?? null
  }

  const said = textOf(record, 'country', 'Land')
  const country = said === null ? 'DE' : (countryWords[said.toLowerCase()] ?? said.toUpperCase())
  const problem = countryProblem(country)

  if (problem !== null) {
    throw new RowProblem(problem)
  }

  return {
    street,
    houseNumber,
    postalCode: postalCodeOf(record, said === null ? null : country),
    city: textOf(record, 'city', 'Ort'),
    country,
  }
}

function customerKindOf(record: TableRecord, name: string): CustomerKind {
  const said = textOf(record, 'kind', 'Art')?.toLowerCase() ?? null

  if (said === null) {
    return textOf(record, 'vatId', 'USt-IdNr.') !== null || legalForm.test(name)
      ? 'business'
      : 'private'
  }

  const labels = valueWords['customers']?.['kind'] ?? {}
  const found =
    customerKinds.find((kind) => kind === said || labels[kind]?.toLowerCase() === said) ??
    kindWords.find(([word]) => word === said)?.[1]

  if (found === undefined) {
    throw new RowProblem(
      `Die Art „${said}“ gibt es nicht. Möglich sind Privat, Firma, Hausverwaltung und Generalunternehmer.`,
    )
  }

  return found
}

function contactOf(record: TableRecord): ImportValues {
  return {
    givenName: textOf(record, 'givenName', 'Vorname'),
    familyName: textOf(record, 'familyName', 'Nachname'),
    contactEmail: emailOf(record, 'contactEmail'),
    contactPhone: textOf(record, 'contactPhone', 'Telefon'),
  }
}

/** The person beside a customer: none, or one with a name, and never dropped without a word. */
function personOf(record: TableRecord): ImportValues {
  const person = contactOf(record)

  if (person['familyName'] === null && Object.values(person).some((value) => value !== null)) {
    throw new RowProblem(
      'Beim Ansprechpartner fehlt der Nachname. Soll er nicht mit, bleiben seine Spalten auf „Nicht übernehmen“.',
    )
  }

  return person
}

/** "1.250" and "0.125": a thousand with its point, or a price with three places. */
const twoWays = /^\d{1,3}\.\d{3}$/

/**
 * A price as a list writes it, "1.234,56", "12.5" or "12,50 €", in cents; null
 * for one that reads two ways. Nobody sees a price a hundred times too high in
 * a list of thousands.
 */
export function centsOfCell(text: string): number | null {
  const plain = text.replace(/[\s€]|EUR/gi, '')
  const german =
    !twoWays.test(plain) && /^\d{1,3}(\.\d{3})+(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(plain)
  const programmed = /^\d+\.\d{1,2}$/.test(plain)

  if (!german && !programmed) {
    return null
  }

  const [whole = '', rest = ''] = german ? plain.replaceAll('.', '').split(',') : plain.split('.')

  return Number(whole) * 100 + Number(rest.padEnd(2, '0').slice(0, 2))
}

function articleOf(record: TableRecord): ImportValues {
  const unitText = needed(record, 'unit', 'Einheit')
  const unitKey = unitText.toLowerCase().replace(/\.$/, '')
  const unit = (Object.keys(unitWords) as LineUnit[]).find(
    (each) =>
      each === unitKey ||
      lineUnitLabel[each].toLowerCase() === unitKey ||
      unitWords[each].includes(unitKey),
  )

  if (unit === undefined) {
    throw new RowProblem(
      `Die Einheit „${unitText}“ gibt es nicht. Möglich sind zum Beispiel Stück, Meter, Stunde und Paket.`,
    )
  }

  const priced = textOf(record, 'price', 'Verkaufspreis netto')
  const priceCents = priced === null ? null : centsOfCell(priced)

  if (priced !== null && priceCents === null) {
    throw new RowProblem(
      twoWays.test(priced.replace(/[\s€]|EUR/gi, ''))
        ? `„${priced}“ ist nicht eindeutig: Der Punkt kann Tausender oder Cent trennen. Bitte mit Komma und ohne Tausenderpunkt schreiben.`
        : `„${priced}“ ist kein Preis.`,
    )
  }

  if (priceCents !== null && priceCents > priceCentsMax) {
    throw new RowProblem(`„${priced ?? ''}“ ist zu hoch: Ein Preis geht bis 999.999,99 €.`)
  }

  const per = textOf(record, 'priceBase', 'Preiseinheit')
  const priceBase = per === null ? 1 : priceBases.find((each) => String(each) === per)

  if (priceBase === undefined) {
    throw new RowProblem(
      `„${per ?? ''}“ ist keine Preiseinheit. Ein Preis gilt je ${priceBases.join(', ').replace(/, (?=\d+$)/, ' oder ')}.`,
    )
  }

  const lump = lumpSumPriceBaseProblem({ unit, priceBase })

  if (lump !== null) {
    throw new RowProblem(lump)
  }

  const article = {
    number: needed(record, 'number', 'Nummer'),
    designation: needed(record, 'designation', 'Bezeichnung'),
    unit,
    description: textOf(record, 'description', 'Beschreibung', longestNotes),
    ean: textOf(record, 'ean', 'EAN'),
    groupOfGoods: textOf(record, 'groupOfGoods', 'Warengruppe'),
  }
  const [problem] = Object.values(articleProblems(article))

  if (problem !== undefined) {
    throw new RowProblem(problem)
  }

  return { ...article, priceCents, priceBase }
}

function installationKindOf(record: TableRecord): InstallationKind {
  const said = needed(record, 'kind', 'Art')
  const found = installationKinds.find(
    (kind) => kind === said || tableNameKey(installationKindLabel[kind]) === tableNameKey(said),
  )

  if (found === undefined) {
    throw new RowProblem(
      `Die Art „${said}“ gibt es nicht. Möglich sind ${Object.values(installationKindLabel).join(', ')}.`,
    )
  }

  return found
}

function valuesOf(kind: ImportKind, record: TableRecord): ImportValues {
  const notes = () => textOf(record, 'notes', 'Notizen', longestNotes)

  switch (kind) {
    case 'customers': {
      const name = needed(record, 'name', 'Name')
      const is = customerKindOf(record, name)

      return {
        name,
        kind: is,
        isBusiness: is !== 'private',
        email: emailOf(record, 'email'),
        phone: textOf(record, 'phone', 'Telefon'),
        ...addressOf(record),
        vatId: textOf(record, 'vatId', 'USt-IdNr.')?.replace(/\s/g, '') ?? null,
        notes: notes(),
        ...personOf(record),
      }
    }
    case 'contacts':
      return {
        ...contactOf(record),
        familyName: needed(record, 'familyName', 'Nachname'),
        role: textOf(record, 'role', 'Funktion'),
        contactMobile: textOf(record, 'contactMobile', 'Mobil'),
        atSite: textOf(record, 'site', 'Objekt') !== null,
      }
    case 'sites':
      return {
        designation: needed(record, 'designation', 'Bezeichnung'),
        ...addressOf(record),
        notes: notes(),
      }
    case 'installations':
      return {
        kind: installationKindOf(record),
        designation: needed(record, 'designation', 'Bezeichnung'),
        manufacturer: textOf(record, 'manufacturer', 'Hersteller'),
        model: textOf(record, 'model', 'Modell'),
        serialNumber: textOf(record, 'serialNumber', 'Seriennummer'),
        commissionedOn: dayOf(record, 'commissionedOn', 'Inbetriebnahme'),
        warrantyEndsOn: dayOf(record, 'warrantyEndsOn', 'Gewährleistung bis'),
        notes: notes(),
      }
    case 'articles':
      return articleOf(record)
  }
}

// --- Doubles --------------------------------------------------------------------------------

/** What a customer is recognised by, from a record, a row of a list or a form. */
export interface CustomerTraits {
  readonly name: string
  readonly email?: string | null
  readonly phone?: string | null
  readonly street?: string | null
  readonly houseNumber?: string | null
  readonly postalCode?: string | null
}

/**
 * A name without what people write now and then: the legal form, the form of
 * address, the order of the words. One that is nothing else stays as it is.
 */
function nameKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(new RegExp(legalForm.source, 'giu'), ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) =>
        word !== '' && !['familie', 'herr', 'frau', 'fam', 'und', 'co', 'mbh'].includes(word),
    )

  return (words.length === 0 ? name.trim().toLowerCase().split(/\s+/) : words).sort().join(' ')
}

/** The digits of a number as it is dialled from here: "+49 40 123", "+49 (0)40 123" and "040 123" are one. */
function phoneKey(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/[^\d+]/g, '').replace(/^(\+49|0049)0?/, '0')

  return digits.length < 6 ? '' : digits
}

/** "Hafenstr. 12" and "Hafenstraße 12" at the same postal code are one place; '' where the address says too little. */
function placeKey(traits: Pick<CustomerTraits, 'street' | 'houseNumber' | 'postalCode'>): string {
  const street = addressKey(`${traits.street ?? ''} ${traits.houseNumber ?? ''}`)

  return street === '' || (traits.postalCode ?? '') === ''
    ? ''
    : `${traits.postalCode ?? ''} ${street}`
}

const emailKey = (email: string | null | undefined): string => (email ?? '').trim().toLowerCase()

/** What makes two customers the same, worked out once for each. */
interface CustomerKeys {
  readonly email: string
  readonly phone: string
  readonly place: string
  readonly name: string
  readonly words: ReadonlySet<string>
}

/** As much of a text as the import takes of one. */
const startOf = (text: string | null | undefined): string => (text ?? '').slice(0, longest)

/**
 * By the start of each text: one entered elsewhere may have a hundred
 * thousand characters, and to look a few hundred of those up stops the server.
 */
function customerKeys(traits: CustomerTraits): CustomerKeys {
  const name = nameKey(startOf(traits.name))

  return {
    email: emailKey(startOf(traits.email)),
    phone: phoneKey(startOf(traits.phone)),
    place: placeKey({
      street: startOf(traits.street),
      houseNumber: startOf(traits.houseNumber),
      postalCode: startOf(traits.postalCode),
    }),
    name,
    words: new Set(name.split(' ')),
  }
}

const within = (words: ReadonlySet<string>, others: ReadonlySet<string>): boolean =>
  [...words].every((word) => others.has(word))

/** One name that holds every word of the other: "Berg" and "Anna Berg". */
const alikeInName = (one: CustomerKeys, other: CustomerKeys): boolean =>
  within(one.words, other.words) || within(other.words, one.words)

/**
 * Whether two are likely the same customer (concept, section 2): the same
 * e-mail address or telephone number, or a name that is alike at the same
 * address, so that "Berg" and "Anna Berg" in one house are told and "Berg"
 * across town is not. Where one of them has no address to compare, the same
 * name is enough: nobody else could tell them apart either.
 */
export function likelySameCustomer(one: CustomerTraits, other: CustomerTraits): boolean {
  return likelySame(customerKeys(one), customerKeys(other))
}

/**
 * Finds those of many customers one is likely the same as. For a form that
 * asks with every letter: what the others are compared by is worked out once.
 */
export function likelyAmong<Row extends CustomerTraits>(
  customers: readonly Row[],
): (one: CustomerTraits) => readonly Row[] {
  const known = customers.map((row) => ({ row, keys: customerKeys(row) }))

  return (one) => {
    const own = customerKeys(one)

    return known.filter(({ keys }) => likelySame(own, keys)).map(({ row }) => row)
  }
}

function likelySame(own: CustomerKeys, theirs: CustomerKeys): boolean {
  return (
    (own.email !== '' && own.email === theirs.email) ||
    (own.phone !== '' && own.phone === theirs.phone) ||
    (own.place === '' || theirs.place === ''
      ? own.name !== '' && own.name === theirs.name
      : own.place === theirs.place && alikeInName(own, theirs))
  )
}

/** How many at one address a row is compared with by parts of their names, whatever words it has. */
const mostNeighbours = 300

/** The most words of a name whose parts are all remembered: 63 of them. */
const mostWords = 6

const isLong = ({ words }: CustomerKeys): boolean => words.size > mostWords

/** Every choice among the words of a name, in their order, with the whole of it; none for a long one. */
function partsOf(keys: CustomerKeys): readonly string[] {
  return isLong(keys)
    ? []
    : [...keys.words].reduce<string[]>(
        (parts, word) => [...parts, word, ...parts.map((part) => `${part} ${word}`)],
        [],
      )
}

interface Neighbour {
  readonly keys: CustomerKeys
  readonly said: string
}

/** Said where the names at one address are too many to be compared with all of them. */
const tooManyAlike =
  'An dieser Anschrift stehen sehr viele Kunden mit ähnlichem Namen. Nicht alle ließen sich vergleichen.'

/**
 * The customers there are, by what can make a new one the same. Asked for
 * every row of a list: a house with a thousand tenants is not compared
 * tenant by tenant. A name that is alike is a part of the other, and the
 * parts are remembered, so that it is found among any number. Only where one
 * of the two is a long name are they compared, those that share a
 * word, and where that is too many it is said.
 */
function knownCustomers() {
  const said = new Map<string, string>()
  const neighbours = new Map<string, Neighbour[]>()
  /** The lists that were full when one more would have been in them. */
  const cut = new Set<string>()
  const remember = (key: string, words: string) => {
    if (!said.has(key)) {
      said.set(key, words)
    }
  }
  /** The lists a name is looked for in: a short one only among the long ones, the parts know the rest. */
  const listsOf = (keys: CustomerKeys): readonly string[] =>
    [...keys.words].map((word) => `${isLong(keys) ? 'all' : 'long'} ${keys.place} ${word}`)
  /**
   * What is said about one at the same address with a word in common, by the
   * rarest word first. No more of them than one list has: a name of sixty
   * words everybody there shares would else be compared sixty times with each.
   */
  const amongNeighbours = (keys: CustomerKeys): string | undefined => {
    const lists = listsOf(keys)
    const wasCut = lists.some((list) => cut.has(list))
    const near = new Set<Neighbour>()
    const byWord = lists
      .map((list) => neighbours.get(list) ?? [])
      .toSorted((one, other) => one.length - other.length)

    for (const there of byWord) {
      for (const each of there) {
        if (near.size === mostNeighbours && (wasCut || !near.has(each))) {
          return tooManyAlike
        }

        if (!near.has(each) && alikeInName(keys, each.keys)) {
          return each.said
        }

        near.add(each)
      }
    }

    return wasCut ? tooManyAlike : undefined
  }

  return {
    keep(keys: CustomerKeys, words: string): void {
      if (keys.email !== '') {
        remember(`e ${keys.email}`, words)
      }

      if (keys.phone !== '') {
        remember(`p ${keys.phone}`, words)
      }

      if (keys.name !== '') {
        remember(`n ${keys.name}`, words)
        remember(`a ${keys.place} ${keys.name}`, words)
      }

      if (keys.place !== '' && keys.name !== '') {
        remember(`w ${keys.place} ${[...keys.words].join(' ')}`, words)

        for (const part of partsOf(keys)) {
          remember(`o ${keys.place} ${part}`, words)
        }
      }

      const neighbour = { keys, said: words }

      for (const word of keys.place === '' ? [] : keys.words) {
        for (const among of isLong(keys) ? ['all', 'long'] : ['all']) {
          const list = `${among} ${keys.place} ${word}`

          if ((neighbours.get(list)?.length ?? 0) < mostNeighbours) {
            add(neighbours, list, neighbour)
          } else {
            cut.add(list)
          }
        }
      }
    },
    /** What is said about the one this is likely the same as, or null. */
    find(keys: CustomerKeys): string | null {
      return (
        (keys.email === '' ? undefined : said.get(`e ${keys.email}`)) ??
        (keys.phone === '' ? undefined : said.get(`p ${keys.phone}`)) ??
        (keys.place === ''
          ? said.get(`n ${keys.name}`)
          : (said.get(`a ${keys.place} ${keys.name}`) ??
            // One of the same name that has no address.
            said.get(`a  ${keys.name}`) ??
            // One whose name holds all of this one, or is a part of it.
            said.get(`o ${keys.place} ${[...keys.words].join(' ')}`) ??
            partsOf(keys)
              .map((part) => said.get(`w ${keys.place} ${part}`))
              .find((words) => words !== undefined) ??
            amongNeighbours(keys))) ??
        null
      )
    },
  }
}

// --- The plan -------------------------------------------------------------------------------

/** Where a customer or a site is. */
export interface ImportAddress {
  readonly street?: string | null
  readonly houseNumber?: string | null
  readonly postalCode?: string | null
  readonly city?: string | null
}

/** What is there already, as far as rows are compared with it or hang on it. */
export interface ImportHoldings {
  readonly customers: readonly (CustomerTraits & ImportAddress & { readonly id: string })[]
  readonly contacts: readonly {
    /** The customer the person hangs on, or the site. */
    readonly parentId: string
    readonly givenName: string | null
    readonly familyName: string | null
  }[]
  readonly sites: readonly (ImportAddress & {
    readonly id: string
    readonly customerId: string
    readonly designation: string
  })[]
  readonly installations: readonly {
    readonly siteId: string
    readonly kind: string
    readonly designation: string
    readonly serialNumber: string | null
  }[]
  readonly articles: readonly { readonly number: string; readonly designation: string }[]
}

export const noHoldings: ImportHoldings = {
  customers: [],
  contacts: [],
  sites: [],
  installations: [],
  articles: [],
}

export interface PlannedRow {
  readonly line: number
  /** What the row is about, for the preview. */
  readonly name: string
  /**
   * `new` is taken over. `double` is there already or stands in the file
   * twice, and only taken over where somebody says so. `refused` never is.
   */
  readonly state: 'new' | 'double' | 'refused'
  /** Why, for the two that are not simply new. */
  readonly reason: string | null
  /** Whether a double may be taken over all the same; a number of an article is given once. */
  readonly mayStill: boolean
  readonly values: ImportValues | null
  /** The record the row hangs on. */
  readonly parentId: string | null
}

/** Puts one more under a key, in place: copying the list each time takes as long again for every one. */
function add<Value>(lists: Map<string, Value[]>, key: string, value: Value): void {
  const list = lists.get(key)

  if (list === undefined) {
    lists.set(key, [value])
  } else {
    list.push(value)
  }
}

/**
 * Longer than what any row is looked up by, which is two texts of the import
 * and an id. A record with a longer one, entered elsewhere, is one no row can
 * mean, and hundreds of a hundred thousand characters each would be dear to
 * tell apart.
 */
const longestKey = 1_000

/** What an address says in one cell: "Hafenstraße 12, 20457 Hamburg", or null where it says nothing. */
export function addressInOne(address: ImportAddress): string | null {
  const parts = [
    [address.street, address.houseNumber],
    [address.postalCode, address.city],
  ].map((part) => part.filter(Boolean).join(' '))

  return parts.filter((part) => part !== '').join(', ') || null
}

/** Two numbers beside each other stay two: "Weg 1, 12345" is not "Weg 11, 2345". */
const addressKey = (address: string): string =>
  address
    .split(/(?<=\d)[^\p{L}\p{N}]+(?=\d)/u)
    .map(tableNameKey)
    .join(' ')
    .replace(/str(?:asse|aße)/g, 'str')

/**
 * Finds those of one name, and of them those at the address the row gives. A
 * single one that is somewhere else is not the one the row means either: the
 * one it means was not taken over. The keys are made once for each record, so
 * that thousands of one name cost a row no more than one.
 */
function byName<Row extends ImportAddress>(rows: readonly Row[], nameOf: (row: Row) => string) {
  const named = new Map<string, Row[]>()
  const placed = new Map<string, Row[]>()
  const placeKey = (name: string, address: string) => `${name}\n${addressKey(address)}`

  for (const row of rows) {
    const name = nameOf(row)
    const address = addressInOne(row) ?? ''

    if (name.length <= longestKey) {
      add(named, name, row)

      if (address.length <= tableLimits.cellLength) {
        add(placed, placeKey(name, address), row)
      }
    }
  }

  return (name: string, address: string | null) => ({
    known: named.has(name),
    found: (address === null ? named.get(name) : placed.get(placeKey(name, address))) ?? [],
  })
}

/** The one record a name fits, or the sentence that says why there is none. */
function onlyOne<Row>(found: readonly Row[], none: string, several: string): Row {
  const [first] = found

  if (first === undefined) {
    throw new RowProblem(none)
  }

  if (found.length > 1) {
    throw new RowProblem(several)
  }

  return first
}

/** What every row of a list becomes, in the order of the file. Writes nothing. */
export function planImport(
  kind: ImportKind,
  records: readonly TableRecord[],
  there: ImportHoldings,
): readonly PlannedRow[] {
  const customersNamed = byName(there.customers, (customer) => tableNameKey(customer.name))
  const sitesNamed = byName(
    there.sites,
    (site) => `${site.customerId} ${tableNameKey(site.designation)}`,
  )

  const customerOf = (record: TableRecord) => {
    const name = needed(record, 'customer', 'Kunde')

    const address = textOf(
      record,
      'customerAddress',
      'Anschrift des Kunden',
      tableLimits.cellLength,
    )
    const { known, found } = customersNamed(tableNameKey(name), address)

    return onlyOne(
      found,
      !known
        ? `Den Kunden „${name}“ gibt es nicht. Zuerst die Kunden übernehmen.`
        : `Den Kunden „${name}“ gibt es nicht mit der Anschrift „${address ?? ''}“.`,
      `Es gibt mehrere Kunden mit dem Namen „${name}“. Welcher gemeint ist, sagt die Spalte „Anschrift des Kunden“.`,
    )
  }
  const siteOf = (record: TableRecord, customerId: string) => {
    const site = needed(record, 'site', 'Objekt')

    const address = textOf(record, 'siteAddress', 'Anschrift des Objekts', tableLimits.cellLength)
    const { known, found } = sitesNamed(`${customerId} ${tableNameKey(site)}`, address)

    return onlyOne(
      found,
      !known
        ? `Das Objekt „${site}“ gibt es bei diesem Kunden nicht. Zuerst die Objekte übernehmen.`
        : `Das Objekt „${site}“ gibt es bei diesem Kunden nicht mit der Anschrift „${address ?? ''}“.`,
      `Bei diesem Kunden heißen mehrere Objekte „${site}“. Welches gemeint ist, sagt die Spalte „Anschrift des Objekts“.`,
    )
  }
  const doubles = doublesOf(kind, there)

  return records.map((record): PlannedRow => {
    const named = record.values['name'] ?? record.values['designation'] ?? ''
    const shown = {
      line: record.line,
      name:
        kind === 'contacts'
          ? [record.values['givenName'], record.values['familyName']].filter(Boolean).join(' ')
          : named,
    }

    try {
      let parentId: string | null = null

      if (kind === 'contacts' || kind === 'sites') {
        parentId = customerOf(record).id
      }

      if (
        kind === 'installations' ||
        (kind === 'contacts' && textOf(record, 'site', 'Objekt') !== null)
      ) {
        parentId = siteOf(record, customerOf(record).id).id
      }

      const values = valuesOf(kind, record)
      const reason = doubles.seen(values, parentId, record.line)

      return {
        ...shown,
        state: reason === null ? 'new' : 'double',
        reason,
        mayStill: reason !== null && kind !== 'articles',
        values,
        parentId,
      }
    } catch (error) {
      if (!(error instanceof RowProblem)) {
        throw error
      }

      return {
        ...shown,
        state: 'refused',
        reason: error.message,
        mayStill: false,
        values: null,
        parentId: null,
      }
    }
  })
}

const asText = (value: ImportValues[string] | undefined): string =>
  typeof value === 'string' ? value : ''

/** Tells for each row whether it is there already or came before in the file, and remembers it. */
function doublesOf(
  kind: ImportKind,
  there: ImportHoldings,
): { seen(values: ImportValues, parentId: string | null, line: number): string | null } {
  if (kind === 'customers') {
    const known = knownCustomers()

    for (const customer of there.customers) {
      known.keep(customerKeys(customer), `Gibt es wohl schon: ${startOf(customer.name)}.`)
    }

    return {
      seen(values, _parent, line) {
        const keys = customerKeys({
          name: asText(values['name']),
          email: asText(values['email']),
          phone: asText(values['phone']),
          street: asText(values['street']),
          houseNumber: asText(values['houseNumber']),
          postalCode: asText(values['postalCode']),
        })
        const like = known.find(keys)

        known.keep(keys, `Steht wohl schon in Zeile ${String(line)}.`)

        return like
      },
    }
  }

  const keys = new Map<string, string>()
  /** What a record is found by later, and what a row is looked up by. */
  const keysOf = (
    values: ImportValues,
    parentId: string | null,
  ): { readonly kept: readonly string[]; readonly asked: readonly string[] } => {
    const parent = parentId ?? ''
    const same = (key: string) => ({ kept: [key], asked: [key] })

    switch (kind) {
      case 'contacts':
        return same(
          `${parent} ${tableNameKey(`${asText(values['givenName'])} ${asText(values['familyName'])}`)}`,
        )
      case 'sites':
        return same(`${parent} ${tableNameKey(asText(values['designation']))}`)
      case 'installations': {
        const named = `${parent} ${asText(values['kind'])} ${tableNameKey(asText(values['designation']))}`
        const serial = tableNameKey(asText(values['serialNumber']))

        // Two numbers are two installations. Where one of the two has none, it
        // may have been entered since, and the name tells.
        return serial === ''
          ? { kept: [`any ${named}`, `bare ${named}`], asked: [`any ${named}`] }
          : {
              kept: [`any ${named}`, `# ${parent} ${serial}`],
              asked: [`# ${parent} ${serial}`, `bare ${named}`],
            }
      }
      default:
        // As the index of the database compares them: "ab-1" and "AB-1" are one.
        return same(asText(values['number']).trim().toLowerCase())
    }
  }
  const gone = 'Gibt es schon.'
  const keep = (values: ImportValues, parentId: string | null, words: string) => {
    for (const key of keysOf(values, parentId).kept) {
      if (key.length <= longestKey && !keys.has(key)) {
        keys.set(key, words)
      }
    }
  }

  for (const each of there.contacts) {
    if (kind === 'contacts') {
      keep({ ...each }, each.parentId, gone)
    }
  }

  for (const each of there.sites) {
    if (kind === 'sites') {
      keep({ ...each }, each.customerId, gone)
    }
  }

  for (const each of there.installations) {
    if (kind === 'installations') {
      keep({ ...each }, each.siteId, gone)
    }
  }

  for (const each of there.articles) {
    if (kind === 'articles') {
      keep({ ...each }, null, `Die Nummer gibt es schon: ${startOf(each.designation)}.`)
    }
  }

  return {
    seen(values, parentId, line) {
      const said = keysOf(values, parentId)
        .asked.map((key) => keys.get(key))
        .find((words) => words !== undefined)

      keep(values, parentId, `Steht schon in Zeile ${String(line)}.`)

      return said ?? null
    },
  }
}
