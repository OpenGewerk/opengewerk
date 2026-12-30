import { parentPort, workerData } from 'node:worker_threads'

import { UnreadableInvoice } from './invoice-xml.js'
import { invoiceInPdf } from './pdf-invoice.js'

/** Runs in a thread of its own: reads one PDF and answers with the invoice in it, or why there is none. */

export interface PdfToRead {
  readonly pdf: Uint8Array
  /** What may still be unpacked, in bytes. */
  readonly left: number
}

export type PdfAnswer = { readonly left: number } & (
  { readonly xml: Uint8Array<ArrayBuffer> } | { readonly refused: string }
)

const { pdf, left } = workerData as PdfToRead
const held = { left }

try {
  // A copy: an unpacked one may be a piece of the whole PDF.
  const xml = new Uint8Array(await invoiceInPdf(pdf, held))

  parentPort?.postMessage({ xml, left: held.left } satisfies PdfAnswer, [xml.buffer])
} catch (error) {
  if (!(error instanceof UnreadableInvoice)) {
    throw error
  }

  parentPort?.postMessage({ refused: error.message, left: held.left } satisfies PdfAnswer)
}
