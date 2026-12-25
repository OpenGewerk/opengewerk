import { asc, inArray } from 'drizzle-orm'

import type { TenantTransaction } from '../database/database.js'
import { authUsers } from '../schema.js'

/**
 * Holds accounts before sessions of theirs are taken, in the transaction that
 * takes them (opengewerk#1377). A session that chooses a tenant is held while
 * the choice waits for the log, for seconds, and whoever takes several of an
 * account waits there with others in hand. Two of them at once, a block and a
 * new password, waited for each other's, and the database broke one off: the
 * old password stayed. Counting the credentials up holds the account as well
 * (`revokeCredentials`), so that one comes after the other.
 *
 * In the order of their ids, for two that hold several, and not against what
 * only names the account, as the stretch of work of that choice does.
 */
export async function holdAccounts(
  tx: TenantTransaction,
  userIds: readonly string[],
): Promise<void> {
  await tx
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(inArray(authUsers.id, [...new Set(userIds)]))
    .orderBy(asc(authUsers.id))
    .for('no key update')
}
