import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { UnreadableInvoice } from './invoice-xml.js'
import type { PdfAnswer, PdfToRead } from './pdf-invoice-worker.js'

/**
 * The invoice in a PDF somebody else made, read in a thread of its own
 * (`pdf-invoice-worker.ts`). There are PDFs of a few kilobytes over which the
 * library sits for hours, and anybody can send one by mail: the thread ends
 * after a while, and nobody else waits for it.
 *
 * The thread runs the built file in `dist`, from the sources as from the
 * build; the tests of the server build first.
 */
const workerFile = fileURLToPath(
  new URL('../../dist/purchase/pdf-invoice-worker.js', import.meta.url),
)

/** The most everything packed may come to that the library unpacks while it opens the file. */
export const mostUnpackedBytes = 64_000_000

/** How long one PDF is read, and how much memory its thread may take. */
const limits = { ms: 10_000, heapMb: 512 }

/** How many are read at once; the others wait, so that they do not take the memory together. */
const mostAtOnce = 3

/** What the PDFs that come together may take together. */
export interface PdfBudget {
  /** Of unpacking, in bytes. */
  left: number
  /** Of time, in milliseconds. */
  ms: number
}

let reading = 0
const waiting: (() => void)[] = []

/** The XML of the invoice in a PDF, or `UnreadableInvoice` with the reason there is none. */
export async function embeddedInvoice(
  pdf: Uint8Array,
  budget: PdfBudget = { left: mostUnpackedBytes, ms: limits.ms },
): Promise<Uint8Array> {
  if (reading >= mostAtOnce) {
    // Whoever is done hands its place on, and `reading` stays as it is.
    await new Promise<void>((resolve) => waiting.push(resolve))
  } else {
    reading += 1
  }

  const begun = performance.now()

  try {
    if (budget.ms <= 0) {
      throw tooLong()
    }

    const answer = await answered(pdf, budget.left, Math.min(limits.ms, budget.ms))

    budget.left = answer.left

    if ('refused' in answer) {
      throw new UnreadableInvoice(answer.refused)
    }

    return answer.xml
  } finally {
    budget.ms -= performance.now() - begun

    const next = waiting.shift()

    if (next === undefined) {
      reading -= 1
    } else {
      next()
    }
  }
}

const tooLong = () =>
  new UnreadableInvoice(
    'Das PDF zu lesen dauert zu lange. Bitte die XML-Datei der E-Rechnung anfordern.',
  )

function answered(pdf: Uint8Array, left: number, ms: number): Promise<PdfAnswer> {
  return new Promise((resolve, reject) => {
    // A copy of these bytes alone, and handed over: a view would bring all of
    // the memory along that it lies in.
    const own = new Uint8Array(pdf)
    const worker = new Worker(workerFile, {
      workerData: { pdf: own, left } satisfies PdfToRead,
      transferList: [own.buffer],
      resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
    })
    // Told once the thread is gone, and with it its memory: before, the next
    // one would start beside it.
    let tell = () => {
      reject(new Error('The thread that reads a PDF ended without an answer.'))
    }
    const late = setTimeout(() => {
      tell = () => {
        reject(tooLong())
      }
      void worker.terminate()
    }, ms)

    worker.once('message', (answer: PdfAnswer) => {
      clearTimeout(late)
      tell = () => {
        resolve(answer)
      }
      void worker.terminate()
    })
    worker.once('error', (error: Error & { code?: string }) => {
      tell = () => {
        reject(
          error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new UnreadableInvoice(
                'Das PDF braucht zu viel Speicher und wird nicht gelesen. Bitte die XML-Datei der E-Rechnung anfordern.',
              )
            : error,
        )
      }
    })
    worker.once('exit', () => {
      clearTimeout(late)
      tell()
    })
  })
}
