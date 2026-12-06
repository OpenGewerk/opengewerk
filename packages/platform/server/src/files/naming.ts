import { randomUUID } from 'node:crypto'

import { and, eq, getTableName, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import type { TenantTransaction } from '../database/database.js'
import { fileUploads } from '../database/schema/files.js'

/**
 * What a device sees of an entity in the sync, as its pull is narrowed: the
 * condition a row of the table of that name has to meet, or nothing where it
 * sees every row (`SyncCheckContext.sees`).
 */
export type FileSight = (entity: string, recordId: string) => SQL | undefined

/**
 * Where a file is named already: a column of a table that holds hashes, asked
 * under the policies of the person, or a question of the application's own,
 * for a place that is not a plain column (a list of files in one value) or
 * that a person sees by more than the policies of its table.
 *
 * In the sync, a question of the application's own is handed the sight of the
 * device as well, and keeps to it what it finds: a device names a file only
 * from a row it holds (GHSA-ghj8-7hg6-r32m).
 */
export type FilePlace =
  | AnyPgColumn
  | ((tx: TenantTransaction, sha256: string, sight?: FileSight) => Promise<boolean> | boolean)

/**
 * The condition a device's sight puts on the rows of a table, asked by the id
 * of no record: drawn here, so that no record a transmission made can carry
 * it and take the condition off. A file a device names from a record it made
 * in the same transmission is one it stored itself or found in a row in sight
 * already, so nothing is lost by asking without that exception.
 */
export function sightOver(sight: FileSight | undefined, entity: string): SQL | undefined {
  return sight?.(entity, randomUUID())
}

/**
 * Whether the person of the transaction may name a stored file in a record:
 * when they stored it themselves (`file_uploads`, written by `fileRowFor`),
 * or when a row they see names it already, in one of the places the
 * application lists.
 *
 * The row of a file is one for the whole tenant, while the records that name
 * files lie in areas and behind rights. A record that names a file is how its
 * bytes are handed out, so a hash taken from anywhere, a record of another
 * area seen once, a log, would otherwise open the file through a record of
 * the person's own. Having sent the bytes is the proof of having them, and a
 * row that is in reach shows the file anyway.
 *
 * Asked in the transaction of the request, so the policies of the person
 * decide what is in reach: the tenant, and the areas wherever an application
 * has them. A place the application lets through to more people than may read
 * the file there is to be named as a question of its own that asks what the
 * route that hands the file out asks.
 *
 * In the sync, the sight of the device (`sight`) narrows the places further:
 * a row the person may read but the device does not hold names nothing there,
 * as a pull would not have handed it out (GHSA-ghj8-7hg6-r32m). A route asks
 * without one.
 *
 * Every route and every check of the sync that takes a hash for a record asks
 * this, and answers a file that may not be named exactly like one that is not
 * there, so that the answer does not say whether it exists.
 */
export async function mayNameFile(
  tx: TenantTransaction,
  sha256: string,
  places: readonly FilePlace[] = [],
  sight?: FileSight,
): Promise<boolean> {
  // The policy of the table shows a person their own rows and no others
  // (`heldByThePersonAsking`), so a row here is one of the person asking.
  const [stored] = await tx
    .select({ id: fileUploads.id })
    .from(fileUploads)
    .where(eq(fileUploads.sha256, sha256))
    .limit(1)

  if (stored) {
    return true
  }

  for (const place of places) {
    if (typeof place === 'function') {
      if (await place(tx, sha256, sight)) {
        return true
      }

      continue
    }

    // A device names a file only from a row it holds: the rows of the table
    // as its pull is narrowed, by the name of the table, which is the entity.
    const [named] = await tx
      .select({ one: sql<number>`1` })
      .from(place.table)
      .where(and(eq(place, sha256), sightOver(sight, getTableName(place.table))))
      .limit(1)

    if (named) {
      return true
    }
  }

  return false
}

/**
 * Takes the lock under which a transaction names files of its tenant in a
 * value rather than by a key (opengewerk#911), to its end, before it reads
 * them in `files`: the tenant's chain of the log, which every logged change
 * locks as well. A file that goes for good takes the same lock before it asks
 * whether a value names it (`file_named_by_a_value`, block `attachments.sql`).
 * So either the name is written and the file stays, or the file is gone
 * before it is read.
 *
 * The counter of the sync is locked before the chain, the order every logged
 * change takes the two in (opengewerk#914), so the lock may be taken at any
 * point of a transaction without waiting the other way round.
 */
export async function lockFileNaming(tx: TenantTransaction, tenantId: string): Promise<void> {
  await tx.execute(sql`select public.file_naming_lock(${tenantId}::uuid)`)
}
