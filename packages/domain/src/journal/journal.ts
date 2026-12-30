import type { Id, IsoDate } from '@opengewerk/platform-domain'

import {
  accountFor,
  accountNumberIsValid,
  type AccountPurpose,
  automaticOf,
  type Chart,
  ChartError,
  chartLabels,
  chartStart,
  placementOf,
  rangeOf,
  shippedAccountOn,
} from '../chart/chart.js'
import { isCalendarDay } from '@opengewerk/platform-domain/calendar-day'

/**
 * The journal of a business (#321): bookings by double entry, each with lines
 * on the accounts of its chart, debit and credit equal.
 *
 * A booking does not change once it is written, whoever asks; the database
 * holds that, not only the routes. So it needs no fixing of its own: it is
 * unchangeable from the moment it is entered, which is what Rz. 85 of the
 * GoBD asks for (BMF, 28.11.2019). A correction is a reversal, a booking of
 * its own that turns the lines of the one it cancels round and names it.
 *
 * A month is closed by the owner, by hand (decided on 29.11.2026): after it
 * the month takes no new booking. The GoBD set no day for that, but they do
 * not allow bookings that are kept open until the annual accounts (Rz. 109).
 * With #342 the VAT return closes its period as well.
 *
 * The year of a booking is the calendar year (decided on 29.11.2026). A
 * business with a profit statement (EÜR) has no other, and a different
 * financial year exists only for businesses in the commercial register that
 * keep a balance sheet, which comes with phase 6 (§ 4a EStG).
 */

export type JournalEntryId = Id<'journal-entry'>

export const journalSides = ['debit', 'credit'] as const

export type JournalSide = (typeof journalSides)[number]

export const journalSideLabels: Readonly<Record<JournalSide, string>> = {
  debit: 'Soll',
  credit: 'Haben',
}

/**
 * What a booking is. A regular one books a document or a payment (#322 and
 * after), an opening one the balances a business starts its books with, a
 * manual one what no document and no payment books (#341), a claim what a
 * customer owes of a refund that stayed when its payment was reversed and the
 * booking of the refund went with it (#1319), a reversal cancels a booking.
 */
export const journalEntryKinds = ['regular', 'opening', 'manual', 'claim', 'reversal'] as const

export type JournalEntryKind = (typeof journalEntryKinds)[number]

export const journalEntryKindLabels: Readonly<Record<JournalEntryKind, string>> = {
  regular: 'Buchung',
  opening: 'Eröffnungsbuchung',
  manual: 'Buchung von Hand',
  claim: 'Forderung aus Rückzahlung',
  reversal: 'Storno',
}

/** One line of a booking: an amount on one side of one account. */
export interface JournalLine {
  readonly account: string
  readonly side: JournalSide
  /** In cents, above zero: the side says which way it goes. */
  readonly amountCents: number
  /** The tax key DATEV reads on the line (`taxKeyOf`), or null. */
  readonly taxKey: string | null
}

/** A booking as somebody asks for it, before the journal gives it a number. */
export interface JournalEntryDraft {
  readonly kind: 'regular' | 'opening' | 'manual' | 'claim'
  /** The day the booking counts for, which also decides its month and year. */
  readonly bookedOn: IsoDate
  /** The day of the document it books. */
  readonly documentDate: IsoDate
  readonly text: string
  readonly lines: readonly JournalLine[]
}

/** A booking as the journal holds it. */
export interface JournalEntry extends Omit<JournalEntryDraft, 'kind'> {
  readonly id: JournalEntryId
  readonly kind: JournalEntryKind
  /** Running within the year of the booking, from 1, without holes. */
  readonly number: number
  readonly year: number
  /** The booking a reversal cancels, and null for any other. */
  readonly reverses: JournalEntryId | null
}

/**
 * The longest text of a booking: the 60 characters DATEV takes as the text
 * of a booking, so that the export of #344 cuts nothing off.
 */
export const journalTextLength = 60

/**
 * The largest amount of one line, in cents: ten places before the decimal
 * point, what a booking batch of DATEV holds in its amount.
 */
export const largestJournalAmountCents = 999_999_999_999

/** The most lines one booking has. */
export const mostJournalLines = 100

/** A month of the journal. Months count from 1. */
export interface JournalPeriod {
  readonly year: number
  readonly month: number
}

/** The month a day falls in, from the day as it is written. */
export function periodOf(day: IsoDate): JournalPeriod {
  const [year, month] = day.split('-').map(Number) as [number, number]

  return { year, month }
}

/** The month the way the office reads it: "März 2026". */
export function periodLabel(period: JournalPeriod): string {
  const month = new Date(Date.UTC(period.year, period.month - 1, 1)).toLocaleDateString('de-DE', {
    month: 'long',
    timeZone: 'UTC',
  })

  return `${month} ${String(period.year)}`
}

