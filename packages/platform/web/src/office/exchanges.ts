import { useExchanges } from '../session/queries.js'
import { hasUnowned } from '../sync/decisions.js'
import { useSyncStatus } from '../sync/provider.js'

/**
 * Whether the office says anything of the exchange with the server. A role
 * without one has nothing on the device that could be behind (#326), unless
 * it is left from a role before, or from before the device recorded whose it is.
 */
export function useExchangeShown(): boolean {
  const { pending, conflicts, unowned } = useSyncStatus()
  const exchanges = useExchanges()

  return exchanges || pending > 0 || conflicts.length > 0 || hasUnowned(unowned)
}
