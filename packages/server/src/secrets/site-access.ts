import type { SiteAccessId, TenantId } from '@opengewerk/domain'
import {
  accessDelivery,
  accessValues,
  type SecretKey,
  type StoredSecret,
  type TenantTransaction,
} from '@opengewerk/platform-server'

import { siteAccessDeliveries, siteAccesses } from '../database/schema/index.js'
import { secretsOfBusinesses } from './store.js'

/**
 * The values of the ways into a site (#286), one sealed row of `secrets` each,
 * under the purpose `site_access` and the id of the access, kept by the
 * building block of the foundation. The id goes into the seal as well: a
 * value copied to another access, business or purpose does not open.
 */
const values = accessValues(secretsOfBusinesses, 'site_access')

/**
 * The values the pull hands to a device and the check of a showing a device
 * wrote, as the foundation keeps them for every kind of access.
 */
export const siteAccessDelivery = accessDelivery({
  entity: 'site_accesses',
  placeField: 'siteId',
  accessField: 'siteAccessId',
  accesses: { table: siteAccesses, id: siteAccesses.id, valueSetAt: siteAccesses.valueSetAt },
  deliveries: {
    table: siteAccessDeliveries,
    tenantId: siteAccessDeliveries.tenantId,
    accessId: siteAccessDeliveries.siteAccessId,
    userId: siteAccessDeliveries.userId,
    deviceId: siteAccessDeliveries.deviceId,
    valueSetAt: siteAccessDeliveries.valueSetAt,
  },
  values,
})

/** Seals a value and keeps it, in place of the one the access had. */
export function keepAccessValue(
  tx: TenantTransaction,
  key: SecretKey,
  tenantId: TenantId,
  accessId: SiteAccessId,
  value: string,
): Promise<void> {
  return values.keep(tx, key, tenantId, accessId, value)
}

/** Reads and opens the value of one access. */
export function readAccessValue(
  tx: TenantTransaction,
  key: SecretKey,
  tenantId: TenantId,
  accessId: SiteAccessId,
): Promise<StoredSecret> {
  return values.read(tx, key, tenantId, accessId)
}

/** Reads and opens the values of several accesses at once, for the pull. */
export async function readAccessValues(
  tx: TenantTransaction,
  key: SecretKey,
  tenantId: TenantId,
  accessIds: readonly SiteAccessId[],
): Promise<ReadonlyMap<SiteAccessId, StoredSecret>> {
  // The same map, read by the ids it was asked with.
  return (await values.readOf(tx, key, tenantId, accessIds)) as ReadonlyMap<
    SiteAccessId,
    StoredSecret
  >
}

/** Forgets the value of an access that is deleted. */
export function forgetAccessValue(
  tx: TenantTransaction,
  tenantId: TenantId,
  accessId: SiteAccessId,
): Promise<void> {
  return values.forget(tx, tenantId, accessId)
}