/**
 * Why a month cannot be closed on a day, or null. Only a month that is over:
 * closing the running one would turn away what is still booked into it.
 */
export function periodLockProblem(period: JournalPeriod, today: IsoDate): string | null {
  if (!Number.isInteger(period.year) || !Number.isInteger(period.month)) {
    return 'Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.'
  }

  if (period.month < 1 || period.month > 12 || period.year < 2000 || period.year > 9999) {
    return 'Ein Monat ist ein Jahr und eine Zahl von 1 bis 12.'
  }

  const current = periodOf(today)

  if (
    period.year > current.year ||
    (period.year === current.year && period.month >= current.month)
  ) {
    return `${periodLabel(period)} ist noch nicht vorbei und lässt sich erst danach festschreiben.`
  }

  return null
}

/** Whether debit and credit of the lines are equal. */
export function isBalanced(lines: readonly JournalLine[]): boolean {
  let sum = 0

  for (const line of lines) {
    sum += line.side === 'debit' ? line.amountCents : -line.amountCents
  }

  return sum === 0
}

/** The lines of a reversal: those of the booking it cancels, each on the other side. */
export function reversalLines(lines: readonly JournalLine[]): JournalLine[] {
  return lines.map((line) => ({ ...line, side: line.side === 'debit' ? 'credit' : 'debit' }))
}

/**
 * What an opening booking may go on: the accounts that carry a balance into
 * a year, and the carryforwards in class 9 they are booked against. Revenue
 * and expenses start every year at nothing.
 */
const openingKinds = new Set(['asset', 'liability', 'equity', 'carryforward'])

/**
 * The account every opening booking is booked against, in both charts:
 * 9000 Saldenvorträge, Sachkonten. Bank against cash is a transfer, not an
 * opening.
 */
export const openingCarryforward = '9000'

/**
 * Why a booking cannot go into the journal as it is asked for, or null.
 * German, because the office reads it.
 *
 * An account is one OpenGewerk ships on the day of the booking or an own
 * account of the business (`own`, the numbers in its chart). A number the
 * chart has but nobody keeps is no account to book on.
 */
export function journalEntryProblem(
  chart: Chart,
  draft: JournalEntryDraft,
  own: ReadonlySet<string>,
): string | null {
  if (!isCalendarDay(draft.bookedOn)) {
    return 'Das Buchungsdatum ist kein Tag des Kalenders.'
  }

  if (!isCalendarDay(draft.documentDate)) {
    return 'Das Belegdatum ist kein Tag des Kalenders.'
  }

  if (draft.bookedOn < chartStart(chart)) {
    return `Der ${chartLabels[chart]} in OpenGewerk beginnt am ${chartStart(chart)}, davor wird nicht gebucht.`
  }

  const text = draft.text.trim()

  if (text === '') {
    return 'Eine Buchung braucht einen Text.'
  }

  // The database keeps no NUL in a text, and a list has no place for a
  // control character.
  if (/\p{Cc}/u.test(text)) {
    return 'Der Text einer Buchung enthält keine Steuerzeichen.'
  }

  if ([...text].length > journalTextLength) {
    return `Der Text einer Buchung hat höchstens ${String(journalTextLength)} Zeichen.`
  }

  if (draft.lines.length < 2) {
    return 'Eine Buchung hat mindestens zwei Zeilen, eine im Soll und eine im Haben.'
  }

  if (draft.lines.length > mostJournalLines) {
    return `Eine Buchung hat höchstens ${String(mostJournalLines)} Zeilen.`
  }

  for (const line of draft.lines) {
    const problem = lineProblem(chart, draft, line, own)

    if (problem !== null) {
      return problem
    }
  }

  if (
    !draft.lines.some((line) => line.side === 'debit') ||
    !draft.lines.some((line) => line.side === 'credit')
  ) {
    return 'Eine Buchung hat Zeilen im Soll und im Haben.'
  }

  if (!isBalanced(draft.lines)) {
    return 'Soll und Haben einer Buchung sind nicht gleich.'
  }

  if (
    draft.kind === 'opening' &&
    !draft.lines.some((line) => line.account === openingCarryforward)
  ) {
    return `Eine Eröffnungsbuchung geht gegen ${openingCarryforward} Saldenvorträge.`
  }

  return null
}

