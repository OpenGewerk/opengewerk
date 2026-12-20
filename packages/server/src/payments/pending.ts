import type { TenantId } from '@opengewerk/domain'
import { type Database, everyTenant } from '@opengewerk/platform-server'

import { bookPendingPayments, completeOldSplits } from './payments.js'

const reason = 'payment.pending'

/**
 * Books the payments recorded before #327 in every business, once, at the
 * start of the server (migration 0167), and completes those that stay outside
 * the journal. Each business in a transaction of
 * its own, so that one that fails keeps the others from nothing; it is tried
 * again at the next start. Returns the businesses with what each booked.
 */
export async function bookPendingPaymentsEverywhere(
  database: Database,
  failed: (tenantId: TenantId, error: unknown) => void = (tenantId, error) => {
    console.error(`Die Zahlungen des Betriebs ${tenantId} ließen sich nicht nachbuchen.`, error)
  },
): Promise<ReadonlyMap<TenantId, number>> {
  const booked = new Map<TenantId, number>()

  for (const tenantId of await everyTenant(database)) {
    try {
      const count = await database.forTenant({ tenantId, reason }, async (tx) => {
        await completeOldSplits(tx)

        return bookPendingPayments(tx, tenantId)
      })

      if (count > 0) {
        booked.set(tenantId, count)
      }
    } catch (error) {
      // Said and passed over: the next business goes on, this one is tried
      // again at the next start.
      failed(tenantId, error)
    }
  }

  return booked
}
