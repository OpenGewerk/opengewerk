import { parentPort, workerData } from 'node:worker_threads'

import { UnreadableInvoice } from './invoice-xml.js'
import type { AcceptedFile, ReadFile, ReadingBudget } from './read-received.js'
import {
  invoiceToKeep,
  readInvoiceAttachment,
  readInvoiceAttachments,
  readInvoiceFile,
} from './receive-invoice.js'

/** Runs in a thread of its own: reads one file and answers with the invoice in it, or why there is none. */

export interface FileToRead {
  readonly file: Uint8Array
  /** What the database keeps of it and all of its papers, or the invoice with the paper at a place. */
  readonly wanted: 'keep' | number | null
  /** What may still be taken; the time is held by whoever waits. */
  readonly budget: Omit<ReadingBudget, 'ms'>
}

export type ReadAnswer<Read = ReadFile | AcceptedFile> = {
  readonly budget: FileToRead['budget']
} & ({ readonly read: Read } | { readonly refused: string })

const { file, wanted, budget } = workerData as FileToRead

try {
  const found = await readInvoiceFile(file, budget)

  if (wanted === 'keep') {
    const papers = readInvoiceAttachments(found.xml)

    parentPort?.postMessage(
      { read: { keep: invoiceToKeep(found), papers }, budget } satisfies ReadAnswer,
      papers.map((each) => each.buffer),
    )
  } else {
    const paper = wanted === null ? null : readInvoiceAttachment(found.xml, wanted)

    parentPort?.postMessage(
      { read: { invoice: found.invoice, paper }, budget } satisfies ReadAnswer,
      paper === null ? [] : [paper.buffer],
    )
  }
} catch (error) {
  if (!(error instanceof UnreadableInvoice)) {
    throw error
  }

  parentPort?.postMessage({ refused: error.message, budget } satisfies ReadAnswer)
}
