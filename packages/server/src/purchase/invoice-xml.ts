import { isCalendarDay, type IsoDate } from '@opengewerk/domain'
import { centsOfAmount, decimalOf, type UnreadValue } from '@opengewerk/domain/received-invoice'
import {
  ParseOption,
  type XmlAttribute,
  XmlDocument,
  XmlElement,
  type XmlNode,
  XmlParseError,
} from 'libxml2-wasm'

/**
 * The XML of an invoice somebody else wrote (#337): read without trusting it.
 *
 * Nothing it names is ever fetched, no file and no address, and a document
 * that brings a document type is refused whole: an e-invoice has none, and it
 * is how a file of a kilobyte grows to gigabytes, or asks for `/etc/passwd`.
 */

/** A file that is no invoice OpenGewerk can read, with the sentence that says why. */
export class UnreadableInvoice extends Error {}

/** One too large to be read, whatever is in it: whoever reads something else says so in its own words. */
export class OversizedInvoice extends UnreadableInvoice {}

/** The most the XML of an invoice may weigh; the parser builds a tree many times its size. */
export const largestInvoiceXmlBytes = 10_000_000

/**
 * How many tags and attributes may still be read. A tree takes time with every
 * one of them, in which nobody else is answered, and ten megabytes of empty
 * ones have many times as many as any invoice of that size. Whoever reads several files in
 * one go hands in one budget for all of them: packed, fifty fit into a mail.
 */
export interface XmlBudget {
  tags: number
  /** How much text may still be read out of them, in characters. */
  text: number
}

/** Enough for an invoice with thousands of lines. */
export const invoiceTags = 500_000

/**
 * How much text may be read out of an invoice, in characters. A value of
 * megabytes that is read again with every one of thousands of entries comes to
 * gigabytes, however small the file is; an invoice is read through a few times.
 */
export const mostText = 4 * largestInvoiceXmlBytes

/** What is left of it for the file that is open. One is read from beginning to end before the next. */
let textLeft = 0

function counted(text: string): string {
  textLeft -= text.length

  if (textLeft < 0) {
    throw new OversizedInvoice('Die XML-Datei ergibt mehr Text, als eine Rechnung je hat.')
  }

  return text
}

/** The tags and attributes of a file by their `<` and `=`, counted no further than to one more than `most`. */
function tagsIn(bytes: Uint8Array, most: number): number {
  let tags = 0

  for (const sign of [60, 61]) {
    for (let at = bytes.indexOf(sign); at >= 0 && tags <= most; at = bytes.indexOf(sign, at + 1)) {
      tags += 1
    }
  }

  return tags
}

export function withInvoiceXml<Result>(
  bytes: Uint8Array,
  read: (root: XmlElement) => Result,
  budget: XmlBudget = { tags: invoiceTags, text: mostText },
): Result {
  if (bytes.byteLength > largestInvoiceXmlBytes) {
    throw new OversizedInvoice('Die XML-Datei ist größer als 10 MB und wird nicht gelesen.')
  }

  const tags = tagsIn(bytes, budget.tags)

  if (tags > budget.tags) {
    throw new OversizedInvoice('Die XML-Datei hat mehr Elemente, als eine Rechnung je hat.')
  }

  budget.tags -= tags

  let document: XmlDocument

  try {
    document = XmlDocument.fromBuffer(bytes, {
      option:
        ParseOption.XML_PARSE_NO_XXE |
        ParseOption.XML_PARSE_NONET |
        ParseOption.XML_PARSE_NO_SYS_CATALOG,
    })
  } catch (error) {
    if (error instanceof XmlParseError) {
      throw new UnreadableInvoice('Die Datei ist kein lesbares XML.')
    }

    throw error
  }

  try {
    if (document.dtd !== null) {
      throw new UnreadableInvoice(
        'Die Datei bringt eine Dokumenttyp-Definition mit. Eine E-Rechnung hat keine, deshalb wird sie nicht gelesen.',
      )
    }

    textLeft = budget.text

    try {
      return read(document.root)
    } finally {
      budget.text = textLeft
    }
  } finally {
    document.dispose()
  }
}

/** The namespaces the values of an invoice stand in, whatever prefix a file gives them. */
const valueNamespaces = new Set([
  'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
  'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
  'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
  'urn:un:unece:uncefact:data:standard:QualifiedDataType:100',
])

/**
 * The elements of an invoice by their names, which have one meaning at their
 * place in either syntax. One of the same name in a namespace the standard
 * does not write it in is none of them: an `ID` beside the one of the invoice
 * would pass for its number. An element that is not there reads as empty.
 */
export class Part {
  private byName: ReadonlyMap<string, readonly Part[]> | undefined

  constructor(
    private readonly element: XmlElement | null,
    /** The namespaces its values stand in: those of an invoice, unless another file is read (#333). */
    private readonly namespaces: ReadonlySet<string> = valueNamespaces,
  ) {}

  get exists(): boolean {
    return this.element !== null
  }

  /** The children with a name, in the order of the file. */
  all(name: string): readonly Part[] {
    return this.children().get(name) ?? []
  }

