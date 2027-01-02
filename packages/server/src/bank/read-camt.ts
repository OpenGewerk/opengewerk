import { createHash } from 'node:crypto'

import {
  batchPurpose,
  berlinDay,
  ibanIsValid,
  type IsoDate,
  isCalendarDay,
} from '@opengewerk/domain'
import { centsOfAmount } from '@opengewerk/domain/received-invoice'
import { isZip, unzip, ZipRefused } from '@opengewerk/platform-server'

import {
  OversizedInvoice,
  Part,
  mostText,
  type XmlBudget,
  UnreadableInvoice,
  withInvoiceXml,
} from '../purchase/invoice-xml.js'

/**
 * The statements in a file a bank offers for download (#333): CAMT.053, the
 * statement of a day, and CAMT.052, what moved so far, as every German bank
 * writes them (ISO 20022, versions 2 and 8 differ in where a name stands).
 * One file, or a ZIP with one for each day. Read as untrusted as an e-invoice.
 */

/** A file that holds no statement OpenGewerk can read, with the sentence that says why. */
export class UnreadableStatement extends Error {}

export interface ReadTransaction {
  readonly bookedOn: IsoDate
  readonly valueOn: IsoDate | null
  /** Below nothing where money went out. */
  readonly amountCents: number
  readonly partnerName: string | null
  readonly partnerIban: string | null
  readonly purpose: string
  /** What all of the purpose comes to where only its beginning is kept: two may differ behind it. */
  readonly whole: string | null
  /** The bank's own number for it, which another statement over the same day repeats, or null. */
  readonly reference: string | null
  /** Which of several it is that its statement says the very same about, from 1 on. */
  readonly occurrence: number
  /**
   * What the whole entry is recognized by that it is, or is a part of: the
   * number of the bank, the day and the full amount. What moved so far may
   * name a batch as one, and the statement of the day each of its parts. Null
   * where the entry has no number.
   */
  readonly entry: string | null
  /** Which statement of the file it stands in, from 1 on. */
  readonly statement: number
}

/** What an entry says, before the statement is counted through. */
type ToldTransaction = Omit<ReadTransaction, 'occurrence' | 'entry' | 'statement'>

export interface ReadStatement {
  readonly iban: string
  readonly bank: string | null
  /** The last day the bank made one of them on. Null where one does not say. */
  readonly madeOn: IsoDate | null
  readonly transactions: readonly ReadTransaction[]
}

/** The most a ZIP may unpack to, and the most transactions one upload may bring. */
const largestUnpacked = 100_000_000
const mostTransactions = 50_000
/** Fifty for each of them, for all files of an upload together: a ZIP packs empty ones to nothing. */
const mostTags = 50 * mostTransactions
/** What one upload may take to be read, for whoever reads a statement. Used up by reading, so it is made anew. */
export const statementBudget = (): XmlBudget => ({ tags: mostTags, text: mostText })
const mostFiles = 1_000

export const statementNamespace = /^urn:iso:std:iso:20022:tech:xsd:camt\.05[23]\.001\.\d{2}$/

const noStatement =
  'Die Datei ist kein Kontoauszug im Format CAMT. Die Bank bietet ihn zum Herunterladen an, oft als „CAMT.053“ oder „CAMT.052“.'

/** One transaction a day never has two of: what the database takes as whole cents. */
const largestCents = 2_000_000_000

const inOneLine = (text: string): string => text.replace(/[\s\p{C}]+/gu, ' ').trim()

const lineOrNull = (text: string | null, most: number): string | null => {
  const line = [...inOneLine(text ?? '')].slice(0, most).join('')

  return line === '' ? null : line
}

/** The most that is kept of what a transaction is for. */
const longestPurpose = 1_000

type Purpose = Pick<ReadTransaction, 'purpose' | 'whole'>

function purposeOf(text: string): Purpose {
  const line = inOneLine(text)
  const signs = [...line]

  return signs.length <= longestPurpose
    ? { purpose: line, whole: null }
    : {
        purpose: signs.slice(0, longestPurpose).join(''),
        whole: createHash('sha256').update(line).digest('hex'),
      }
}

/** A day or a moment, each with its zone or without: none is further than 14 hours away. */
const written =
  /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/

/** The day of a date, or of a moment: in Germany, where it says of which place its hours are. */
function dayOf(part: Part): IsoDate | null {
  const date = part.text('Dt')

  return dayIn(date ?? part.text('DtTm'), date === null ? 'moment' : 'day')
}

