import type { FileId, TenantId } from '@opengewerk/platform-domain'
import { and, eq, sql } from 'drizzle-orm'

import type { TenantTransaction } from '../database/database.js'
import { files, fileUploads } from '../database/schema/files.js'
import { lockFileNaming } from './naming.js'
import type { StoredBlob } from './store.js'

/**
 * The row that makes a stored file belong to a tenant, created if it is not
 * there yet. Returns its id either way.
 *
 * Content and tenant decide whether it exists, not the upload. The same bytes
 * stored twice by one tenant are one file, and the second call finds the row
 * the first one wrote. A second tenant storing the same bytes gets a row of
 * its own, pointing at the same file on disk, and that is the whole sharing
 * there is: each of them reaches it through its own row.
 *
 * DO NOTHING is safe here, unlike in the audit chain. Two transactions
 * inserting the same file meet at the lock, the second waits for the first to
 * commit, and the select that follows sees the row either way.
 *
 * The person of the transaction is written down as holding the file
 * (`file_uploads`), whether the row was there already or not: the second
 * person to send the same bytes has them as much as the first, and may name
 * them in a record of their own (`mayNameFile`). A transaction without a
 * person, a photo sent from outside, writes nobody down. Somebody who sends
 * the same bytes again has stored them now: from then on the time runs after
 * which a file nothing names goes (`take_unfiled_files`, opengewerk#1388).
 *
 * All of it under the lock that run takes a file under (`lockFileNaming`), so
 * that a row found here is still there when the transaction names it. A file
 * that is new takes the same lock with its first logged row anyway.
 */
export async function fileRowFor(
  tx: TenantTransaction,
  tenantId: TenantId,
  blob: StoredBlob,
  mediaType: string,
): Promise<FileId> {
  await lockFileNaming(tx, tenantId)
  await tx
    .insert(files)
    .values({ tenantId, sha256: blob.sha256, sizeBytes: blob.sizeBytes, mediaType })
    .onConflictDoNothing({ target: [files.tenantId, files.sha256] })

  const [row] = await tx
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.tenantId, tenantId), eq(files.sha256, blob.sha256)))

  if (!row) {
    throw new Error(`The file ${blob.sha256} was stored and is not readable afterwards.`)
  }

  await tx.execute(sql`
    insert into ${fileUploads} (tenant_id, sha256, user_id)
    select ${tenantId}, ${blob.sha256}, asking.user_id
      from (select nullif(current_setting('app.user_id', true), '') as user_id) as asking
     where asking.user_id is not null
    on conflict (tenant_id, sha256, user_id) do update set updated_at = now()`)

  return row.id
}
