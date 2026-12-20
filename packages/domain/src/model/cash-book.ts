import { berlinClock, type IsoDate, type Synced } from '@opengewerk/platform-domain'

import type { CashNoteId, JobId } from './identifier.js'
import { isCalendarDay } from './article.js'
import { amountTooLarge, largestPaymentCents } from './payment.js'

/**
 * The cash book without a till (#336, decided by Moritz on 15.12.2026): every
 * movement of cash on its own, with a running number, its day, its amount and
 * the balance after it, written in the office after the money moved. Booked
 * and locked the moment it is written; a wrong line is cancelled by a line of
 * its own (`reversal`), and the balance falls below nothing on no day.
 *
 * No till: nothing here takes a payment at a counter or prints a receipt for
 * one, which is what section 146a AO and the KassenSichV are about (AEAO zu
 * § 146a, Nr. 1.2 and 1.5.3). A technician notes on site that a customer paid
 * in cash (`CashNote`); the note books nothing, and the money comes into the
 * book when the office takes it.
 */

/** What a line of the cash book is. */
export const cashEntryKinds = [
  'invoice',
  'receipt',
  'contribution',
  'withdrawal',
  'from_bank',
  'to_bank',
  'handover',
  'supplier',
  'reversal',
] as const

export type CashEntryKind = (typeof cashEntryKinds)[number]

export const cashEntryKindLabels: Readonly<Record<CashEntryKind, string>> = {
  invoice: 'Rechnung bar bezahlt',
  receipt: 'Bareinnahme ohne Rechnung',
  contribution: 'Einlage',
  withdrawal: 'Entnahme',
  from_bank: 'Abhebung von der Bank',
  to_bank: 'Einzahlung auf die Bank',
  handover: 'Geld vom Monteur',
  supplier: 'Rechnung eines Lieferanten',
  reversal: 'Storno',
}

/**
 * The kinds the office writes with the form. Money from a technician comes
 * with the note it takes, what a supplier got with the payment of his invoice
 * (#1324), and a reversal with the line it cancels.
 */
export const writtenCashEntryKinds = [
  'invoice',
  'receipt',
  'contribution',
  'withdrawal',
  'from_bank',
  'to_bank',
] as const satisfies readonly CashEntryKind[]

export type WrittenCashEntryKind = (typeof writtenCashEntryKinds)[number]

/** Whether a kind puts money into the cash or takes it out. */
export function cashEntryTakesOut(kind: WrittenCashEntryKind): boolean {
  return kind === 'withdrawal' || kind === 'to_bank'
}

/**
 * The kinds of line that may name a customer (#1291): the ones without an
 * invoice, a payment or a note, whose text is tied to nobody otherwise. Only
 * by the customer named here does an answer under Art. 15 DSGVO find them.
 */
const kindsWithCustomer: readonly unknown[] = ['receipt', 'contribution', 'withdrawal']

/** Whether a line of a kind may name a customer. */
export function cashEntryNamesCustomer(kind: unknown): boolean {
  return kindsWithCustomer.includes(kind)
}

/** How cash taken without an invoice is taxed. */
export const cashReceiptTaxes = ['standard', 'reduced', 'small_business', 'tax_free'] as const

export type CashReceiptTax = (typeof cashReceiptTaxes)[number]

export const cashReceiptTaxLabels: Readonly<Record<CashReceiptTax, string>> = {
  standard: 'Regelsteuersatz',
  reduced: 'Ermäßigter Steuersatz',
  small_business: 'Kleinunternehmer (§ 19 UStG)',
  tax_free: 'Steuerfrei (§ 4 Nr. 8 bis 29 UStG)',
}

/** The longest text of a line: it is printed in a row of the book. */
export const cashTextLength = 200

