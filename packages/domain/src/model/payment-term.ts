import type { DocumentKind } from './document.js'
import type { CashDiscountContent, PaymentTermContent } from './document-content.js'
import type { IsoDate } from '@opengewerk/platform-domain'

/**
 * The payment term of a document: how many days after its date the customer
 * has to pay.
 *
 * A business sets it once, in its settings, and every document takes it from
 * there. A single document can state its own, for the customer who agreed on
 * thirty days or the small job that is paid on the spot, and the documents
 * made out of it carry that along. The setting is a tenant parameter with a
 * period of validity like the others, `invoice.payment_term_days`, so a
 * document reads the one of its own date, and a draft from before a change
 * keeps the term it was written under.
 *
 * The default is what a business gets before it has set anything, and it is
 * the term most trade businesses write: fourteen days.
 */
export const defaultPaymentTermDays = 14

/**
 * The longest term accepted, a year. Not a legal limit, a guard against a
 * typing error: fourteen hundred days where fourteen were meant would print a
 * due date nobody intended.
 */
export const longestPaymentTermDays = 365

/**
 * The kinds that state a payment term.
 *
 * Every kind that asks for money, and the three the work is agreed on: the
 * quote, the estimate and the order confirmation state the term of the invoice
 * still to come, so that the customer accepts it together with the prices.
 * Not the report, which has no prices, not the delivery note, and not the two
 * correcting kinds: a cancellation or a credit note gives back, it asks for
 * nothing.
 */
export const paymentTermKinds = [
  'cost_estimate',
  'quote',
  'order_confirmation',
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
] as const satisfies readonly DocumentKind[]

export function statesPaymentTerm(kind: DocumentKind): boolean {
  return (paymentTermKinds as readonly DocumentKind[]).includes(kind)
}

/**
 * The kinds that ask for payment now and so carry the day it is due. A quote
 * states the term, an invoice turns it into a date.
 */
export const dueDateKinds = [
  'progress_invoice',
  'partial_invoice',
  'final_invoice',
  'recurring_invoice',
] as const satisfies readonly DocumentKind[]

export function carriesDueDate(kind: DocumentKind): boolean {
  return (dueDateKinds as readonly DocumentKind[]).includes(kind)
}

/**
 * What is wrong with a payment term somebody entered, as a sentence for the
 * screen, or null when nothing is.
 *
 * One function for the form, the routes and the sync, so that all of them
 * refuse the same values with the same words. Zero is a term: payable at once.
 */
export function paymentTermProblem(days: unknown): string | null {
  if (typeof days !== 'number' || !Number.isInteger(days)) {
    return 'Das Zahlungsziel ist eine ganze Zahl von Tagen.'
  }

  if (days < 0 || days > longestPaymentTermDays) {
    return (
      `Das Zahlungsziel liegt zwischen 0 und ${String(longestPaymentTermDays)} Tagen, ` +
      '0 heißt sofort zahlbar.'
    )
  }

  return null
}

/**
 * The cash discount a customer may take for paying early (#329): so many
 * hundredths of a percent off the whole amount, when paid within so many days
 * of the document date. Two per cent within ten days is `{ hundredths: 200,
 * days: 10 }`.
 *
 * One step, as a customer or a document states it. The content of a document
 * keeps a list (`PaymentTermContent.cashDiscounts`), so that a second step
 * later needs no new shape of what was frozen.
 */
export interface CashDiscountTerm {
  readonly hundredths: number
  readonly days: number
}

/**
 * The largest discount accepted, twenty per cent. Not a legal limit, a guard
 * against a typing error: twenty where two were meant would give away a fifth
 * of the invoice.
 */
export const largestCashDiscountHundredths = 2000

/**
 * What is wrong with a cash discount somebody entered, as a sentence for the
 * screen, or null when nothing is.
 *
 * Both empty is no discount of its own: a customer without one, a document
 * that takes the customer's. Both zero is a document that states none even
 * though its customer has one. Otherwise a rate above zero and up to
 * `largestCashDiscountHundredths`, and at least one day; that the days stay
 * within the payment term is `cashDiscountWithinTerm`, since the term may come
 * from somewhere else.
 */
