import type { Worker } from 'node:worker_threads'

/**
 * What the threads have in common that read a file somebody else made: each
 * gives one answer, within a time, and only a few of them run at once. A file
 * built to keep its reader busy, or to fill the memory, ends with its thread
 * and holds up nobody else.
 */

/** The thread took longer than it may. */
export class ThreadTooSlow extends Error {}

/** The thread took more memory than it may. */
export class ThreadTooLarge extends Error {}

/** Lets `most` pieces of work run at once; the others wait, the first of them first. */
export function turns(most: number): <Result>(work: () => Promise<Result>) => Promise<Result> {
  let running = 0
  const waiting: (() => void)[] = []

  return async (work) => {
    if (running >= most) {
      // Whoever is done hands its place on, and `running` stays as it is.
      await new Promise<void>((resolve) => waiting.push(resolve))
    } else {
      running += 1
    }

    try {
      return await work()
    } finally {
      const next = waiting.shift()

      if (next === undefined) {
        running -= 1
      } else {
        next()
      }
    }
  }
}

/**
 * The one answer of a thread. Told once the thread is gone, and with it its
 * memory: before, the next one would start beside it.
 */
export function answerOf<Answer>(worker: Worker, ms: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // The first thing that happens is what is told: an answer on its way when
    // the time was up comes in before the thread is gone, and too late.
    let tell: (() => void) | null = null
    const decide = (told: () => void) => {
      tell ??= told
    }
    const late = setTimeout(() => {
      decide(() => {
        reject(new ThreadTooSlow('The thread took too long.'))
      })
      void worker.terminate()
    }, ms)

    worker.once('message', (answer: Answer) => {
      clearTimeout(late)
      decide(() => {
        resolve(answer)
      })
      void worker.terminate()
    })
    worker.once('error', (error: Error & { code?: string }) => {
      decide(() => {
        reject(
          error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new ThreadTooLarge('The thread took too much memory.', { cause: error })
            : error,
        )
      })
    })
    worker.once('exit', () => {
      clearTimeout(late)
      decide(() => {
        reject(new Error('The thread ended without an answer.'))
      })
      tell?.()
    })
  })
}
