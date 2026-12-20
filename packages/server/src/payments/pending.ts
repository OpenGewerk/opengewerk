import type { TenantId } from '@opengewerk/domain'
import { type Database, everyTenant } from '@opengewerk/platform-server'

import { bookPendingPayments, completeOldSplits } from './payments.js'

const reason = 'payment.pending'

/**
 * Books the payments recorded before #327 in every business, once, at the
 * start of the server (migration 0167), and completes those that stay outside
 * the journal. Each business and each of the two in a transaction of its own,
 * so that one that fails keeps the others from nothing; it is tried again at
 * the next start. Returns the businesses with what each booked.
 */
export async function bookPendingPaymentsEverywhere(
  database: Database,
  failed: (tenantId: TenantId, error: unknown) => void = (tenantId, error) => {
    console.error(`Die Zahlungen des Betriebs ${tenantId} ließen sich nicht nachbuchen.`, error)
  },
): Promise<ReadonlyMap<TenantId, number>> {
  const booked = new Map<TenantId, number>()
  const tried = async (tenantId: TenantId, work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      // Said and passed over: what comes after goes on, this is tried again at
      // the next start.
      failed(tenantId, error)
    }
  }

  for (const tenantId of await everyTenant(database)) {
    await tried(tenantId, () => database.forTenant({ tenantId, reason }, completeOldSplits))
    await tried(tenantId, async () => {
      const count = await database.forTenant({ tenantId, reason }, (tx) =>
        bookPendingPayments(tx, tenantId),
      )

      if (count > 0) {
        booked.set(tenantId, count)
      }
    })
  }

  return booked
}
