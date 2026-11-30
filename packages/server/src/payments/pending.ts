import type { TenantId } from '@opengewerk/domain'
import { type Database, everyTenant } from '@opengewerk/platform-server'

import { bookPendingPayments } from './payments.js'

const reason = 'payment.pending'

/**
 * Books the payments recorded before #327 in every business, once, at the
 * start of the server (migration 0167). Each business in a transaction of
 * its own, so that one that fails keeps the others from nothing; it is tried
 * again at the next start. Returns the businesses with what each booked.
 */
export async function bookPendingPaymentsEverywhere(
  database: Database,
): Promise<ReadonlyMap<TenantId, number>> {
  const booked = new Map<TenantId, number>()

  for (const tenantId of await everyTenant(database)) {
    const count = await database.forTenant({ tenantId, reason }, (tx) =>
      bookPendingPayments(tx, tenantId),
    )

    if (count > 0) {
      booked.set(tenantId, count)
    }
  }

  return booked
}
