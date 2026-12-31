import { answering } from '../apart-child.js'
import { UnreadableInvoice } from './invoice-xml.js'
import type { AcceptedFile, ReadFile, ReadingBudget } from './read-received.js'
import {
  invoiceToKeep,
  readInvoiceAttachment,
  readInvoiceAttachments,
  readInvoiceFile,
} from './receive-invoice.js'

/** Runs in a process of its own: reads one file and answers with the invoice in it, or why there is none. */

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

answering(async ({ file, wanted, budget }: FileToRead): Promise<ReadAnswer> => {
  try {
    // Counts the text of the papers as well. To take them out afterwards writes
    // the same text once more and never another: what was let through bounds it.
    const found = await readInvoiceFile(file, budget)

    return {
      read:
        wanted === 'keep'
          ? { keep: invoiceToKeep(found), papers: readInvoiceAttachments(found.xml) }
          : {
              invoice: found.invoice,
              paper: wanted === null ? null : readInvoiceAttachment(found.xml, wanted),
            },
      budget,
    }
  } catch (error) {
    if (!(error instanceof UnreadableInvoice)) {
      throw error
    }

    return { refused: error.message, budget }
  }
})
