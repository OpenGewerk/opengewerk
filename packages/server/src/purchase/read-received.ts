import type { InvoiceFinding, ReceivedInvoice } from '@opengewerk/domain/received-invoice'

import type { receivedInvoices } from '../database/schema/received-invoices.js'
import { askApart, ReaderFellOver, ReaderTooSlow, turns } from '../apart.js'
import { invoiceTags, mostText, UnreadableInvoice, type XmlBudget } from './invoice-xml.js'
import type { FileToRead, ReadAnswer } from './read-received-child.js'

/**
 * An e-invoice somebody else made, read in a process of its own
 * (`read-received-child.ts`), the PDF as well as the XML: anybody can send one
 * by mail. Nothing of the server reads such a file but this.
 */
const reader = 'purchase/read-received-child.js'

/** The most everything packed in a PDF may come to that is unpacked while it is read. */
export const mostUnpackedBytes = 64_000_000

/** How long one file is read, and how much memory its reader may take. */
const limits = { ms: 10_000, heapMb: 512 }

/** How many are read at once; the others wait, so that they do not take the memory together. */
const inTurn = turns(3)

/** What the files that come together may take together. */
export interface ReadingBudget extends XmlBudget {
  /** Of unpacking, in bytes. */
  left: number
  /** Of time, in milliseconds. */
  ms: number
}

export const readingBudget = (ms = limits.ms): ReadingBudget => ({
  tags: invoiceTags,
  text: mostText,
  left: mostUnpackedBytes,
  ms,
})

/** An invoice as somebody looks at it, with the paper that was asked for. */
export interface ReadFile {
  readonly invoice: ReceivedInvoice
  /** The paper at the place that was asked for, or null. */
  readonly paper: Uint8Array | null
}

/**
 * What the database keeps of an invoice. All else of it stays with the reader:
 * those of one mail wait for each other, and whole they would fill the memory.
 */
export type InvoiceToKeep = Pick<
  typeof receivedInvoices.$inferInsert,
  | 'type'
  | 'number'
  | 'numberKey'
  | 'sellerName'
  | 'sellerKey'
  | 'issuedOn'
  | 'dueOn'
  | 'currency'
  | 'grossCents'
  | 'payableCents'
> & {
  readonly container: 'xml' | 'pdf'
  readonly syntax: ReceivedInvoice['syntax']
  /** What the rules and the schema say against it. */
  readonly findings: readonly InvoiceFinding[]
}

/** An invoice that is being taken in, with the papers inside it for the scanner. */
export interface AcceptedFile {
  readonly keep: InvoiceToKeep
  readonly papers: readonly Uint8Array[]
}

/** The invoice in a file, or `UnreadableInvoice` with the sentence why there is none. */
export const readReceived = (
  file: Uint8Array,
  place: number | null = null,
  budget: ReadingBudget = readingBudget(),
): Promise<ReadFile> => apart<ReadFile>(file, place, budget)

/** The same for a file that is being taken in. */
export const readToKeep = (
  file: Uint8Array,
  budget: ReadingBudget = readingBudget(),
): Promise<AcceptedFile> => apart<AcceptedFile>(file, 'keep', budget)

function apart<Read extends ReadFile | AcceptedFile>(
  file: Uint8Array,
  wanted: FileToRead['wanted'],
  budget: ReadingBudget,
): Promise<Read> {
  return inTurn(async () => {
    const begun = performance.now()

    try {
      if (budget.ms <= 0) {
        throw new ReaderTooSlow('Nothing is left of the time.')
      }

      const answer = await askApart<ReadAnswer<Read>>(
        reader,
        {
          file,
          wanted,
          budget: { tags: budget.tags, text: budget.text, left: budget.left },
        } satisfies FileToRead,
        { ms: Math.min(limits.ms, budget.ms), heapMb: limits.heapMb },
      )

      Object.assign(budget, answer.budget)

      if ('refused' in answer) {
        throw new UnreadableInvoice(answer.refused)
      }

      return answer.read
    } catch (error) {
      if (error instanceof ReaderTooSlow) {
        throw new UnreadableInvoice(
          'Diese E-Rechnung zu lesen dauert zu lange. Bitte beim Lieferanten eine andere Datei anfordern.',
        )
      }

      if (error instanceof ReaderFellOver) {
        throw new UnreadableInvoice(
          'Diese E-Rechnung braucht zu viel Speicher und wird nicht gelesen. Bitte beim Lieferanten eine andere Datei anfordern.',
        )
      }

      throw error
    } finally {
      budget.ms -= performance.now() - begun
    }
  })
}
