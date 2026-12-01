import { sql } from 'drizzle-orm'

import type { TenantTransaction } from './database.js'

/**
 * Takes, to the end of the transaction, the locks every logged change of the
 * tenant takes with its first row: the counter of the sync, then the chain of
 * the log, in that order (opengewerk#914).
 *
 * A transaction takes them first when it locks rows before it writes, or when
 * what it reads decides whether it writes at all:
 *
 * - It then never holds a row that another transaction wants after taking the
 *   counter, while waiting for the counter itself, which would leave both
 *   waiting for each other (opengewerk#1172).
 * - What it reads after them includes what a writer of the tenant under way at
 *   that moment did, a deletion among them: it waits for that writer to end,
 *   and every statement after sees its result. A writer that begins after it
 *   waits for it in turn, and sees what it wrote.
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
