import { unfiledFileDays } from '@opengewerk/platform-domain'
import { sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { everyTenant } from '../database/every-tenant.js'

/**
 * What an application does first in each transaction of the run, so that its
 * policies let the search see every row that names a file. An application whose
 * rows are seen only within something else than the tenant, like an area, opens
 * that here: without a person the search would meet none of them and take every
 * file for one nobody filed (opengewerk#1521).
 */
export type SeesEveryRow = (tx: TenantTransaction) => Promise<unknown>

/** How many files one transaction looks at: it holds the writes of the tenant while it takes them. */
export const unfiledBatch = 100

/**
 * Takes the row of every file out of `files` that nothing names and nobody has
 * stored for thirty days (opengewerk#1388), and says how many went.
 *
 * A file is stored first and named by a record after that. When the second
 * step never comes, because a form was closed, a connection broke or the
 * server refused the record, the row stayed for good and the bytes with it,
 * out of everybody's sight. So does the file of a record that went on a way
 * that takes no file with it, like a logo that was replaced.
 *
 * It looks as the application, which finds what no key names, and leaves the
 * decision to `take_unfiled_files`: that asks the keys, the values and when the
 * file was stored last, under the lock a file is stored and named under. A
 * tenant with nothing to take is not locked, as long as the search sees every
 * row that names a file (`seesEveryRow`) and no open conflict names one: that
 * alone `take_unfiled_files` asks.
 *
 * It works for every tenant and acts for no person. A tenant where it fails
 * does not keep the others waiting, and the first failure is the one reported.
 */
export async function takeUnfiledFiles(
  database: Database,
  now: Date = new Date(),
  batch: number = unfiledBatch,
  seesEveryRow?: SeesEveryRow,
): Promise<number> {
  const storedBefore = new Date(now.getTime() - unfiledFileDays * 24 * 60 * 60 * 1000)
  const failures: unknown[] = []
  let taken = 0

  for (const tenantId of await everyTenant(database)) {
    try {
      // Part by part in the order of the hashes, and on from the last one
      // looked at: a file that stays is not found again, and none is left out.
      for (let after = ''; ;) {
        const looked = await database.forTenant({ tenantId, reason: 'unfiled' }, async (tx) => {
          await seesEveryRow?.(tx)

          const found = await tx.execute<{ sha256: string }>(
            sql`select unfiled as sha256
                  from unfiled_files(${storedBefore.toISOString()}::timestamptz, ${after}, ${batch}) as unfiled`,
          )
          const hashes = found.rows.map((row) => row.sha256)

          if (hashes.length === 0) {
            return { hashes, gone: 0 }
          }

          const { rows } = await tx.execute<{ gone: number }>(
            sql`select take_unfiled_files(${tenantId}, string_to_array(${hashes.join(',')}, ',')) as gone`,
          )

          return { hashes, gone: Number(rows[0]?.gone ?? 0) }
        })

        taken += looked.gone

        const last = looked.hashes.at(-1)

        if (last === undefined || looked.hashes.length < batch) {
          break
        }

        after = last
      }
    } catch (error) {
      failures.push(error)
    }
  }

  if (failures.length > 0) {
    throw failures[0]
  }

  return taken
}
