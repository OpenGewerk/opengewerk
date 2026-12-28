import type { TenantId } from '@opengewerk/platform-domain'
import { and, eq, isNull, sql } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { authPasskeys, authVerifications, memberPasskeys } from '../schema.js'
import { eachInTurn } from './each-in-turn.js'
import { removalNote } from './passkeys.js'

/**
 * Marks the passkeys as removed that these tenants still have on record while
 * the account has them no longer (opengewerk#1377), and says how many there
 * were. For what left no note behind (`finishRemovals`): a new passkey taken
 * back, a name written down just after a reset, and what a version before left
 * undone. One with a note is left to it, since the note says who it was.
 *
 * The rows of the tenant first, then the accounts: a passkey is there before a
 * tenant learns of it, so one a tenant had on record and the account has not
 * when asked after is gone. The other way round, one added between the two
 * would be taken for gone. And the notes after the passkeys, as a note comes
 * with the end of its passkey.
 */
export async function recordGonePasskeys(
  database: Database,
  tenantIds: readonly TenantId[],
  reason: string,
): Promise<number> {
  let recorded = 0

  await eachInTurn(
    tenantIds.map((tenantId) => async () => {
      recorded += await recordGoneIn(database, tenantId, reason)
    }),
  )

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
      .where(and(eq(memberPasskeys.tenantId, tenantId), isNull(memberPasskeys.removedAt))),
  )

  if (present.length === 0) {
    return 0
  }

  const passkeyIds = present.map((row) => row.passkeyId)
  const spokenFor = await database.forInstance(async (tx) => {
    const kept = await tx
      .select({ id: authPasskeys.id })
      .from(authPasskeys)
      .where(sql`${authPasskeys.id} = any(${sql.param(passkeyIds)}::text[])`)
    const noted = await tx
      .select({ id: authVerifications.id })
      .from(authVerifications)
      .where(sql`${authVerifications.id} = any(${sql.param(passkeyIds.map(removalNote))}::text[])`)

    return new Set([...kept.map((row) => removalNote(row.id)), ...noted.map((row) => row.id)])
  })
  const gone = present
    .filter((row) => !spokenFor.has(removalNote(row.passkeyId)))
    .map((row) => row.id)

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
