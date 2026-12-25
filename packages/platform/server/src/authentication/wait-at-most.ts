import { ServiceUnavailableException } from '@nestjs/common'
import { sql } from 'drizzle-orm'

import { databaseCode } from '../api/database-errors.js'
import type { TenantTransaction } from '../database/database.js'

/**
 * How long a person waits for the log of a tenant, in milliseconds. Whoever
 * saves something large there holds it for as long as that takes, and a
 * statement gives up only after minutes (`poolLimits`).
 */
export const longestWait = 5_000

/** lock_not_available: a lock was waited for as long as the transaction may. */
const waitedTooLong = '55P03'

/**
 * From here on the transaction waits no longer than `longestWait` for a lock:
 * for one that holds what others need while it waits for the log of a tenant.
 * What it did until then goes back with it. The limit holds for each lock; with
 * `until`, asked before every statement that may wait, for all of them.
 */
export async function boundWaits(tx: TenantTransaction, until?: number): Promise<void> {
  // Never zero, which would be no limit at all.
  const left = until === undefined ? longestWait : Math.max(1, Math.ceil(until - Date.now()))

  await tx.execute(sql`select set_config('lock_timeout', ${String(left)}, true)`)
}

/** Says so to whoever asked where such a transaction gave up, and passes on the rest. */
export function sayBusy(error: unknown): never {
  if (databaseCode(error) === waitedTooLong) {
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
