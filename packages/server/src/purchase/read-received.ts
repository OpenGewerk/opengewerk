import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import type { InvoiceFinding, ReceivedInvoice } from '@opengewerk/domain/received-invoice'

import { answerOf, ThreadTooLarge, ThreadTooSlow, turns } from '../threads.js'
import { invoiceTags, UnreadableInvoice } from './invoice-xml.js'
import type { FileToRead, ReadAnswer } from './read-received-worker.js'

/**
 * An e-invoice somebody else made, read in a thread of its own
 * (`read-received-worker.ts`), the PDF as well as the XML. There are files of a
 * few kilobytes over which a library sits for hours, or which fill the memory,
 * and anybody can send one by mail: the thread ends after a while, and nobody
 * else waits for it. Nothing of the server reads such a file but this.
 *
 * The thread runs the built file in `dist`, from the sources as from the
 * build; the tests of the server build first.
 */
const workerFile = fileURLToPath(
  new URL('../../dist/purchase/read-received-worker.js', import.meta.url),
)

/** The most everything packed in a PDF may come to that is unpacked while it is read. */
export const mostUnpackedBytes = 64_000_000

/** How long one file is read, and how much memory its thread may take. */
const limits = { ms: 10_000, heapMb: 512 }

/** How many are read at once; the others wait, so that they do not take the memory together. */
const inTurn = turns(3)

/** What the files that come together may take together. */
export interface ReadingBudget {
  /** Of elements and attributes. */
  tags: number
  /** Of unpacking, in bytes. */
  left: number
  /** Of time, in milliseconds. */
  ms: number
}

export const readingBudget = (ms = limits.ms): ReadingBudget => ({
  tags: invoiceTags,
  left: mostUnpackedBytes,
  ms,
})

/** What came out of a file. */
export interface ReadFile {
  readonly container: 'xml' | 'pdf'
  readonly invoice: ReceivedInvoice
  /** What the rules and the schema say against it, where all of it was asked for. */
  readonly findings: readonly InvoiceFinding[]
  /** The papers inside it that were asked for. */
  readonly papers: readonly Uint8Array[]
}

/**
 * What is asked for beside the invoice: `all` its papers and what is wrong
 * with it, as when it is taken in, or the one paper at a place.
 */
export type Beside = 'all' | number | null

/** The invoice in a file, or `UnreadableInvoice` with the sentence why there is none. */
export function readReceived(
  file: Uint8Array,
  beside: Beside = null,
  budget: ReadingBudget = readingBudget(),
): Promise<ReadFile> {
  return inTurn(async () => {
    const begun = performance.now()

    try {
      if (budget.ms <= 0) {
        throw new ThreadTooSlow('Nothing is left of the time.')
      }

      // A copy of these bytes alone, and handed over: a view would bring all
      // of the memory along that it lies in.
      const own = new Uint8Array(file)
      const answer = await answerOf<ReadAnswer>(
        new Worker(workerFile, {
          workerData: {
            file: own,
            beside,
            tags: budget.tags,
            left: budget.left,
          } satisfies FileToRead,
          transferList: [own.buffer],
          resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
        }),
        Math.min(limits.ms, budget.ms),
      )

      budget.tags = answer.tags
      budget.left = answer.left

      if ('refused' in answer) {
        throw new UnreadableInvoice(answer.refused)
      }

      return answer.read
    } catch (error) {
      if (error instanceof ThreadTooSlow) {
        throw new UnreadableInvoice(
          'Diese E-Rechnung zu lesen dauert zu lange. Bitte beim Lieferanten eine andere Datei anfordern.',
        )
      }

      if (error instanceof ThreadTooLarge) {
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