/** A line of the cash book, as the office reads it. */
export interface CashEntry {
  readonly id: string
  /** Running, per business, from 1, without gaps. */
  readonly number: number
  readonly kind: CashEntryKind
  /** The day the money moved. */
  readonly on: IsoDate
  /** In cents, more than nothing when money came in and less when it went out. */
  readonly amountCents: number
  readonly text: string
  readonly tax: CashReceiptTax | null
  /** The payment the line is part of, for an invoice paid in cash and for money from a technician. */
  readonly paymentId: string | null
  /** The note of the technician the money came with. */
  readonly noteId: string | null
  /** The payment of a supplier's invoice the line is part of (#1324). */
  readonly incomingPaymentId: string | null
  /** The customer a line without an invoice is about (#1291). */
  readonly customerId: string | null
  /** The line a reversal cancels, and the one that cancelled this line. */
  readonly reverses: string | null
  readonly reversedBy: string | null
}

/** A movement of the cash on a day: a line of the book, or an opening booking on the cash account. */
export interface CashMovement {
  readonly on: IsoDate
  readonly amountCents: number
}

/**
 * The first moment the cash would hold less than nothing, after one of
 * its movements, or null when there is none. The days in any order; within a
 * day the movements in the order the book counts them, the openings first and
 * then the lines by number, a new line last. The book shows the balance after
 * every line, and none of them is below nothing (#336).
 *
 * With `added`, the movements a write adds among them: judged is only what
 * comes from the first of them on, so that a balance below nothing from
 * earlier openings in the journal, which the book took over as they were,
 * holds no new line up that leaves it no worse. `withoutCents` is what the
 * cash holds at that moment without them.
 */
export function firstBelowNothing(
  movements: readonly CashMovement[],
  added?: ReadonlySet<CashMovement>,
): { readonly on: IsoDate; readonly withoutCents: number } | null {
  // Sorted by day only: a stable sort keeps the order within a day.
  const ordered = [...movements].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))
  let balance = 0
  let addedCents = 0
  let judged = added === undefined

  for (const movement of ordered) {
    balance += movement.amountCents

    if (added?.has(movement) === true) {
      addedCents += movement.amountCents
      judged = true
    }

    if (judged && balance < 0) {
      return { on: movement.on, withoutCents: balance - addedCents }
    }
  }

  return null
}

/** The day of `firstBelowNothing` alone. */
export function firstDayBelowNothing(
  movements: readonly CashMovement[],
  added?: ReadonlySet<CashMovement>,
): IsoDate | null {
  return firstBelowNothing(movements, added)?.on ?? null
}

/** The balance after the movements up to and including a day. */
export function cashBalanceOn(movements: readonly CashMovement[], day: IsoDate): number {
  return movements
    .filter((movement) => movement.on <= day)
    .reduce((sum, movement) => sum + movement.amountCents, 0)
}

/** A day of the calendar, checked as the journal checks the day of a booking. */
function isDay(value: unknown): value is IsoDate {
  return isCalendarDay(value)
}

function isCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/**
 * What is wrong with a line as somebody typed it, as a sentence, or null.
 *
 * One function for the form and the route. Whether an invoice is still open
 * for that much, whether the balance stays above nothing and whether the
 * business may take that tax are the server's questions.
 */
