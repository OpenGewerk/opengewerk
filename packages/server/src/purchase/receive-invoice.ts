import {
  invoiceFindings,
  type InvoiceFinding,
  numberKeyOf,
  type ReceivedInvoice,
  sellerKeyOf,
} from '@opengewerk/domain/received-invoice'

import { ciiSchemaFaults } from '../documents/cii-schema.js'
import { papersOf } from './invoice-papers.js'
import { UnreadableInvoice, withInvoiceXml, type XmlBudget } from './invoice-xml.js'
import { isPdf } from './is-pdf.js'
import { invoiceInPdf } from './pdf-invoice.js'
import type { InvoiceToKeep } from './read-received.js'
import { readCii } from './read-cii.js'
import { readUbl } from './read-ubl.js'

/**
 * Reading the e-invoice somebody else made. How long that takes is up to the
 * file, so all of this runs in a thread that can be ended, and only there:
 * whoever wants to read one asks `readReceived` (`read-received.ts`).
 */

/** What came out of a file: the invoice, and the XML that is the invoice. */
export interface InvoiceOfFile {
  readonly container: 'xml' | 'pdf'
  /** The XML itself: the file, or what the PDF carried. */
  readonly xml: Uint8Array
  readonly invoice: ReceivedInvoice
}

const ciiNamespace = 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100'
const ublNamespaces: Readonly<Record<string, string>> = {
  Invoice: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  CreditNote: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
}

/** The most papers an invoice may bring along: each of them goes through the virus scanner. */
export const mostInvoiceAttachments = 50

/**
 * Reads an e-invoice out of a file (#337): XRechnung in UBL or CII, or the PDF
 * of ZUGFeRD from 2.0 and Factur-X with the XML inside. Throws
 * `UnreadableInvoice` with the sentence for the office where it holds none.
 */
export async function readInvoiceFile(
  bytes: Uint8Array,
  budget: XmlBudget & { left: number },
): Promise<InvoiceOfFile> {
  if (isPdf(bytes)) {
    const xml = await invoiceInPdf(bytes, budget)

    return { container: 'pdf', xml, invoice: readInvoiceXml(xml, budget) }
  }

  return { container: 'xml', xml: bytes, invoice: readInvoiceXml(bytes, budget) }
}

export function readInvoiceXml(xml: Uint8Array, budget?: XmlBudget): ReceivedInvoice {
  const invoice = withInvoiceXml(
    xml,
    (root) => {
      if (root.name === 'CrossIndustryInvoice' && root.namespaceUri === ciiNamespace) {
        return readCii(root)
      }

      if (ublNamespaces[root.name] === root.namespaceUri) {
        return readUbl(root)
      }

      throw new UnreadableInvoice(
        root.name === 'CrossIndustryDocument'
          ? 'Das ist ZUGFeRD in der Fassung 1.0. Sie entspricht nicht EN 16931 und gilt nicht als E-Rechnung. Bitte die Rechnung in einem heutigen Format anfordern.'
          : 'Die Datei ist XML, aber keine Rechnung in UBL oder CII.',
      )
    },
    budget,
  )

  if (invoice.attachments.length > mostInvoiceAttachments) {
    throw new UnreadableInvoice(
      `Die Rechnung bringt mehr als ${String(mostInvoiceAttachments)} Anhänge mit und wird nicht gelesen.`,
    )
  }

  return invoice
}

/** The profile EXTENDED by its whole name, of Factur-X and of ZUGFeRD 2.0. */
const extendedProfile =
  /^urn:cen\.eu:en16931:2017#conformant#urn:(?:factur-x\.eu|zugferd\.de):\dp\d:extended$/

/**
 * What the schema says against an invoice, as findings beside the ones of the
 * rules: a file can hold every value and still write them where no program
 * looks. Of CII, whose schema OpenGewerk writes against itself; the one of
 * UBL is not in the repository. Not of the profile EXTENDED of ZUGFeRD either:
 * it is written against a later schema (D22B), whose new elements this one
 * would call wrong.
 */
export function schemaFindings(
  xml: Uint8Array,
  specification: string | null,
): readonly InvoiceFinding[] {
  return withInvoiceXml(xml, (root) =>
    root.name === 'CrossIndustryInvoice' && !extendedProfile.test(specification ?? '')
      ? ciiSchemaFaults(root.doc).map((fault) => ({
          rule: 'Schema',
          text: `Die Datei hält das Schema von UN/CEFACT CII nicht ein. ${fault}`,
        }))
      : [],
  )
}

/** The most findings an invoice keeps: one with ten thousand bad lines says the same ten thousand times. */
export const mostFindings = 100

/** What the schema and the rules say against an invoice, as many of it as anybody reads. */
function findingsOf(xml: Uint8Array, invoice: ReceivedInvoice): readonly InvoiceFinding[] {
  const findings = [...schemaFindings(xml, invoice.specification), ...invoiceFindings(invoice)]

  return findings.length <= mostFindings
    ? findings
    : [
        ...findings.slice(0, mostFindings),
        {
          rule: '',
          text: `Dazu ${String(findings.length - mostFindings)} weitere.`,
          more: findings.length - mostFindings,
        },
      ]
}

/** A value for a column, shortened where a file writes more than anybody reads. */
const within = (text: string | null, most: number): string | null =>
  text === null ? null : [...text.slice(0, 2 * most)].slice(0, most).join('')

/** What is kept of an invoice that is taken in: what the list and the search need. */
export const invoiceToKeep = ({ container, xml, invoice }: InvoiceOfFile): InvoiceToKeep => ({
  container,
  syntax: invoice.syntax,
  type: within(invoice.type, 20),
  number: within(invoice.number, 200),
  numberKey: within(numberKeyOf(invoice.number), 200),
  sellerName: within(invoice.seller.name, 300),
  sellerKey: within(sellerKeyOf(invoice.seller), 300),
  issuedOn: invoice.issuedOn,
  dueOn: invoice.dueOn,
  currency: within(invoice.currency, 20),
  grossCents: invoice.totals.grossCents,
  payableCents: invoice.totals.payableCents,
  findings: findingsOf(xml, invoice),
})

/**
 * The papers that came inside the invoice (BG-24), in the order of
 * `attachments`, taken out of their Base64 for the virus scanner: it sees the
 * file as it came and not what is written in it as text.
 */
export function readInvoiceAttachments(xml: Uint8Array): readonly Uint8Array<ArrayBuffer>[] {
  return withInvoiceXml(xml, (root) => papersOf(root).map(taken))
}

/**
 * One of them by its place, or null where there is none. Read out only when
 * somebody opens it: a delivery note can weigh more than everything around it.
 */
export function readInvoiceAttachment(
  xml: Uint8Array,
  place: number,
): Uint8Array<ArrayBuffer> | null {
  return withInvoiceXml(xml, (root) => {
    const content = papersOf(root)[place]

    return content === undefined ? null : taken(content)
  })
}

const taken = (content: string) => new Uint8Array(Buffer.from(content, 'base64'))