export function cashDiscountProblem(hundredths: unknown, days: unknown): string | null {
  const empty = (value: unknown) => value === null || value === undefined

  if (empty(hundredths) && empty(days)) {
    return null
  }

  if (empty(hundredths) || empty(days)) {
    return 'Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.'
  }

  if (
    typeof hundredths !== 'number' ||
    !Number.isInteger(hundredths) ||
    typeof days !== 'number' ||
    !Number.isInteger(days)
  ) {
    return 'Das Skonto ist ein Satz in Prozent mit höchstens zwei Stellen nach dem Komma und eine ganze Zahl von Tagen.'
  }

  if (hundredths === 0 && days === 0) {
    return null
  }

  if (hundredths <= 0 || hundredths > largestCashDiscountHundredths) {
    return `Das Skonto liegt über 0 und höchstens bei ${percentText(largestCashDiscountHundredths)} %.`
  }

  if (days < 1 || days > longestPaymentTermDays) {
    return `Die Skontofrist liegt zwischen einem Tag und ${String(longestPaymentTermDays)} Tagen.`
  }

  return null
}

/**
 * The discount a document states, from its own two values or else its
 * customer's: null when it states none. A document's zero and zero says none
 * even though the customer has one.
 */
export function cashDiscountOf(
  own: { readonly hundredths: number | null; readonly days: number | null },
  customer: { readonly hundredths: number | null; readonly days: number | null } | null,
): CashDiscountTerm | null {
  const pick = own.hundredths !== null && own.days !== null ? own : customer

  if (pick === null || pick.hundredths === null || pick.days === null || pick.hundredths === 0) {
    return null
  }

  return { hundredths: pick.hundredths, days: pick.days }
}

/**
 * Whether a kind offers a cash discount (#329): every kind that states a
 * payment term, the progress invoice too since #1226. A final invoice takes
 * off a discount granted on one of them beside what came in.
 */
export function offersCashDiscount(kind: DocumentKind): boolean {
  return statesPaymentTerm(kind)
}

/**
 * Whether a kind takes the cash discount of its customer when it has none of
 * its own: every kind that offers one but the progress invoice, which offers
 * a discount only where it is agreed for it on the document (decided by
 * Moritz on 10.12.2026, #1226), as the VOB/B wants it agreed for payments on
 * account.
 */
export function takesCustomerCashDiscount(kind: DocumentKind): boolean {
  return offersCashDiscount(kind) && kind !== 'progress_invoice'
}

/**
 * Whether a discount fits a payment term: its days end at the due day at the
 * latest. A discount for paying after the amount is due would reward paying
 * late.
 */
export function cashDiscountWithinTerm(discount: CashDiscountTerm, termDays: number): boolean {
  return discount.days <= termDays
}

/**
 * What to tell the office about a discount that does not fit the term the
 * document ends up with, or null: such a discount is left off the document,
 * and the head of the document says so instead of the paper keeping quiet.
 */
export function cashDiscountNotice(
  discount: CashDiscountTerm | null,
  termDays: number,
): string | null {
  if (discount === null || cashDiscountWithinTerm(discount, termDays)) {
    return null
  }

  return (
    `Die Skontofrist von ${inDays(discount.days)} ist länger als das Zahlungsziel ` +
    `(${paymentTermLabel(termDays)}), deshalb nennt der Beleg kein Skonto.`
  )
}

/**
 * The amount a discount takes off a gross amount, in cents, rounded half up
 * to the cent like every amount of a document. Worked out once, when the
 * document is frozen, and kept with it.
 */
export function cashDiscountCents(grossCents: number, hundredths: number): number {
  return Math.round((grossCents * hundredths) / 10_000)
}

/**
 * The rate a person typed, "2", "2,5" or "2,25 %", in hundredths of a
 * percent; `Number.NaN` for anything else, which `cashDiscountProblem` then
 * refuses with its sentence, and null for an empty field.
 */
