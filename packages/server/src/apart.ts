import { type ChildProcess, fork } from 'node:child_process'
import { totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'

/**
 * Reads a file somebody else made in a process of its own. There are files of
 * a few kilobytes over which a library sits for hours, or which fill the
 * memory; the process ends with them, and the server goes on. A thread is not
 * enough: where the memory of one runs out in the wrong place, Node ends the
 * whole process, and every business with it.
 *
 * Nothing of the environment goes along, neither the login of the database nor
 * a key. That is no wall: it is the same user on the same machine.
 *
 * The other side of the line is `answering` (`apart-child.ts`).
 */

/** The reader took longer than it may. */
export class ReaderTooSlow extends Error {}

/** The reader fell over, as it does without memory. */
export class ReaderFellOver extends Error {}

/** The reader met something it has no sentence for. */
export class ReaderFailed extends Error {}

/**
 * There is no reader, or it was taken away: the machine has no room for one.
 * It says nothing about the file. What the system said is the cause.
 */
export class ReaderUnavailable extends Error {}

/**
 * The heap of a reader. The largest honest mail and an invoice with as many
 * elements as may be read take less; with all that lies beside the heap, a
 * reader stays under half a gigabyte (measured on 31.12.2026).
 */
const heapMb = 256

const mostOfReader = 512 * 1024 * 1024

/** What a reader says: its answer, or what it did not expect itself. */
export type Said<Answer> = { readonly answer: Answer } | { readonly failed: string }

/**
 * The answer of a reader to one question. `file` names it from `dist`: the
 * built file runs, from the sources as from the build, and the tests of the
 * server build first.
 */
export async function askApart<Answer>(
  file: string,
  question: object,
  ms: number,
): Promise<Answer> {
  let child: ChildProcess

  try {
    child = fork(fileURLToPath(new URL(`../dist/${file}`, import.meta.url)), {
      execArgv: [`--max-old-space-size=${String(heapMb)}`],
      // Windows opens no socket and no library without it.
      env: process.env['SystemRoot'] === undefined ? {} : { SystemRoot: process.env['SystemRoot'] },
      serialization: 'advanced',
      // A process without memory writes pages about it; what counts comes back as its end.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
  } catch (error) {
    throw new ReaderUnavailable('No reader could be started.', { cause: error })
  }

  const answer = answerOf<Answer>(child, ms)

  // One that did not start has no line to it, and says so as its error. One
  // that is gone already says so by its end.
  if ((child as Partial<ChildProcess>).send !== undefined) {
    child.send(question, () => undefined)
  }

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
          reject(new ReaderFailed(`The reader failed: ${heard.failed}`))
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
        reject(new ReaderUnavailable('The reader could not be reached.', { cause: error }))
      })

      if (child.pid === undefined) {
        over()
      }
    })
    child.once('exit', (code, signal) => {
      decide(() => {
        reject(
          // Not from here: the kernel ends one where the container is full.
          signal === 'SIGKILL'
            ? new ReaderUnavailable('The reader was ended from outside.')
            : // An error while it started; without memory, Node aborts.
              code === 1
              ? new Error('The reader ended without an answer.')
              : new ReaderFellOver('The reader fell over.'),
        )
      })
    })
    // After the last message, which may come in later than the end.
    child.once('close', over)
  })
}

/**
 * How many readers run at once: three, or as many as fit beside the heap of
 * the server, which takes three quarters of the container (`docker/compose.yaml`).
 * A container that is full does not end one of them for certain, it may
 * stand still with all of them.
 */
export const readersAtOnce = (memory: number): number =>
  Math.min(3, Math.max(1, Math.floor(memory / 4 / mostOfReader)))

/**
 * Lets `most` pieces of work run at once, and no business all of them where
 * there are several places: a hundred files built to take their time would
 * hold up everybody else for minutes. Of those who wait, the business is next
 * that has the fewest at work, and among these the one that had its turn the
 * longest ago.
 */
export function fairTurns(
  most: number,
): <Result>(who: string, work: () => Promise<Result>) => Promise<Result> {
  const mostOfOne = Math.max(1, most - 1)
  const running = new Map<string, number>()
  const lastTurn = new Map<string, number>()
  let waiting: { readonly who: string; readonly start: () => void }[] = []
  let [all, turn] = [0, 0]

  const next = () => {
    while (all < most) {
      const [first] = waiting
        .filter(({ who }) => (running.get(who) ?? 0) < mostOfOne)
        .sort(
          (one, other) =>
            (running.get(one.who) ?? 0) - (running.get(other.who) ?? 0) ||
            (lastTurn.get(one.who) ?? 0) - (lastTurn.get(other.who) ?? 0),
        )

      if (first === undefined) {
        break
      }

      waiting = waiting.filter((each) => each !== first)
      all += 1
      turn += 1
      running.set(first.who, (running.get(first.who) ?? 0) + 1)
      lastTurn.set(first.who, turn)
      first.start()
    }

    if (all === 0) {
      running.clear()
      lastTurn.clear()
    }
  }

  return async (who, work) => {
    await new Promise<void>((start) => {
      waiting.push({ who, start })
      next()
    })

    try {
      return await work()
    } finally {
      all -= 1
      running.set(who, (running.get(who) ?? 1) - 1)
      next()
    }
  }
}

/** One queue for whatever is read apart, an invoice as well as a mail, by the business it is for. */
export const atOnce = readersAtOnce(Math.min(process.constrainedMemory() || totalmem(), totalmem()))
export const inTurn = fairTurns(atOnce)