function dayIn(text: string | null, kind: 'day' | 'moment'): IsoDate | null {
  const [all, day = '', time, zone] = written.exec((text ?? '').trim()) ?? []

  if (all === undefined || !isCalendarDay(day) || (time === undefined) !== (kind === 'day')) {
    return null
  }

  if (time === undefined) {
    return day as IsoDate
  }

  // In ISO 20022 24:00 is the end of its day, and not the beginning of the next as in XML Schema.
  const at = new Date(zone === undefined ? `${all}Z` : all).getTime() - (/^T24/.test(time) ? 1 : 0)

  const on = Number.isNaN(at) ? null : zone === undefined ? day : berlinDay(new Date(at))

  // The last evening of the year 9999 is in Germany in a year of five digits, which sorts before all.
  return on !== null && isCalendarDay(on) ? (on as IsoDate) : null
}

/** The signed cents of an amount, with the side it stands on. The side is its sign: one with its own says nothing sure. */
export function centsOf(amount: Part, side: string | null): number | null {
  const cents = centsOfAmount(amount.text() ?? '')

  return cents === null || cents < 0 || (side !== 'CRDT' && side !== 'DBIT')
    ? null
    : side === 'CRDT'
      ? cents
      : -cents
}

const plainIban = (iban: string | null): string => (iban ?? '').replaceAll(/\s/g, '').toUpperCase()

/**
 * Who is on the other side, and what is written about it. Money that came back
 * may name the parties of the transfer it undoes: where the business itself
 * would be the other side, by the account of the statement, it is the other
 * one, as long as somebody else is named there.
 */
function partyOf(details: Part, incoming: boolean, own: string) {
  const parties = details.at('RltdPties')
  const [usual, other] = incoming ? ['Dbtr', 'Cdtr'] : ['Cdtr', 'Dbtr']
  const named = (role: string) => {
    const party = parties.at(role)

    return {
      // Version 8 puts the name one level deeper, into `Pty`.
      partnerName: lineOrNull(party.text('Nm') ?? party.text('Pty', 'Nm'), 200),
      partnerIban: lineOrNull(parties.text(`${role}Acct`, 'Id', 'IBAN'), 34),
    }
  }
  const [first, second] = [named(usual), named(other)]
  const somebodyElse =
    plainIban(second.partnerIban) !== own &&
    (second.partnerName !== null || second.partnerIban !== null)

  return plainIban(first.partnerIban) === own && somebodyElse ? second : first
}

/**
 * What an entry says for all of its details, read once and cut to its length
 * once: a file may have thousands of them in one entry, and each would look
 * through all the others, or through megabytes of text.
 */
interface Said {
  readonly about: Purpose
  readonly reference: string | null
}

/** What the details themselves say it is for, or null where they leave that to the entry. */
function ownWordsOf(details: Part): string | null {
  const about = details.at('RmtInf')
  const said = [
    ...about.all('Ustrd').map((part) => part.text() ?? ''),
    // The numbers in fields of their own: the invoices paid, and the reference of the payee.
    ...about
      .all('Strd')
      .flatMap((part) => [
        ...new Set([
          ...part.all('RfrdDocInf').map((each) => each.text('Nb') ?? ''),
          part.text('CdtrRefInf', 'Ref') ?? '',
        ]),
      ]),
  ]
    .filter((each) => each !== '')
    .join(' ')

  return said === '' ? details.text('AddtlTxInf') : said
}

/** What banks write where they have no number for a transaction. */
const noReference = /^((KREF\+)?(NONREF|NOTPROVIDED)|[^\p{L}1-9]*)$/iu

function numberIn(written: string | null): string | null {
  const line = lineOrNull(written, 100)

  return line === null || noReference.test(line) ? null : line
}

/** The number at the details, or where they have none that of the whole entry. */
function referenceOf(details: Part, entry: Said): string | null {
  return numberIn(details.text('Refs', 'AcctSvcrRef')) ?? entry.reference
}

/**
 * What a transaction is recognized by in another statement. The number the
 * bank gave it, with its day and amount: what moved so far (CAMT.052) may say
 * less of the payer and the purpose than the statement of the day does later,
 * and is the same transaction. Without a number, everything said about it but
 * the day of its value: two that differ in nothing else are two.
 */
export function identityOf(each: ToldTransaction): readonly unknown[] {
  return each.reference === null
    ? [
        each.bookedOn,
        each.amountCents,
        each.partnerName,
        each.partnerIban,
        each.whole ?? each.purpose,
      ]
    : [each.bookedOn, each.amountCents, each.reference]
}

