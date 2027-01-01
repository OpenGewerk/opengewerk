import type { Address } from './address.js'
import type { FileId, TenantOwned } from '@opengewerk/platform-domain'
import type { LetterheadId } from './identifier.js'

/**
 * What a business puts at the top and the bottom of every document it sends.
 *
 * One per business, and it belongs to the settings rather than to a document:
 * nobody types their bank details into an invoice. The template that shapes a
 * document lives in the repository, and what a business contributes is what
 * is true about itself. That is the cut the issue made, and it leaves no
 * editor for templates to build.
 *
 * Nothing here carries a period of validity, unlike the tax parameters, and it
 * does not need one. A document takes a copy of all of this at the moment it
 * is issued, so a business that moves writes its next invoice from the new
 * address and leaves every earlier one where it was.
 *
 * Every field may be empty while nothing has been issued. Which of them an
 * invoice cannot do without is decided by `missingDetails`, at the moment it
 * matters and with a sentence saying which one.
 */
export interface Letterhead extends TenantOwned, Address {
  readonly id: LetterheadId
  /**
   * The name the business trades under, in full. Section 14 (4) number 1 UStG
   * asks for the complete name, which for a sole trader includes a first and a
   * family name. Empty means the name the business was set up with.
   */
  readonly companyName: string | null
  readonly phone: string | null
  readonly email: string | null
  readonly website: string | null
  /** Steuernummer, as the tax office issued it. */
  readonly taxNumber: string | null
  /** Umsatzsteuer-Identifikationsnummer, `DE123456789`. */
  readonly vatId: string | null
  readonly iban: string | null
  readonly bic: string | null
  readonly bankName: string | null
  /** Registergericht, for a business in the commercial register. */
  readonly registerCourt: string | null
  /** Handelsregisternummer, `HRB 12345`. */
  readonly registerNumber: string | null
  /**
   * Who represents the business, as it has to appear on its letters: the
   * managing directors of a GmbH, the owner of an e. K. Free text, because
   * the legal forms say it in different words.
   */
  readonly managingDirectors: string | null
  readonly logoFileId: FileId | null
  /** The letter paper new documents are printed on (#1411), or null for the head with name and logo. */
  readonly paperFileId: FileId | null
  readonly paperLayout: LetterPaperLayout | null
  /** The one uploaded or changed last and not in use yet. File and layout are there together or not at all. */
  readonly paperDraftFileId: FileId | null
  readonly paperDraftLayout: LetterPaperLayout | null
}

/**
 * The fields a business writes, in the order the settings screen shows them.
 * The server reads a body through this list and nothing else.
 */
export const letterheadFields = [
  'companyName',
  'street',
  'houseNumber',
  'postalCode',
  'city',
  'country',
  'phone',
  'email',
  'website',
  'taxNumber',
  'vatId',
  'iban',
  'bic',
  'bankName',
  'registerCourt',
  'registerNumber',
  'managingDirectors',
] as const

export type LetterheadField = (typeof letterheadFields)[number]

/**
 * What each field is called on the screen, and in every sentence that names
 * one. Kept here so that the route that refuses a field and the screen that
 * shows it call it the same, and never by its key (#221).
 */
export const letterheadFieldLabels: Readonly<Record<LetterheadField, string>> = {
  companyName: 'Name auf den Belegen',
  street: 'Straße',
  houseNumber: 'Hausnummer',
  postalCode: 'Postleitzahl',
  city: 'Ort',
  country: 'Land',
  phone: 'Telefon',
  email: 'E-Mail',
  website: 'Website',
  taxNumber: 'Steuernummer',
  vatId: 'USt-IdNr.',
  iban: 'IBAN',
  bic: 'BIC',
  bankName: 'Bank',
  registerCourt: 'Registergericht',
  registerNumber: 'Registernummer',
  managingDirectors: 'Vertretung',
}

/**
 * The media types a logo may have.
 *
 * PNG and JPEG and nothing else. SVG would print the sharpest, and it is also
 * a document that can carry script: shown on the settings screen from the
 * application's own address, it would run there with the owner's session. The
 * renderer would be safe, the browser would not, and a logo is not worth a way
 * past the content security policy.
 */
export const logoMediaTypes = ['image/png', 'image/jpeg'] as const

export type LogoMediaType = (typeof logoMediaTypes)[number]

/** The largest logo the store takes, in bytes. A logo is not a photo. */
export const largestLogoBytes = 1_000_000

/**
 * How a document is laid out on a letter paper, in millimetres from the edge
 * of the sheet (#1411).
 *
 * One record with a version of its own, kept the same with the letterhead and
 * in the content of an issued document, so that a later version can place the
 * parts of a page freely and an earlier one stays readable. Every field is
 * always there: what a letter paper starts with is `defaultLetterPaperLayout`.
 */
export interface LetterPaperLayout {
  readonly version: typeof letterPaperLayoutVersion
  /** Which pages of a document the letter paper lies behind. */
  readonly pages: LetterPaperPages
  /**
   * From the top edge to the text on every page after the first. Holds only
   * while the letter paper lies behind all pages, and is kept for when it does
   * again.
   */
  readonly followingPagesTopMm: number
  /** Whether the small line with the sender is printed above the address. */
  readonly senderLine: boolean
  /** How much further up the footer stands, on every page. The text ends that much earlier. */
  readonly footerRaiseMm: number
}

export const letterPaperLayoutVersion = 1

/** The pages a letter paper lies behind: every one, or the first alone. */
export const letterPaperPages = ['all', 'first'] as const

