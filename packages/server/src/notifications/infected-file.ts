import type { IsoDate, TenantId } from '@opengewerk/domain'
import type { Database } from '@opengewerk/platform-server'
import { lt } from 'drizzle-orm'

import { infectedFileMarks } from '../database/schema/index.js'
import { notify, notifyPush } from './occasions.js'

/**
 * Lets the marks of the days before today go, for the pass over every
 * business each minute: a mark says nothing once its day is over.
 */
export async function forgetEarlierMarks(
  database: Database,
  tenantId: TenantId,
  today: IsoDate,
): Promise<void> {
  await database.forTenant({ tenantId, reason: 'notification' }, (tx) =>
    tx.delete(infectedFileMarks).where(lt(infectedFileMarks.day, today)),
  )
}

/**
 * Tells one who leads the business of a refused file by mail and by push
 * (#1299), once per person and day: the mail by its cause, the push by a mark
 * of its own, whatever devices come and go and whether the mail was written.
 * Each way on its own: one that cannot be written keeps the other from
 * nothing, and stands in the log.
 */
export async function tellInfectedFile(
  database: Database,
  tenantId: TenantId,
  facts: { readonly userId: string; readonly day: IsoDate; readonly finding: string },
  origin: string,
): Promise<void> {
  const notification = { kind: 'infected_file', ...facts } as const

  // Side by side, not one after the other: a mail that waits for a lock just
  // before midnight would otherwise start the push only after it, when the
  // finding's day is over and the push lets it go (CodeRabbit on #1302).
  await Promise.all([
    (async () => {
      try {
        await notify(database, tenantId, notification, { origin })
      } catch (error) {
        console.error('Die Meldung eines Funds ließ sich nicht als E-Mail schreiben.', error)
      }
    })(),
    // Marked in the transaction that writes the messages (`pushInfectedFile`):
    // with no device signed in, or the occasion switched off, a device of later
    // that day still rings, and a push that could not be written leaves no mark
    // and is tried again with the next finding.
    (async () => {
      try {
        await notifyPush(database, tenantId, notification, { now: new Date() })
      } catch (error) {
        console.error('Die Meldung eines Funds ließ sich nicht als Push schreiben.', error)
      }
    })(),
  ])
}
