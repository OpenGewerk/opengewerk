import { isAllowed } from '@opengewerk/domain'
import type { RevealRefusal, TenantTransaction } from '@opengewerk/platform-server'

import type { FoundIdentity } from '../api/identity.js'
import { siteAccessDelivery } from './site-access.js'

export type { RevealRefusal } from '@opengewerk/platform-server'

/**
 * Whether a device can have shown the value its showing names (#286).
 *
 * Whoever keeps the ways in may see every value at the route, so a trace of
 * theirs is always one that could have happened. Anybody else held a value
 * only if a pull handed it to that very device, and every such pull left a
 * row in `site_access_deliveries` with the person, the device of the session
 * and when the value was set. A showing names the value it showed the same
 * way, and is taken only when that row is there. Not the job as it is now,
 * since a showing in a cellar arrives after the job was closed, closed for
 * longer than a device keeps it, or moved to another site, and it happened
 * all the same; and not the person alone, since a person handed one code
 * once did not see the next on a device that never held it (Greptile on
 * #445). Any other showing would put in the record that somebody saw a code
 * they never had, and is a conflict about this one operation.
 */
export function revealRefusal(
  tx: TenantTransaction,
  sender: FoundIdentity,
  values: Readonly<Record<string, unknown>>,
): Promise<RevealRefusal | null> {
  return siteAccessDelivery.refusal(tx, sender, values, isAllowed(sender, 'site.access'))
}
