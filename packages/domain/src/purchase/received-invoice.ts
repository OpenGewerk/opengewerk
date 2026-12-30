import type { IsoDate } from '@opengewerk/platform-domain'

/**
 * An e-invoice a business received (#337, Feature-Gliederung 4.7), read out of
 * either syntax of EN 16931 into one shape: what UBL and CII call by different
 * names is the same business term, and the numbers in the comments are theirs.
 *
 * It holds what the file says, right or wrong. Nothing is worked out, filled
 * in or put right here: whether the invoice holds together is a question of
 * its own, and the original file stays the invoice.
 */

export const invoiceSyntaxes = ['cii', 'ubl'] as const

export type InvoiceSyntax = (typeof invoiceSyntaxes)[number]

export const invoiceSyntaxLabels: Readonly<Record<InvoiceSyntax, string>> = {
  cii: 'UN/CEFACT CII',
  ubl: 'UBL 2.1',
}

/** Who wrote the invoice or got it, BG-4 and BG-7. */
export interface InvoiceParty {
  /** BT-27 or BT-44. */
  readonly name: string | null
  /** The name it trades under, BT-28 or BT-45. */
  readonly tradingName: string | null
  /** BT-31 or BT-48. */
  readonly vatId: string | null
  /** The number of the tax office, BT-32; only a seller has one. */
  readonly taxNumber: string | null
  /** BT-30 or BT-47: the commercial register, for one. */
  readonly registration: string | null
  /** BT-29 or BT-46: the number the other side knows it by. */
  readonly identifier: string | null
  readonly street: string | null
  readonly addition: string | null
  readonly postalCode: string | null
  readonly city: string | null
  readonly country: string | null
  readonly contactName: string | null
  readonly phone: string | null
  readonly email: string | null
  /** Where it takes e-invoices, where that is an e-mail address (BT-34 or BT-49). */
  readonly electronicAddress: string | null
}

/** One rate of one category in the VAT breakdown, BG-23. */
export interface InvoiceTax {
  /** The code of EN 16931: S, Z, E, AE, K, G, O, L or M (BT-118). */
  readonly category: string | null
  /** In percent as written, "19" or "19.00" (BT-119). */
  readonly rate: string | null
  readonly taxableCents: number | null
  readonly taxCents: number | null
  /** Why no tax is charged, in words or as a code (BT-120, BT-121). */
  readonly exemption: string | null
}

/** An allowance or a charge on the whole invoice, BG-20 and BG-21. */
export interface InvoiceAllowance {
  readonly charge: boolean
  readonly amountCents: number | null
  readonly reason: string | null
  readonly category: string | null
  readonly rate: string | null
}

/** A line of the invoice, BG-25. */
export interface InvoiceLine {
  readonly number: string | null
  readonly name: string | null
  readonly description: string | null
  /** The article number of the seller, BT-155. */
  readonly sellerArticle: string | null
  /** A number like the GTIN, BT-157. */
  readonly standardArticle: string | null
  readonly note: string | null
  /** As written, since a quantity may have more places than a cent. */
  readonly quantity: string | null
  readonly unit: string | null
  /** The net price of one `priceBase`, as written. */
  readonly unitPrice: string | null
  readonly priceBase: string | null
  readonly netCents: number | null
  readonly category: string | null
  readonly rate: string | null
}

/** A way to pay the invoice, BG-16. */
export interface InvoicePayment {
  /** The code of UNTDID 4461: 58 for a SEPA transfer, 59 for a direct debit. */
  readonly means: string | null
  readonly iban: string | null
  readonly accountName: string | null
  readonly bic: string | null
  /** What to write on the transfer, BT-83. */
  readonly reference: string | null
}

/** The totals, BG-22, in cents of the currency of the invoice. */
export interface InvoiceTotals {
  readonly linesCents: number | null
  readonly allowancesCents: number | null
  readonly chargesCents: number | null
  readonly netCents: number | null
  readonly taxCents: number | null
  /** How often the file says the tax in the currency of the invoice, where it is more than once. */
  readonly taxGiven?: number
  /** That the file names no currency at the tax, which CII asks for (BT-110). */
  readonly taxWithoutCurrency?: true
  readonly grossCents: number | null
  readonly prepaidCents: number | null
  readonly roundingCents: number | null
  readonly payableCents: number | null
}

/** A paper that came inside the invoice, BG-24. */
export interface InvoiceAttachment {
  readonly name: string | null
  readonly mediaType: string | null
  readonly sizeBytes: number
}

/** Something in the file that is written in a way that says nothing, by its business term. */
export interface UnreadValue {
  readonly term: string
  readonly value: string
  /** The line, the allowance or the tax it stands at, counted from 0, where there are several. */
  readonly place?: number
}

