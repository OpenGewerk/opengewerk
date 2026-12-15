import type { IsoDate, TenantId } from '@opengewerk/domain'
import type { Database } from '@opengewerk/platform-server'
import { and, eq, lt } from 'drizzle-orm'

import { infectedFileMarks } from '../database/schema/index.js'
import { notify, notifyPush } from './occasions.js'

/** Whether a person was told of a refused file by push on a day. */
async function toldByPush(
  database: Database,
  tenantId: TenantId,
  userId: string,
  day: IsoDate,
): Promise<boolean> {
  const [mark] = await database.forTenant({ tenantId, reason: 'notification' }, (tx) =>
    tx
      .select({ id: infectedFileMarks.id })
      .from(infectedFileMarks)
      .where(and(eq(infectedFileMarks.userId, userId), eq(infectedFileMarks.day, day)))
      .limit(1),
  )

  return mark !== undefined
}

/** Marks a person told by push on a day. */
async function markToldByPush(
  database: Database,
  tenantId: TenantId,
  userId: string,
  day: IsoDate,
): Promise<void> {
  await database.forTenant({ tenantId, reason: 'notification' }, (tx) =>
    tx.insert(infectedFileMarks).values({ tenantId, userId, day }).onConflictDoNothing(),
  )
}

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

  try {
    await notify(database, tenantId, notification, { origin })
  } catch (error) {
    console.error('Die Meldung eines Funds ließ sich nicht als E-Mail schreiben.', error)
  }

  // Marked only once a message is written: with no device signed in, or the
  // occasion switched off, a device of later that day still rings, and a
  // push that could not be written is tried again with the next finding.
  // Two findings at once write each device's message once all the same.
  try {
    if (!(await toldByPush(database, tenantId, facts.userId, facts.day))) {
      if ((await notifyPush(database, tenantId, notification, { now: new Date() })).length > 0) {
        await markToldByPush(database, tenantId, facts.userId, facts.day)
      }
    }
  } catch (error) {
    console.error('Die Meldung eines Funds ließ sich nicht als Push schreiben.', error)
  }
}
