import { ServiceUnavailableException } from '@nestjs/common'

import { databaseCode } from '../api/database-errors.js'
import { TimeUp } from '../database/time-left.js'

/**
 * How long a person waits for the log of a tenant, in milliseconds. Whoever
 * saves something large there holds it for as long as that takes, and a
 * statement gives up only after minutes (`poolLimits`).
 */
const longestWait = 5_000

/**
 * lock_not_available and query_canceled: a lock was waited for as long as the
 * transaction may, or a statement took as long as it may.
 */
const ranOut = new Set(['55P03', '57014'])

/**
 * The moment a person has waited long enough, asked once for everything their
 * answer waits for. A transaction that holds what others need is held to it
 * (`holdToTimeLeft`): what it did until then goes back with it.
 */
export function longEnough(): Date {
  return new Date(Date.now() + longestWait)
}

/** Whether this went wrong because something was waited for as long as it may be. */
export function waitedInVain(error: unknown): boolean {
  return error instanceof TimeUp || ranOut.has(databaseCode(error) ?? '')
}

/**
 * Says so to whoever asked where such a transaction gave up, and passes on the
 * rest. `changed` is for a request that did something before it: what stands.
 */
export function sayBusy(error: unknown, changed = 'Geändert ist nichts'): never {
  if (waitedInVain(error)) {
    throw new ServiceUnavailableException(
      `Hier wird gerade etwas Größeres gespeichert. ${changed}, bitte gleich noch einmal versuchen.`,
    )
  }

  throw error
}

/**
 * Waits for work that goes on by itself, but not beyond `until`: for what
 * follows once the answer is certain, as the end of a stretch of work once the
 * session is elsewhere. The work catches what goes wrong in it, since nobody
 * listens any more by then.
 *
 * `until` is taken before the first thing the answer waits for, and not here:
 * the row of a session may be held by a change of the tenant that waits for a
 * busy log itself, and the person would wait twice (opengewerk#1403).
 */
export async function waitAtMost(work: Promise<void>, until: Date): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const enough = new Promise<void>((resolve) => {
    // Not below nought, where the moment has gone by: Node warns of that.
    timer = setTimeout(resolve, Math.max(0, until.getTime() - Date.now()))
  })

  await Promise.race([work, enough]).finally(() => {
    clearTimeout(timer)
  })
}
