import type { TenantTransaction } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'

/**
 * How long telling a finding may wait for the database, for its lock and for
 * any statement (#340): the refused file waits no longer for it, and a
 * telling past it ends instead of holding its connection and the lock. Every
 * transaction of the telling keeps to it, the task's and those of its mail
 * and its push (security review of #1302).
 */
export const infectedTellingLimits = { databaseMs: 10_000 }

/** Holds a transaction of the telling to its limits, to its end. */
export async function withinTellingLimits(tx: TenantTransaction): Promise<void> {
  const limit = String(infectedTellingLimits.databaseMs)

  await tx.execute(
    sql`select set_config('lock_timeout', ${limit}, true),
           set_config('statement_timeout', ${limit}, true)`,
  )
}
