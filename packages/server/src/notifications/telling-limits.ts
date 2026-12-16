import type { TenantTransaction } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'

/**
 * How long a message about a finding may wait for the database, for its
 * locks and its statements together (#340): past it the telling ends instead
 * of holding its connection and the locks. The task keeps to it in its own
 * transaction, and the mail and the push each keep to one deadline over all
 * their transactions and waits (security review and CodeRabbit on #1302).
 * The answer to the upload waits only as long as the foundation lets it.
 * Waiting for a free connection of the pool is not held to it: that wait
 * holds no lock and no connection, and a transaction that gets one with no
 * time left gives up at its first statement (`withinTellingLimits`).
 */
export const infectedTellingLimits = { databaseMs: 10_000 }

/** The moment a message about a finding has to be written by. */
export interface TellingDeadline {
  readonly at: number
}

export function tellingDeadline(now: number = Date.now()): TellingDeadline {
  return { at: now + infectedTellingLimits.databaseMs }
}

/** Thrown where a message about a finding has no time left before it waits again. */
export class TellingTimeUp extends Error {
  constructor() {
    super('Die Meldung eines Funds hat ihre Zeit überschritten.')
  }
}

/**
 * Holds what a transaction of the telling does next to the time left before
 * its deadline: each lock it waits for and each statement it runs, until it
 * is asked again. Asked before every wait, so that two waits that are each
 * short do not add up past the deadline.
 */
export async function withinTellingLimits(
  tx: TenantTransaction,
  deadline: TellingDeadline = tellingDeadline(),
): Promise<void> {
  const left = Math.ceil(deadline.at - Date.now())

  if (left <= 0) {
    throw new TellingTimeUp()
  }

  await tx.execute(
    sql`select set_config('lock_timeout', ${String(left)}, true),
           set_config('statement_timeout', ${String(left)}, true)`,
  )
}

/**
 * Waits for work outside a transaction of the tenant, such as reading an
 * account of the instance, no longer than the deadline lets it: past it the
 * telling goes on without it (CodeRabbit on #1302). The work itself is not
 * stopped; a read of the instance holds no lock of the business.
 */
export async function beforeDeadline<Result>(
  deadline: TellingDeadline,
  work: Promise<Result>,
): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => {
            reject(new TellingTimeUp())
          },
          Math.max(0, deadline.at - Date.now()),
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