export function cashEntryProblem(
  entry: {
    readonly kind: unknown
    readonly on: unknown
    readonly amountCents: unknown
    readonly text: unknown
    readonly tax?: unknown
    readonly customerId?: unknown
  },
  today: IsoDate,
): string | null {
  const { kind, on, amountCents, text, tax, customerId } = entry

  if (!writtenCashEntryKinds.includes(kind as WrittenCashEntryKind)) {
    return 'Diese Art von Eintrag gibt es im Kassenbuch nicht.'
  }

  if (!isCents(amountCents)) {
    return 'Der Betrag ist ein Betrag in Euro und Cent über null.'
  }

  if (amountCents > largestPaymentCents) {
    return amountTooLarge
  }

  if (!isDay(on)) {
    return 'Der Tag ist kein Datum.'
  }

  if (on > today) {
    return 'Ein Eintrag im Kassenbuch liegt nicht in der Zukunft.'
  }

  if (typeof text !== 'string') {
    return 'Der Text ist ein Text.'
  }

  // The database keeps no NUL in a text, and a row has no place for a control
  // character.
  if (/\p{Cc}/u.test(text)) {
    return 'Der Text enthält keine Steuerzeichen.'
  }

  if ([...text.trim()].length > cashTextLength) {
    return `Der Text hat höchstens ${String(cashTextLength)} Zeichen.`
  }

  if (kind === 'receipt') {
    // Without an invoice the note is the proof of what the money was for.
    if (text.trim() === '') {
      return 'Ohne Rechnung braucht eine Bareinnahme eine Notiz, wofür das Geld kam.'
    }

    if (!cashReceiptTaxes.includes(tax as CashReceiptTax)) {
      return 'Eine Bareinnahme ohne Rechnung braucht ihre Umsatzsteuer.'
    }
  } else if (tax !== undefined && tax !== null) {
    return 'Eine Umsatzsteuer hat nur eine Bareinnahme ohne Rechnung.'
  }

  if (customerId !== undefined && customerId !== null && !cashEntryNamesCustomer(kind)) {
    return 'Einen Kunden nennt nur eine Einlage, eine Entnahme oder eine Bareinnahme ohne Rechnung.'
  }

  return null
}

/**
 * A note from the site that a customer paid in cash (#336): the amount and
 * the job, who noted it and when. It books nothing; it stands in the office
 * as "Beim Monteur" until the money is taken, and its author may remove it
 * until then, with a connection.
 *
 * Written once on site and never changed there, like a note at a job: a
 * wrong amount is a note removed and another one written.
 */
export interface CashNote extends Synced {
  readonly id: CashNoteId
  readonly jobId: JobId
  readonly amountCents: number
  /** The device's moment, which can be hours before the device had a network. */
  readonly receivedAt: Date
  /** Who noted it, from the request; null only for a note no person wrote. */
  readonly createdBy: string | null
  /** When the office took the money, written by the server; null until then. */
  readonly takenAt: Date | null
}

/** What is wrong with a note's amount, as a sentence, or null. */
/**
 * What is wrong with the moment a note says the cash was received, or null: a
 * moment, on a day in Germany no later than today. A device whose clock runs
 * a day ahead would note a day the office could never take the money from,
 * as it is handed over no earlier than paid and no later than today. A day
 * gone by is fine, up to a year: a device without a network sends its notes
 * later.
 */
export function cashReceivedProblem(receivedAt: unknown, now: Date): string | null {
  const moment =
    receivedAt instanceof Date
      ? receivedAt
      : typeof receivedAt === 'string'
        ? new Date(receivedAt)
        : null

  if (moment === null || Number.isNaN(moment.getTime())) {
    return 'Ein Vermerk über Bargeld braucht die Uhrzeit, zu der das Geld kam.'
  }

  // A device a long time without a network sends its notes late, but not a
  // year late: an older moment is a clock gone wrong, which would note a day
  // nobody meant.
  if (now.getTime() - moment.getTime() > 366 * 24 * 60 * 60 * 1000) {
    return 'Der Vermerk liegt mehr als ein Jahr zurück. Bitte die Uhr des Geräts prüfen.'
  }

  // Later than now and on another day in Germany: a day ahead. Compared as
  // moments first, as a day written with more than four digits for its year
  // would sort before today as text.
  return moment.getTime() > now.getTime() && berlinClock(moment).day !== berlinClock(now).day
    ? 'Das Geld kam spätestens heute. Bitte die Uhr des Geräts prüfen.'
    : null
}

export function cashNoteProblem(amountCents: unknown): string | null {
  if (!isCents(amountCents)) {
    return 'Der Betrag ist ein Betrag in Euro und Cent über null.'
  }

  if (amountCents > largestPaymentCents) {
    return amountTooLarge
  }

  return null
}