export type LetterPaperPages = (typeof letterPaperPages)[number]

/** How a document is laid out on a letter paper until somebody says otherwise. */
export const defaultLetterPaperLayout: LetterPaperLayout = {
  version: letterPaperLayoutVersion,
  pages: 'all',
  followingPagesTopMm: 45,
  senderLine: true,
  footerRaiseMm: 0,
}

/** The room at the top of the following pages, from and to, in millimetres. */
export const followingPagesTopRange = { from: 15, to: 80 } as const

/** How much further up the footer may stand, from and to, in millimetres. */
export const footerRaiseRange = { from: 0, to: 20 } as const

function within(value: unknown, { from, to }: { readonly from: number; readonly to: number }) {
  return typeof value === 'number' && Number.isInteger(value) && value >= from && value <= to
}

/** Why a room at the top of the following pages is refused, or null for one that is fine. */
export function followingPagesTopProblem(value: unknown): string | null {
  const { from, to } = followingPagesTopRange

  return within(value, followingPagesTopRange)
    ? null
    : `Der Raum oben auf Folgeseiten muss zwischen ${String(from)} und ${String(to)} mm liegen, in ganzen Millimetern.`
}

/** Why the footer cannot stand that much further up, or null when it can. */
export function footerRaiseProblem(value: unknown): string | null {
  const { from, to } = footerRaiseRange

  return within(value, footerRaiseRange)
    ? null
    : `Die Fußzeile lässt sich um ${String(from)} bis ${String(to)} mm höher setzen, in ganzen Millimetern.`
}

/**
 * Why a layout is refused, with a sentence for the first field that is wrong,
 * or null for one that is whole. The one check of the server and the screen.
 */
export function letterPaperLayoutProblem(value: unknown): string | null {
  const layout = (value ?? {}) as Readonly<Record<string, unknown>>

  if (layout['version'] !== letterPaperLayoutVersion) {
    return 'Die Einstellungen des Briefpapiers fehlen oder haben eine unbekannte Fassung.'
  }

  if (!letterPaperPages.some((pages) => pages === layout['pages'])) {
    return 'Das Briefpapier liegt auf allen Seiten oder nur auf Seite 1, etwas anderes gibt es nicht.'
  }

  if (typeof layout['senderLine'] !== 'boolean') {
    return 'Die Absenderzeile über der Anschrift wird gedruckt oder weggelassen, etwas anderes gibt es nicht.'
  }

  return (
    followingPagesTopProblem(layout['followingPagesTopMm']) ??
    footerRaiseProblem(layout['footerRaiseMm'])
  )
}

/** Whether two layouts say the same, field by field: the database keeps no order of them. */
export function sameLetterPaperLayout(one: LetterPaperLayout, other: LetterPaperLayout): boolean {
  return (
    one.version === other.version &&
    one.pages === other.pages &&
    one.followingPagesTopMm === other.followingPagesTopMm &&
    one.senderLine === other.senderLine &&
    one.footerRaiseMm === other.footerRaiseMm
  )
}

/** The media types a letter paper may have, for the reasons a logo has them. */
export const letterPaperMediaTypes = logoMediaTypes

export type LetterPaperMediaType = LogoMediaType

/**
 * The largest letter paper the store takes, in bytes. It goes into every PDF
 * whole, and a proxy in front lets 2 MB through.
 */
export const largestLetterPaperBytes = 2_000_000

/** A4 upright at 150 dots per inch, the least that prints readable. */
export const smallestLetterPaper = { width: 1240, height: 1754 } as const

/** A4 upright at 300 dots per inch, with a little room for how programs round. */
export const largestLetterPaper = { width: 2550, height: 3600 } as const

/** How far the shape of a letter paper may be off from A4: one part in a hundred. */
export const letterPaperRatioTolerance = 0.01

/**
 * How long an IBAN is, for the countries that pay by SEPA. A zero too many at
 * the front of the account passes the check digits, and only the length shows
 * it. Of any other country the check digits have to do.
 */
const ibanLengths: Readonly<Record<string, number>> = {
  AD: 24,
  AL: 28,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  GI: 23,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  RS: 22,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  VA: 22,
}

/** Whether an account is in a country that pays by SEPA, by what its IBAN begins with. */
export function isSepaAccount(iban: string): boolean {
  return Object.hasOwn(ibanLengths, iban.slice(0, 2).toUpperCase())
}

/**
 * Whether an IBAN adds up, by the length of its country and the check digits
 * every IBAN carries (ISO 13616, modulo 97). It does not say the account exists, only that nothing was
 * mistyped, and a mistyped IBAN in a letterhead is printed on every invoice
 * until a customer's transfer bounces.
 *
 * Spaces are ignored, because an IBAN is usually typed in groups of four.
 */
export function ibanIsValid(value: string): boolean {
  const compact = value.replaceAll(/\s+/g, '').toUpperCase()

  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) {
    return false
  }

  if ((ibanLengths[compact.slice(0, 2)] ?? compact.length) !== compact.length) {
    return false
  }

  // The first four characters move to the end, letters become numbers from
  // ten upwards, and the whole is taken modulo 97 piece by piece, because it
  // is far longer than a number JavaScript can hold exactly.
  const rearranged = compact.slice(4) + compact.slice(0, 4)
  let remainder = 0

  for (const character of rearranged) {
    const digits = /\d/.test(character) ? character : String(character.charCodeAt(0) - 55)

    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97
    }
  }

  return remainder === 1
}
