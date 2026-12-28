import { sql } from 'drizzle-orm'

import type { TenantTransaction } from './database.js'

/**
 * Takes, to the end of the transaction, the locks every logged change of the
 * tenant takes with its first row: the counter of the sync, then the chain of
 * the log, in that order (opengewerk#914).
 *
 * The outbox takes them first where it writes its own rows, to claim them and
 * to mark them: a deletion holds them while it empties the outbox, and a pass
 * that locked a row of it before would wait for them with the deletion waiting
 * for the row (opengewerk#1172). No transaction locks a row of the outbox
 * before its first logged change. Sending is the one exception: it only holds
 * its row with a share lock and writes nothing, so it waits for no lock a
 * deletion holds.
 *
 * Whoever closes a stretch of work takes them first as well (opengewerk#1400):
 * a block holds them by then, since it has changed the membership, and wants
 * every open stretch of the person. One that held a stretch and waited for
 * them would have PostgreSQL end one of the two, and that could be the block.
 *
 * Not to be taken ahead of a write that locks a row another transaction may
 * lock for update before its first logged change, as the deletion of a
 * customer locks him: a key onto him checks his row with a share lock, and
 * the two would then wait for each other the other way round. A plain read
 * waits for nobody. A mail to a customer reads again once it is written
 * instead (`Overtaken` in the application).
 *
 * The lock is the one files take before they are named in a value
 * (`file_naming_lock`, block `attachments.sql`): exactly these two, and only
 * for the tenant of the transaction.
 */
export async function holdTenantWrites(tx: TenantTransaction): Promise<void> {
  await tx.execute(
    sql`select public.file_naming_lock(nullif(current_setting('app.tenant_id', true), '')::uuid)`,
  )
}
