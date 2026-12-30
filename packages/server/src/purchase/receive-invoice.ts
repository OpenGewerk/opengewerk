import type { InvoiceFinding, ReceivedInvoice } from '@opengewerk/domain/received-invoice'

import { ciiSchemaFaults } from '../documents/cii-schema.js'
import { papersOf } from './invoice-papers.js'
import { UnreadableInvoice, withInvoiceXml, type TagBudget } from './invoice-xml.js'
import { embeddedInvoice } from './embedded-invoice.js'
import { readCii } from './read-cii.js'
import { readUbl } from './read-ubl.js'

/** What came out of a file: the invoice, and the XML that is the invoice. */
export interface ReadFile {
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
export async function readInvoiceFile(bytes: Uint8Array, budget?: TagBudget): Promise<ReadFile> {
  if (isPdf(bytes)) {
    const xml = await embeddedInvoice(bytes, budget?.pdfs)

    return { container: 'pdf', xml, invoice: readInvoiceXml(xml, budget) }
  }

  return { container: 'xml', xml: bytes, invoice: readInvoiceXml(bytes, budget) }
}

/**
 * Reads the invoice out of a file that is being taken in, and sends the papers
 * inside it through the virus scanner: it saw them as text only, and somebody
 * will open them as files.
 */
export async function acceptInvoice(
  bytes: Uint8Array,
  scanToo: (bytes: Uint8Array) => Promise<void>,
  budget?: TagBudget,
): Promise<ReadFile> {
  const read = await readInvoiceFile(bytes, budget)

  for (const paper of readInvoiceAttachments(read.xml)) {
    await scanToo(paper)
  }

  return read
}

export function readInvoiceXml(xml: Uint8Array, budget?: TagBudget): ReceivedInvoice {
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

/**
 * The papers that came inside the invoice (BG-24), in the order of
 * `attachments`, taken out of their Base64 for the virus scanner: it sees the
 * file as it came and not what is written in it as text.
 */
export function readInvoiceAttachments(xml: Uint8Array): readonly Uint8Array[] {
  return withInvoiceXml(xml, (root) => papersOf(root).map(taken))
}

/**
 * One of them by its place, or null where there is none. Read out only when
 * somebody opens it: a delivery note can weigh more than everything around it.
 */
export function readInvoiceAttachment(xml: Uint8Array, place: number): Uint8Array | null {
  return withInvoiceXml(xml, (root) => {
    const content = papersOf(root)[place]

    return content === undefined ? null : taken(content)
  })
}

const taken = (content: string) => new Uint8Array(Buffer.from(content, 'base64'))

/** Whether the file is a PDF, whose mark may stand behind a few other bytes. */
export function isPdf(bytes: Uint8Array): boolean {
  const beginning = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))

  // An XML may speak of a PDF at its beginning and is none.
  return beginning.includes('%PDF-') && !/^(?:\u00ef\u00bb\u00bf)?\s*</.test(beginning)
}