/** Numbers what is said the very same way, each from 1 on. */
function counter(): (said: string) => number {
  const alike = new Map<string, number>()

  return (said) => {
    const occurrence = (alike.get(said) ?? 0) + 1

    alike.set(said, occurrence)

    return occurrence
  }
}

/**
 * The transactions of one statement. Those recognized by the very same are
 * numbered: the parts of a batch that have only the number of the whole, say.
 */
function counted(entries: readonly ToldEntry[]): Omit<ReadTransaction, 'statement'>[] {
  const [transaction, whole] = [counter(), counter()]

  return entries.flatMap(({ said, transactions }) => {
    const entry = said === null ? null : JSON.stringify([said, whole(said)])

    return transactions.map((each) => ({
      ...each,
      occurrence: transaction(JSON.stringify(identityOf(each))),
      entry,
    }))
  })
}

interface ToldEntry {
  /** The number, the day and the full amount, or null without a number. */
  readonly said: string | null
  /** One, or each of a batch that names its amounts. */
  readonly transactions: readonly ToldTransaction[]
}

const nothingTold: ToldEntry = { said: null, transactions: [] }

/** How many transactions a file may still tell, for all of its statements together. */
interface Room {
  transactions: number
}

/** Takes room for transactions before they are built: an upload that is refused costs no more than its reading. */
function takeRoom(room: Room, transactions: number): void {
  room.transactions -= transactions

  if (room.transactions < 0) {
    throw new UnreadableStatement(
      'Die Datei enthält mehr als 50.000 Umsätze. Bitte einen kürzeren Zeitraum herunterladen.',
    )
  }
}

function entryOf(entry: Part, room: Room, own: string): ToldEntry {
  // What is only announced is not on the account yet.
  if (entry.text('Sts') !== 'BOOK') {
    return nothingTold
  }

  const amount = entry.at('Amt')
  const side = entry.text('CdtDbtInd')
  const cents = centsOf(amount, side)
  const bookedOn = dayOf(entry.at('BookgDt'))

  if (cents === null || bookedOn === null) {
    throw new UnreadableStatement(
      'Im Kontoauszug steht ein Umsatz ohne lesbaren Betrag oder Tag. Er wird nicht eingelesen.',
    )
  }

  if (Math.abs(cents) > largestCents) {
    throw new UnreadableStatement('Im Kontoauszug steht ein Umsatz über 20 Millionen Euro.')
  }

  if ((amount.attribute('Ccy') ?? 'EUR') !== 'EUR') {
    throw new UnreadableStatement('OpenGewerk liest nur Konten, die in Euro geführt werden.')
  }

  const valueOn = dayOf(entry.at('ValDt'))
  const details = entry.all('NtryDtls').flatMap((each) => each.all('TxDtls'))
  const parts = details.map((each) => {
    const own = each.at('Amt').exists ? each.at('Amt') : each.at('AmtDtls', 'TxAmt', 'Amt')

    // Parts in another currency are not parts of these euros, even where the numbers add up.
    return (own.attribute('Ccy') ?? 'EUR') === 'EUR'
      ? centsOf(own, each.text('CdtDbtInd') ?? side)
      : null
  })
  const splits =
    details.length > 1 &&
    parts.every((part) => part !== null && part !== 0 && Math.abs(part) <= largestCents) &&
    parts.reduce<number>((sum, part) => sum + (part ?? 0), 0) === cents
  const about = entry.text('AddtlNtryInf') ?? ''
  const said: Said = {
    about: purposeOf(about),
    reference: numberIn(entry.text('AcctSvcrRef')),
  }
  const one = (each: Part, amountCents: number) => {
    const words = ownWordsOf(each)

    return {
      bookedOn,
      valueOn,
      amountCents,
      ...partyOf(each, amountCents > 0, own),
      ...(words === null ? said.about : purposeOf(words)),
      reference: referenceOf(each, said),
    }
  }

  // Of parts that make nothing together, each moved its money all the same.
  if (cents === 0 && !splits) {
    return nothingTold
  }

  takeRoom(room, splits ? details.length : 1)

  const told = (transactions: readonly ToldTransaction[]): ToldEntry => ({
    said: said.reference === null ? null : JSON.stringify([bookedOn, cents, said.reference]),
    transactions,
  })

  if (splits) {
    return told(details.map((each, index) => one(each, parts[index] ?? 0)))
  }

  // Of several payers whose parts are not all of it, the whole is nobody's.
  return told(
    details.length > 1
      ? [
          {
            ...one(new Part(null), cents),
            ...purposeOf(
              `${batchPurpose}: ${
                details
                  .map((each) => inOneLine(ownWordsOf(each) ?? ''))
                  .filter((each) => each !== '')
                  .join('; ') || about
              }`,
            ),
          },
        ]
      : [one(details[0] ?? new Part(null), cents)],
  )
}

