import { eq } from 'drizzle-orm'

import type { TenantTransaction } from '../database/database.js'
import { authUsers } from '../schema.js'

/**
 * Holds an account before sessions of it are taken, in the transaction that
 * takes them (opengewerk#1377). A session that chooses a tenant is held while
 * the choice waits for the log, for seconds, and whoever takes several of an
 * account waits there with others in hand. Two of them at once, a block and a
 * new password, waited for each other's, and the database broke one off: the
 * old password stayed. Counting the credentials up holds the account as well
 * (`revokeCredentials`), so that one comes after the other.
 *
 * One account to a transaction: whoever waits for a session of one keeps no
 * other waiting. And not against what only names the account, as the stretch of
 * work of that choice does.
 */
export async function holdAccount(tx: TenantTransaction, userId: string): Promise<void> {
  await tx
    .select({ id: authUsers.id })
    .from(authUsers)
    .where(eq(authUsers.id, userId))
    .for('no key update')
}
