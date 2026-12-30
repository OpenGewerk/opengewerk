import { parentPort, workerData } from 'node:worker_threads'

import { UnreadableInvoice } from './invoice-xml.js'
import type { Beside, ReadFile } from './read-received.js'
import {
  findingsOf,
  readInvoiceAttachment,
  readInvoiceAttachments,
  readInvoiceFile,
} from './receive-invoice.js'

/** Runs in a thread of its own: reads one file and answers with the invoice in it, or why there is none. */

export interface FileToRead {
  readonly file: Uint8Array
  readonly beside: Beside
  /** What may still be read of elements and attributes. */
  readonly tags: number
  /** What may still be unpacked, in bytes. */
  readonly left: number
}

export type ReadAnswer = { readonly tags: number; readonly left: number } & (
  { readonly read: ReadFile } | { readonly refused: string }
)

const { file, beside, tags, left } = workerData as FileToRead
const budget = { tags, left }

function papersOf(xml: Uint8Array): readonly Uint8Array<ArrayBuffer>[] {
  if (beside === 'all') {
    return readInvoiceAttachments(xml)
  }

  const paper = beside === null ? null : readInvoiceAttachment(xml, beside)

  return paper === null ? [] : [paper]
}

try {
  const { container, xml, invoice } = await readInvoiceFile(file, budget)
  const papers = papersOf(xml)
  const read = {
    container,
    invoice,
    findings: beside === 'all' ? findingsOf(xml, invoice) : [],
    papers,
  }

  parentPort?.postMessage(
    { read, ...budget } satisfies ReadAnswer,
    papers.map((each) => each.buffer),
  )
} catch (error) {
  if (!(error instanceof UnreadableInvoice)) {
    throw error
  }

  parentPort?.postMessage({ refused: error.message, ...budget } satisfies ReadAnswer)
}
