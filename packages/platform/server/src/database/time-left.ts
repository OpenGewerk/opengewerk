import { sql } from 'drizzle-orm'

import { poolLimits, type TenantTransaction } from './database.js'

/** Thrown where work has no time left before the moment it was given. */
export class TimeUp extends Error {
  constructor() {
    super('Die Arbeit hat ihre Zeit überschritten.')
  }
}

/**
 * Holds the locks and statements of a transaction to the time left before
 * `until`, for work that has to be done by a moment: asked before each
 * statement that may wait, because `statement_timeout` holds for one
 * statement and is whole again for the next, and never above the limit of the
 * pool. Without `until` it does nothing.
 */
export async function holdToTimeLeft(
  tx: { execute: TenantTransaction['execute'] },
  until: Date | undefined,
): Promise<void> {
  if (until === undefined) {
    return
  }

  const left = Math.ceil(until.getTime() - Date.now())

  if (left <= 0) {
    throw new TimeUp()
  }

  // Never above what the pool allows every statement: a later `until` holds
  // a connection no longer than any other work does.
  const held = Math.min(left, poolLimits.statement_timeout)

  await tx.execute(
    sql`select set_config('lock_timeout', ${String(held)}, true),
           set_config('statement_timeout', ${String(held)}, true)`,
  )
}
