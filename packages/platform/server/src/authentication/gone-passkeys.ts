import type { TenantId } from '@opengewerk/platform-domain'
import { and, eq, isNull, lt, sql } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { authPasskeys, memberPasskeys } from '../schema.js'

/**
 * Marks the passkeys as removed that these tenants still have on record while
 * the account has them no longer (opengewerk#1377), and says how many there
 * were. A passkey its person deletes goes before the tenants are told, so that
 * it stops working whatever happens next, and "Konto" lists it no longer: a
 * record that failed after that is made up for here, as is one a version before
 * left behind.
 *
 * The rows of the tenant first, then the accounts: a passkey is there before a
 * tenant learns of it, so one a tenant had on record and the account has not
 * when asked after is gone. The other way round, one added between the two
 * would be taken for gone.
 *
 * Only a row nobody touched within the last hour: the person may be deleting
 * the passkey right now, and theirs is the entry that says who it was. The
 * pass does not know and leaves that empty.
 *
 * A tenant that fails does not keep the others from theirs: the same one would
 * stop every pass at the same place. It throws once all of them had their turn.
 */
export async function recordGonePasskeys(
  database: Database,
  tenantIds: readonly TenantId[],
  reason: string,
): Promise<number> {
  const failures: unknown[] = []
  let recorded = 0

  for (const tenantId of tenantIds) {
    try {
      recorded += await recordGoneIn(database, tenantId, reason)
    } catch (error) {
      failures.push(error)
    }
  }

  if (failures.length > 0) {
    throw failures.length === 1 ? failures[0] : new AggregateError(failures)
  }

  return recorded
}

async function recordGoneIn(
  database: Database,
  tenantId: TenantId,
  reason: string,
): Promise<number> {
  const present = await database.forTenant({ tenantId }, (tx) =>
    tx
      .select({ id: memberPasskeys.id, passkeyId: memberPasskeys.passkeyId })
      .from(memberPasskeys)
      .where(
        and(
          eq(memberPasskeys.tenantId, tenantId),
          isNull(memberPasskeys.removedAt),
          lt(memberPasskeys.updatedAt, sql`now() - interval '1 hour'`),
        ),
      ),
  )

  if (present.length === 0) {
    return 0
  }

  const kept = await database.forInstance((tx) =>
    tx
      .select({ id: authPasskeys.id })
      .from(authPasskeys)
      .where(
        sql`${authPasskeys.id} = any(${sql.param(present.map((row) => row.passkeyId))}::text[])`,
      ),
  )
  const there = new Set(kept.map((row) => row.id))
  const gone = present.filter((row) => !there.has(row.passkeyId)).map((row) => row.id)

  if (gone.length === 0) {
    return 0
  }

  const rows = await database.forTenant({ tenantId, reason }, (tx) =>
    tx
      .update(memberPasskeys)
      .set({ removedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(memberPasskeys.tenantId, tenantId),
          sql`${memberPasskeys.id} = any(${sql.param(gone)}::uuid[])`,
          isNull(memberPasskeys.removedAt),
        ),
      )
      .returning({ id: memberPasskeys.id }),
  )

  return rows.length
}