export interface ReceivedInvoice {
  readonly syntax: InvoiceSyntax
  /** What the file says it conforms to, BT-24. */
  readonly specification: string | null
  readonly number: string | null
  /** The code of UNTDID 1001, BT-3: 380 for an invoice, 381 for a credit note. */
  readonly type: string | null
  readonly issuedOn: IsoDate | null
  readonly dueOn: IsoDate | null
  readonly deliveredOn: IsoDate | null
  readonly periodFrom: IsoDate | null
  readonly periodUntil: IsoDate | null
  readonly currency: string | null
  readonly buyerReference: string | null
  readonly orderReference: string | null
  readonly notes: readonly string[]
  /** The invoices it corrects or follows, BG-3. */
  readonly precedes: readonly { readonly number: string | null; readonly on: IsoDate | null }[]
  readonly seller: InvoiceParty
  /** The VAT id of whoever answers for the tax of a seller from abroad, BT-63. */
  readonly representativeVatId: string | null
  readonly buyer: InvoiceParty
  readonly lines: readonly InvoiceLine[]
  readonly allowances: readonly InvoiceAllowance[]
  readonly taxes: readonly InvoiceTax[]
  readonly totals: InvoiceTotals
  readonly payments: readonly InvoicePayment[]
  readonly paymentTerms: string | null
  /** The papers that came inside the file, BG-24, by name and size. */
  readonly attachments: readonly InvoiceAttachment[]
  readonly unread: readonly UnreadValue[]
}

/** The codes of UNTDID 1001 that take money back rather than ask for it. */
const creditCodes = new Set([
  '81',
  '83',
  '261',
  '262',
  '296',
  '308',
  '381',
  '396',
  '420',
  '458',
  '532',
])

/** Whether the invoice is a credit note, whose amounts are written without a sign. */
export function isCreditNote(invoice: Pick<ReceivedInvoice, 'type'>): boolean {
  return invoice.type !== null && creditCodes.has(invoice.type)
}

/** The most an amount may come to, which stays a whole number of cents. */
const largestCents = 999_999_999_999_99

/**
 * An amount as a file writes it, in cents, or null where it is none: EN 16931
 * allows two places and a point, and a third place that says something is no
 * amount anybody can pay. "12.50", "12.5", "-3" and "12.500" are amounts,
 * "12,50" and "1e3" are none.
 */
export function centsOfAmount(written: string): number | null {
  // A point at the beginning or the end is a number to XML Schema as well.
  const found = /^([+-]?)(?=\.?\d)(\d{0,13})(?:\.(\d{0,30}))?$/.exec(written.trim())

  if (found === null) {
    return null
  }

  const [, sign, whole = '', places = ''] = found

  if (/[1-9]/.test(places.slice(2))) {
    return null
  }

  const cents = Number(whole) * 100 + Number(places.slice(0, 2).padEnd(2, '0'))

  if (cents > largestCents) {
    return null
  }

  return sign === '-' && cents !== 0 ? -cents : cents
}

/**
 * A number that is no amount, as a file writes it: a rate, a quantity or a
 * price, which may have more places than a cent. Kept as it stands, with a
 * digit before its point, or null where it is none: "19,00" and "viel".
 */
export function decimalOf(written: string): string | null {
  const found = /^([+-]?)(?=\.?\d)(\d{0,15})(?:\.(\d{0,20}))?$/.exec(written.trim())

  if (found === null) {
    return null
  }

  const [, sign = '', whole = '', places = ''] = found

  return `${sign === '-' ? '-' : ''}${whole === '' ? '0' : whole}${places === '' ? '' : `.${places}`}`
}

/**
 * The seller of an invoice written one way, by which two files of the same
 * invoice find each other: the VAT id, else the number of the tax office, else
 * the name. Null where the file names none of them.
 */
export function sellerKeyOf(seller: Pick<InvoiceParty, 'vatId' | 'taxNumber' | 'name'>) {
  const vatId = seller.vatId?.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase() ?? ''
  const taxNumber = seller.taxNumber?.replace(/\D/g, '') ?? ''
  const name = seller.name?.replace(/\s+/g, ' ').trim().toLowerCase() ?? ''

  if (vatId !== '') {
    return `vat:${vatId}`
  }

  if (taxNumber !== '') {
    return `tax:${taxNumber}`
  }

  return name === '' ? null : `name:${name}`
}

/** The number of an invoice written one way: without spaces, in capitals. */
export function numberKeyOf(number: string | null): string | null {
  const key = number?.replace(/\s+/g, '').toUpperCase() ?? ''

  return key === '' ? null : key
}