function lineProblem(
  chart: Chart,
  draft: JournalEntryDraft,
  line: JournalLine,
  own: ReadonlySet<string>,
): string | null {
  if (!(journalSides as readonly string[]).includes(line.side)) {
    return 'Eine Zeile steht im Soll oder im Haben.'
  }

  if (
    !Number.isInteger(line.amountCents) ||
    line.amountCents <= 0 ||
    line.amountCents > largestJournalAmountCents
  ) {
    return 'Ein Betrag ist größer als null und hat höchstens zehn Stellen vor dem Komma.'
  }

  if (!accountNumberIsValid(line.account)) {
    return 'Eine Kontonummer hat vier Ziffern.'
  }

  if (
    shippedAccountOn(chart, line.account, draft.bookedOn) === undefined &&
    !own.has(line.account)
  ) {
    return `Ein Konto ${line.account} führt der Betrieb im ${chartLabels[chart]} nicht.`
  }

  if (draft.kind === 'opening') {
    if (!openingKinds.has(rangeOf(chart, line.account).kind)) {
      return `Auf ${line.account} geht keine Eröffnungsbuchung: Erlöse und Aufwand beginnen jedes Jahr bei null.`
    }

    if (line.taxKey !== null) {
      return 'Eine Eröffnungsbuchung trägt keinen Steuerschlüssel.'
    }
  }

  if (draft.kind === 'manual') {
    return manualProblem(chart, line, draft.bookedOn)
  }

  if (line.taxKey !== null && !/^[0-9]{1,4}$/.test(line.taxKey)) {
    return 'Ein Steuerschlüssel hat bis zu vier Ziffern.'
  }

  return null
}

/** Accounts a booking by hand stays off, because something else keeps them. */
const keptElsewhere: Readonly<Partial<Record<AccountPurpose, string>>> = {
  cash: 'Die Kasse führt das Kassenbuch.',
  receivables: 'Forderungen entstehen mit einer Rechnung und enden mit einer Zahlung.',
  advance_payments_received: 'Anzahlungen kommen mit einer Zahlung auf eine Rechnung.',
  payables: 'Verbindlichkeiten entstehen mit einer Eingangsrechnung und enden mit ihrer Zahlung.',
}

/**
 * Why a line cannot be booked by hand, or null. By hand goes what has no
 * document here: depreciation, wages, insurance, the tax paid to the tax
 * office. What carries value added tax comes with an invoice, the cash book or
 * an incoming invoice, which know what the VAT return asks for.
 */
function manualProblem(chart: Chart, line: JournalLine, day: IsoDate): string | null {
  for (const [purpose, sentence] of Object.entries(keptElsewhere)) {
    if (accountFor(chart, purpose as AccountPurpose, day).number === line.account) {
      return `${sentence} Auf ${line.account} wird nicht von Hand gebucht.`
    }
  }

  let taxed: boolean

  try {
    const { euer } = placementOf(chart, line.account, day)

    taxed =
      line.taxKey !== null ||
      automaticOf(chart, line.account, day) !== null ||
      isInputVatAccount(chart, line.account) ||
      // Revenue a tax key belongs to, such as 8200: booked by hand it would miss the VAT return.
      euer === 'taxable_revenue' ||
      (euer !== 'vat_paid' && isVatAccount(chart, line.account)) ||
      accountFor(chart, 'input_vat_reverse_charge', day).number === line.account
  } catch (error) {
    // What an own account did with tax before the edition of the chart is not in the data.
    if (error instanceof ChartError) {
      return `Für ${line.account} kennt OpenGewerk den Kontenrahmen an diesem Tag nicht. Von Hand gebucht wird darauf erst ab 2026.`
    }

    throw error
  }

  return taxed
    ? `Auf ${line.account} gehört Umsatzsteuer. Sie kommt mit einer Rechnung, einer Eingangsrechnung oder dem Kassenbuch, nicht mit einer Buchung von Hand.`
    : null
}

/** The accounts the output tax runs over, the ones that wait for a payment or belong to an acquisition among them. */
const vatAccounts: Readonly<Record<Chart, readonly [string, string]>> = {
  skr03: ['1760', '1799'],
  skr04: ['3800', '3899'],
}

/**
 * The accounts of the input tax. Not read off the statement of profit: there
 * the tax of an acquisition and of section 13b has no line, for no invoice holds
 * it, and by hand it is booked as little as the rest.
 */
const inputVatAccounts: Readonly<Record<Chart, readonly (readonly [string, string])[]>> = {
  skr03: [
    ['1556', '1579'],
    ['1584', '1584'],
    ['1588', '1588'],
  ],
  skr04: [
    ['1396', '1419'],
    ['1432', '1433'],
    ['1436', '1436'],
  ],
}

function isInputVatAccount(chart: Chart, account: string): boolean {
  return inputVatAccounts[chart].some(([from, to]) => from <= account && account <= to)
}

function isVatAccount(chart: Chart, account: string): boolean {
  const [from, to] = vatAccounts[chart]

  return from <= account && account <= to
}
