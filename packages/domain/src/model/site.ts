import type { Address } from './address.js'
import type { FederalState, Synced } from '@opengewerk/platform-domain'
import type { CustomerId, SiteId } from './identifier.js'
import type { SiteBuildingKind } from './state-duty.js'

/**
 * A building, an estate, a location. One customer can have many: the property
 * management company with forty buildings is the case the model is cut for.
 * Everything that happens on site hangs off here, so the history stays with
 * the building even when the customer changes.
 */
export interface Site extends Synced, Address {
  readonly id: SiteId
  readonly customerId: CustomerId
  /** What the people on site call it: `Haus 3`, `Lager Nord`. */
  readonly designation: string
  readonly notes: string | null
  /**
   * The state the office chose (#1293); none while the postal code says it
   * (`siteFederalState`), or where it does not and nobody has chosen.
   */
  readonly federalState: FederalState | null
  /** What kind of special building it is, as the inspection rules of the states name them. */
  readonly buildingKind: SiteBuildingKind | null
}