export function cashDiscountHundredthsFrom(input: string): number | null {
  // The sign at the end without a pattern, as `basisPointsFrom` does it.
  const trimmed = input.trim()
  const typed = trimmed.endsWith('%') ? trimmed.slice(0, -1).trim() : trimmed

  if (typed === '') {
    return null
  }

  const shaped = /^(\d{1,2})(?:[,.](\d{1,2}))?$/u.exec(typed)

  return shaped === null
    ? Number.NaN
    : Number(shaped[1]) * 100 + Number((shaped[2] ?? '').padEnd(2, '0'))
}

/** "2", "2,5", "2,25": a rate in hundredths of a percent, as a German reads it. */
export function percentText(hundredths: number): string {
  const whole = Math.trunc(hundredths / 100)
  const rest = hundredths % 100

  if (rest === 0) {
    return String(whole)
  }

  return `${String(whole)},${String(rest).padStart(2, '0').replace(/0$/, '')}`
}

/** "2.00", "2.50": a rate as XRechnung wants it in BT-20, with a point and two digits. */
export function percentForEInvoice(hundredths: number): string {
  return `${String(Math.trunc(hundredths / 100))}.${String(hundredths % 100).padStart(2, '0')}`
}

const euros = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })

/** "06.10.2026", the way a German reads a date. */
function day(on: IsoDate): string {
  return `${on.slice(8, 10)}.${on.slice(5, 7)}.${on.slice(0, 4)}`
}

/** "14 Tagen", and "einem Tag" for the one case German says differently. */
function inDays(days: number): string {
  return days === 1 ? 'einem Tag' : `${String(days)} Tagen`
}

/**
 * How many days, in the words the office reads next to a document or in the
 * settings: "14 Tage", "1 Tag", and "sofort" for zero.
 */
export function paymentTermLabel(days: number): string {
  if (days === 0) {
    return 'sofort'
  }

  return days === 1 ? '1 Tag' : `${String(days)} Tage`
}

/**
 * The sentence a document prints about its payment term, in German because a
 * customer reads it.
 *
 * An invoice names the day, since it has a date to count from. A quote cannot:
 * the invoice it speaks of has no date yet, so it names the days after it.
 * "Ohne Abzug" says when the full amount is due; a cash discount (#329)
 * follows in a sentence of its own, with its day and its amount on an
 * invoice and its days on a quote.
 */
export function paymentTermText(term: PaymentTermContent): string {
  return [termSentence(term), ...term.cashDiscounts.map(cashDiscountSentence)].join(' ')
}

function termSentence(term: PaymentTermContent): string {
  if (term.dueOn !== null) {
    return term.days === 0
      ? 'Zahlbar sofort ohne Abzug.'
      : `Zahlbar ohne Abzug bis zum ${day(term.dueOn)}.`
  }

  return term.days === 0
    ? 'Zahlungsbedingungen: zahlbar sofort nach Rechnungsstellung ohne Abzug.'
    : `Zahlungsbedingungen: zahlbar innerhalb von ${inDays(term.days)} nach Rechnungsstellung ` +
        'ohne Abzug.'
}

function cashDiscountSentence(discount: CashDiscountContent): string {
  const rate = `${percentText(discount.hundredths)} % Skonto`

  if (discount.until === null || discount.amountCents === null || discount.payableCents === null) {
    return `Bei Zahlung innerhalb von ${inDays(discount.days)} nach Rechnungsstellung ${rate}.`
  }

  return (
    `Bei Zahlung bis zum ${day(discount.until)} gewähren wir ${rate} ` +
    `(${euros.format(discount.amountCents / 100)}), zu zahlen sind dann ` +
    `${euros.format(discount.payableCents / 100)}.`
  )
}

/**
 * The lines of a cash discount as XRechnung wants them in BT-20 (BR-DE-18):
 * `#SKONTO#TAGE=10#PROZENT=2.00#`, each on its own line and each followed by
 * a line break. The discount is on the whole amount due, so no base amount.
 */
export function cashDiscountLinesForEInvoice(term: PaymentTermContent): string {
  return term.cashDiscounts
    .map(
      (discount) =>
        `#SKONTO#TAGE=${String(discount.days)}#PROZENT=${percentForEInvoice(discount.hundredths)}#\n`,
    )
    .join('')
}