  /**
   * The children by their names. Gone through once and kept: asked for value
   * by value, a file with a million of them would be gone through as often.
   */
  private children(): ReadonlyMap<string, readonly Part[]> {
    if (this.byName === undefined) {
      const byName = new Map<string, Part[]>()

      for (let node = this.element?.firstChild ?? null; node !== null; node = node.next) {
        if (this.isPart(node)) {
          const named = byName.get(node.name)

          if (named === undefined) {
            byName.set(node.name, [new Part(node, this.namespaces)])
          } else {
            named.push(new Part(node, this.namespaces))
          }
        }
      }

      this.byName = byName
    }

    return this.byName
  }

  /** The first element along a way of names. */
  at(...names: readonly string[]): Part {
    return names.reduce<Part>((part, name) => part.first(name), this)
  }

  private first(name: string): Part {
    return this.children().get(name)?.[0] ?? new Part(null, this.namespaces)
  }

  private isPart(node: XmlNode): node is XmlElement {
    return node instanceof XmlElement && this.namespaces.has(node.namespaceUri)
  }

  /**
   * What it holds, gone through once and kept: a value asked for with every one
   * of thousands of entries would have all of its elements gone through as often.
   */
  private written: string | undefined

  /** The text along a way of names, trimmed, or null where there is none. */
  text(...names: readonly string[]): string | null {
    const part = names.length === 0 ? this : this.at(...names)

    part.written ??= part.element?.content ?? ''

    const content = counted(part.written).trim()

    return content === '' ? null : content
  }

  attribute(name: string): string | null {
    const found = this.element?.attrs.find((each: XmlAttribute) => each.name === name)
    const value = found === undefined ? '' : counted(found.value).trim()

    return value === '' ? null : value
  }
}

/**
 * The values of one file, with what could not be read kept by its business
 * term, and by its `place` where a file has several: a date that is none and
 * an amount with a comma are null and named, so that nobody takes them for
 * missing.
 */
export class Values {
  readonly unread: UnreadValue[] = []

  amount(term: string, part: Part, place?: number): number | null {
    const written = part.text()

    if (written === null) {
      return null
    }

    const cents = centsOfAmount(written)

    if (cents === null) {
      this.illegible(term, written, place)
    }

    return cents
  }

  /** A rate, a quantity or a price, as it stands there. */
  decimal(term: string, part: Part, place?: number): string | null {
    const written = part.text()

    if (written === null) {
      return null
    }

    const decimal = decimalOf(written)

    if (decimal === null) {
      this.illegible(term, written, place)
    }

    return decimal
  }

  /** A day as UBL writes it, with the zone `xs:date` allows behind it. */
  day(term: string, part: Part): IsoDate | null {
    const written = part.text()

    return written === null
      ? null
      : this.calendarDay(
          term,
          written,
          /^\d{4}-\d{2}-\d{2}(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/.test(written)
            ? written.slice(0, 10)
            : '',
        )
  }

  /**
   * A day as CII writes it: eight digits, in the format 102, the only one EN
   * 16931 allows. A file that names none means this one; another, with a time
   * or a week, is no day for anybody to guess.
   */
  digits(term: string, part: Part): IsoDate | null {
    const written = part.text()

    return written === null
      ? null
      : this.calendarDay(
          term,
          written,
          /^\d{8}$/.test(written) && (part.attribute('format') ?? '102') === '102'
            ? `${written.slice(0, 4)}-${written.slice(4, 6)}-${written.slice(6, 8)}`
            : '',
        )
  }

  private calendarDay(term: string, written: string, day: string): IsoDate | null {
    if (isCalendarDay(day)) {
      return day as IsoDate
    }

    this.illegible(term, written)

    return null
  }

  /** Kept by whole characters: half of one is no text the database takes. */
  illegible(term: string, written: string, place?: number): void {
    if (this.unread.length < mostUnread) {
      this.unread.push({
        term,
        value: [...written.slice(0, 200)].slice(0, 100).join(''),
        ...(place === undefined ? {} : { place }),
      })
    }
  }
}

/** The most values named as illegible; a file with more of them is none for a program. */
const mostUnread = 1_000

/** Whether a switch is on, in either way XML Schema writes it. */
export function isTrue(written: string | null): boolean {
  return written === 'true' || written === '1'
}

/** Whether an amount is in the currency of its invoice: it names it, or it names none. */
export function isIn(written: string | null, currency: string | null): boolean {
  return written === null || currency === null || written === currency
}

/**
 * The digits of a text in Base64, or null where it is none: Node would read
 * the alphabet of addresses too and leave out what it does not know, and the
 * paper would come out as another one. Padding that was left off loses nothing.
 */
export function base64Of(written: string): string | null {
  const digits = written.replace(/\s+/g, '').replace(/={1,2}$/, '')

  return digits === '' || digits.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(digits) ? null : digits
}

/** How many bytes these digits stand for, without decoding them. */
export const base64Bytes = (digits: string): number => Math.floor((digits.length * 3) / 4)

/** An address in the lines a file has for it beside the street, in one. */
export function inOneLine(...parts: readonly (string | null)[]): string | null {
  return parts.filter((part) => part !== null).join(', ') || null
}
