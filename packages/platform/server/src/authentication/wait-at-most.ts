import { ServiceUnavailableException } from '@nestjs/common'
import { sql } from 'drizzle-orm'

import { databaseCode } from '../api/database-errors.js'
import type { TenantTransaction } from '../database/database.js'
import { TimeUp } from '../database/time-left.js'

/**
 * How long a person waits for the log of a tenant, in milliseconds. Whoever
 * saves something large there holds it for as long as that takes, and a
 * statement gives up only after minutes (`poolLimits`).
 */
export const longestWait = 5_000

/**
 * lock_not_available and query_canceled: a lock was waited for as long as the
 * transaction may, or a statement took as long as it may.
 */
const ranOut = new Set(['55P03', '57014'])

/**
 * From here on the transaction waits no longer than `longestWait` for a lock:
 * for one that holds what others need while it waits for the log of a tenant.
 * What it did until then goes back with it. The limit holds for each lock; one
 * for all of them together is `holdToTimeLeft`.
 */
export async function boundWaits(tx: TenantTransaction): Promise<void> {
  await tx.execute(sql`select set_config('lock_timeout', ${String(longestWait)}, true)`)
}

/** Says so to whoever asked where such a transaction gave up, and passes on the rest. */
export function sayBusy(error: unknown): never {
  if (error instanceof TimeUp || ranOut.has(databaseCode(error) ?? '')) {
    throw new ServiceUnavailableException(
      'Hier wird gerade etwas Größeres gespeichert. Geändert ist nichts, bitte gleich noch einmal versuchen.',
    )
  }

  throw error
}

/**
 * Waits for work that goes on by itself, but no longer than `longestWait`: for
 * what follows once the answer is certain, as the end of a stretch of work once
 * the session is elsewhere. The work catches what goes wrong in it, since
 * nobody listens any more by then.
 */
export async function waitAtMost(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const enough = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, longestWait)
  })

  await Promise.race([work, enough]).finally(() => {
    clearTimeout(timer)
  })
}