interface ToldStatement {
  readonly iban: string
  readonly bank: string | null
  readonly madeOn: IsoDate | null
  readonly transactions: readonly Omit<ReadTransaction, 'statement'>[]
}

function statementsOf(root: Part, room: Room): ToldStatement[] {
  const within = (message: Part, name: string) => {
    // Read and worked out once, and not for each statement of the message.
    const sentOn = dayIn(message.text('GrpHdr', 'CreDtTm'), 'moment')

    return message.all(name).map((report) => {
      const own = report.text('CreDtTm')

      return { report, madeOn: own === null ? sentOn : dayIn(own, 'moment') }
    })
  }
  const reports = [
    ...root.all('BkToCstmrStmt').flatMap((each) => within(each, 'Stmt')),
    ...root.all('BkToCstmrAcctRpt').flatMap((each) => within(each, 'Rpt')),
  ]

  if (reports.length === 0) {
    throw new UnreadableStatement(noStatement)
  }

  return reports.map(({ report, madeOn }) => {
    const iban = plainIban(report.text('Acct', 'Id', 'IBAN'))

    if (!ibanIsValid(iban)) {
      throw new UnreadableStatement('Im Kontoauszug steht keine gültige IBAN.')
    }

    return {
      iban,
      bank: lineOrNull(report.text('Acct', 'Svcr', 'FinInstnId', 'Nm'), 80),
      madeOn,
      transactions: counted(report.all('Ntry').map((entry) => entryOf(entry, room, iban))),
    }
  })
}

function readXml(bytes: Uint8Array, budget: XmlBudget, room: Room): ToldStatement[] {
  try {
    return withInvoiceXml(
      bytes,
      (element) => {
        const namespace = element.namespaceUri

        if (!statementNamespace.test(namespace)) {
          throw new UnreadableStatement(noStatement)
        }

        return statementsOf(new Part(element, new Set([namespace])), room)
      },
      budget,
    )
  } catch (error) {
    if (error instanceof OversizedInvoice) {
      throw new UnreadableStatement(
        'Der Kontoauszug ist zu groß, um ihn in einem Stück zu lesen. Bitte im Online-Banking einen kürzeren Zeitraum herunterladen, etwa Monat für Monat.',
      )
    }

    if (error instanceof UnreadableInvoice) {
      throw new UnreadableStatement(noStatement)
    }

    throw error
  }
}

/** Everything a file says, the statements of one account put together. */
export function readStatements(bytes: Uint8Array): readonly ReadStatement[] {
  let documents: Uint8Array[]

  if (isZip(bytes)) {
    try {
      documents = unzip(bytes, largestUnpacked, {
        wanted: (path) => path.toLowerCase().endsWith('.xml'),
      }).map((entry) => entry.bytes)
    } catch (error) {
      if (error instanceof ZipRefused) {
        throw new UnreadableStatement(error.message)
      }

      throw error
    }
  } else {
    documents = [bytes]
  }

  if (documents.length === 0 || documents.length > mostFiles) {
    throw new UnreadableStatement(
      documents.length === 0 ? noStatement : 'Das Archiv enthält zu viele Dateien.',
    )
  }

  const byAccount = new Map<
    string,
    { bank: string | null; madeOn: IsoDate | null; transactions: ReadTransaction[] }
  >()
  const budget = statementBudget()
  const room: Room = { transactions: mostTransactions }
  let read = 0

  for (const document of documents) {
    for (const statement of readXml(document, budget, room)) {
      const { iban, bank, madeOn } = statement
      const account = byAccount.get(iban) ?? { bank, madeOn, transactions: [] }

      read += 1

      if (madeOn === null || (account.madeOn !== null && madeOn > account.madeOn)) {
        account.madeOn = madeOn
      }

      for (const each of statement.transactions) {
        account.transactions.push({ ...each, statement: read })
      }

      byAccount.set(iban, account)
    }
  }

  return [...byAccount].map(([iban, account]) => ({ iban, ...account }))
}
