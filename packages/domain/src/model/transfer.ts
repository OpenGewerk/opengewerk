import type { DocumentKind } from './document.js'
import { carriesDueDate } from './payment-term.js'

/**
 * What the customer states when they transfer the money (#1466): one value,
 * frozen with the document, that the sentence under the payment term, the
 * e-invoice (BT-83) and the QR code (#1468) all read. Three places that each
 * worked it out for themselves could name three numbers.
 */
export interface TransferContent {
  /** The number of the document, which the bank reconciliation looks for. */
  readonly reference: string
  /** What is to be paid with the document, a cash discount not taken off. */
  readonly amountCents: number
  /** Whether the business prints the QR code (#1468) on its documents of that day. */
  readonly code: boolean
}

/**
 * What to transfer for a document that gets this number, or null where nothing
 * is: for every kind that asks for no money, and for an invoice whose progress
 * invoices paid all of it. A draft has no number yet and nothing of this: a
 * placeholder would sooner or later be typed into a transfer.
 */
export function transferOf(
  document: { readonly kind: DocumentKind; readonly number: string },
  amountCents: number,
  code: boolean,
): TransferContent | null {
  const asks = carriesDueDate(document.kind) || document.kind === 'dunning_notice'

  return asks && amountCents > 0 ? { reference: document.number, amountCents, code } : null
}

/** The sentence under the payment term, which the customer reads. */
export function transferText(kind: DocumentKind, transfer: TransferContent): string {
  return kind === 'dunning_notice'
    ? // The business names its steps itself, and one may be called a payment reminder.
      `Bitte geben Sie bei der Überweisung die Nummer ${transfer.reference} an. ` +
        'Zahlen Sie nur eine einzelne Rechnung, geben Sie deren Nummer an.'
    : `Bitte geben Sie bei der Überweisung die Rechnungsnummer ${transfer.reference} an.`
}

/** Who receives the money, as the letterhead of the document has it. */
export interface TransferPayee {
  readonly name: string
  readonly iban: string | null
  readonly bic: string | null
}

/** The limits of the guideline of the European Payments Council (EPC069-12). */
const codeLimits = { nameLength: 70, referenceLength: 140, cents: 99_999_999_999, bytes: 331 }

/** What the IBANs of the European Economic Area begin with. They need no BIC. */
const economicArea =
  'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(
    ' ',
  )

/**
 * What the IBANs of the others begin with that take part in SEPA (EPC409-09),
 * as Switzerland does: good only with the BIC. Guernsey, Jersey and the Isle of
 * Man have the ones of the United Kingdom. To any other country no such
 * transfer goes, and a code for one would be refused by the app of the bank.
 */
const restOfSepa = 'AD AL CH GB GI MC MD ME MK RS SM VA'.split(' ')

/** A value on one line and without what a bank would not take around it. */
const onOneLine = (value: string) => value.replaceAll(/\s+/g, ' ').trim()

/** A BIC as the guideline has it: eight signs, or eleven with the branch. */
const isBic = (value: string) => /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/.test(value)

const withoutSpaces = (value: string) => value.replaceAll(/\s+/g, '').toUpperCase()

/** How many bytes a text takes in UTF-8. */
function bytesOf(value: string): number {
  return [...value].reduce((sum, sign) => {
    const code = sign.codePointAt(0) ?? 0

    return sum + (code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4)
  }, 0)
}

/**
 * What the QR code of a document says, as the apps of the banks read it: the
 * EPC QR code, also called GiroCode. Null where there is none to print: the
 * business wants none, its letterhead has no account, has one outside of SEPA or
 * lacks the BIC of one that needs it, or what it would say goes beyond the
 * guideline.
 *
 * Eleven lines, and an empty one stays: without the BIC the fifth is empty,
 * and one line less would move every value behind it into the wrong field.
 */
export function transferCodeOf(transfer: TransferContent, payee: TransferPayee): string | null {
  const iban = withoutSpaces(payee.iban ?? '')
  // One that is none would spoil the code, which most accounts need none for.
  const stated = withoutSpaces(payee.bic ?? '')
  const bic = isBic(stated) ? stated : ''
  const country = iban.slice(0, 2)
  // By characters, not by the halves of one that needs two.
  const name = [...onOneLine(payee.name)].slice(0, codeLimits.nameLength).join('').trim()

  if (
    !transfer.code ||
    iban === '' ||
    name === '' ||
    !(economicArea.includes(country) || (bic !== '' && restOfSepa.includes(country))) ||
    transfer.amountCents > codeLimits.cents ||
    transfer.reference.length > codeLimits.referenceLength
  ) {
    return null
  }

  const euros = String(Math.trunc(transfer.amountCents / 100))
  const cents = String(transfer.amountCents % 100).padStart(2, '0')
  const said = [
    'BCD',
    '002',
    // UTF-8, so that an "ü" in the name arrives as one.
    '1',
    'SCT',
    bic,
    name,
    iban,
    `EUR${euros}.${cents}`,
    // The purpose and the structured reference, which it has not.
    '',
    '',
    onOneLine(transfer.reference),
  ].join('\n')

  // Its own limit, whatever the single fields add up to: an umlaut counts twice.
  return bytesOf(said) > codeLimits.bytes ? null : said
}
