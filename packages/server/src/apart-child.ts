import { writeFileSync } from 'node:fs'

import type { Said } from './apart.js'

/**
 * The side of a reader that runs in a process of its own (`askApart`): takes
 * one question and gives one answer. It is ended from the other side.
 */
export function answering<Question, Answer>(answer: (question: Question) => Promise<Answer>): void {
  try {
    // Where the memory of the container runs out all the same, this one is to go
    // before the server. Raising it for itself is allowed to every process.
    writeFileSync('/proc/self/oom_score_adj', '1000')
  } catch {
    // Not Linux: a developer's machine.
  }

  const say = (said: Said<Answer>) => process.send?.(said)

  process.once('message', (question) => {
    answer(question as Question).then(
      (given) => say({ answer: given }),
      (error: unknown) => say({ failed: String(error) }),
    )
  })
  // The server is gone, and nobody waits any more.
  process.once('disconnect', () => {
    process.exit()
  })
}
