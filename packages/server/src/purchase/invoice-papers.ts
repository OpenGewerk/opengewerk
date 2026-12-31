import type { InvoiceAttachment } from '@opengewerk/domain/received-invoice'
import type { XmlElement } from 'libxml2-wasm'

import { paperName } from '../files/file-name.js'
import { base64Bytes, base64Of, Part, type Values } from './invoice-xml.js'

/**
 * The papers that came inside an invoice (BG-24, #337), in one place for what
 * is listed, what the virus scanner sees and what is handed out: all three
 * count the same papers in the same order.
 */

interface PackedPaper {
  readonly name: string | null
  readonly mediaType: string | null
  /** Its content in Base64, or null where what stands there is none. */
  readonly digits: string | null
}

function packedPapers(root: XmlElement): readonly PackedPaper[] {
  const invoice = new Part(root)
  const cii = root.name === 'CrossIndustryInvoice'
  const references = cii
    ? invoice
        .at('SupplyChainTradeTransaction', 'ApplicableHeaderTradeAgreement')
        .all('AdditionalReferencedDocument')
    : invoice.all('AdditionalDocumentReference')

  return references.flatMap((each) => {
    const object = cii
      ? each.at('AttachmentBinaryObject')
      : each.at('Attachment', 'EmbeddedDocumentBinaryObject')
    const content = object.text()

    return content === null
      ? []
      : [
          {
            name: object.attribute('filename') ?? each.text(cii ? 'IssuerAssignedID' : 'ID'),
            mediaType: object.attribute('mimeCode'),
            digits: base64Of(content),
          },
        ]
  })
}

/** The papers of an invoice, with one that cannot be read named among its values. */
export function attachmentsOf(root: XmlElement, values: Values): readonly InvoiceAttachment[] {
  return packedPapers(root).flatMap(({ name, mediaType, digits }) => {
    if (digits === null) {
      values.illegible('BT-125', name ?? 'ohne Namen')

      return []
    }

    const beginning = new Uint8Array(Buffer.from(digits.slice(0, 2_000), 'base64'))

    return [
      {
        name: name === null ? null : paperName(name, beginning),
        mediaType,
        sizeBytes: base64Bytes(digits),
      },
    ]
  })
}

/** Their contents in Base64, in the order of `attachmentsOf`. */
export const papersOf = (root: XmlElement): readonly string[] =>
  packedPapers(root).flatMap((each) => each.digits ?? [])
