import { type ChildProcess, fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * Reads a file somebody else made in a process of its own. There are files of
 * a few kilobytes over which a library sits for hours, or which fill the
 * memory; the process ends with them, and the server goes on. A thread is not
 * enough: where the memory of one runs out in the wrong place, Node ends the
 * whole process, and every business with it.
 *
 * Nothing of the environment goes along: whoever finds a way into a parser
 * finds no login of the database there and no key.
 *
 * The other side of the line is `answering` (`apart-child.ts`).
 */

/** The reader took longer than it may. */
export class ReaderTooSlow extends Error {}

/** The reader fell over, as it does without memory. */
export class ReaderFellOver extends Error {}

export interface ApartLimits {
  readonly ms: number
  readonly heapMb: number
}

/** What a reader says: its answer, or what it did not expect itself. */
export type Said<Answer> = { readonly answer: Answer } | { readonly failed: string }

/**
 * The answer of a reader to one question. `file` names it from `dist`: the
 * built file runs, from the sources as from the build, and the tests of the
 * server build first.
 */
export function askApart<Answer>(
  file: string,
  question: object,
  { ms, heapMb }: ApartLimits,
): Promise<Answer> {
  const child = fork(fileURLToPath(new URL(`../dist/${file}`, import.meta.url)), {
    execArgv: [`--max-old-space-size=${String(heapMb)}`],
    // Windows opens no socket and no library without it.
    env: process.env['SystemRoot'] === undefined ? {} : { SystemRoot: process.env['SystemRoot'] },
    serialization: 'advanced',
    // A process without memory writes pages about it; what counts comes back as its end.
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  const answer = answerOf<Answer>(child, ms)

  // One that is gone already says so by its end.
  child.send(question, () => undefined)

  return answer
}

/**
 * The one answer of a child. Told once the child is gone, and with it its
 * memory: before, the next one would start beside it.
 */
export function answerOf<Answer>(child: ChildProcess, ms: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // The first thing that happens is what is told: an answer on its way when
    // the time was up comes in before the child is gone, and too late.
    let tell: (() => void) | null = null
    const decide = (told: () => void) => {
      tell ??= told
    }
    const late = setTimeout(() => {
      decide(() => {
        reject(new ReaderTooSlow('The reader took too long.'))
      })
      child.kill('SIGKILL')
    }, ms)
    const over = () => {
      clearTimeout(late)
      tell?.()
    }

    child.once('message', (said) => {
      decide(() => {
        const heard = said as Said<Answer>

        if ('failed' in heard) {
          reject(new Error(`The reader failed: ${heard.failed}`))
        } else {
          resolve(heard.answer)
        }
      })
      clearTimeout(late)
      child.kill('SIGKILL')
    })
    // It did not start at all: then there is no end to wait for.
    child.once('error', (error) => {
      decide(() => {
        reject(error)
      })

      if (child.pid === undefined) {
        over()
      }
    })
    child.once('exit', () => {
      decide(() => {
        reject(new ReaderFellOver('The reader ended without an answer.'))
      })
    })
    // After the last message, which may come in later than the end.
    child.once('close', over)
  })
}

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
