import {
  primaryId,
  reference,
  syncColumns,
  readableByTheOwner,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { siteBuildingKinds, type SiteBuildingKind } from '@opengewerk/domain/state-duty'
import { type FederalState, federalStates } from '@opengewerk/domain'
import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, unique } from 'drizzle-orm/pg-core'

import { customers } from './customers.js'

/**
 * A building. One customer can have many, which is the case the model is cut
 * for: a property management company with forty of them, each with its own
 * systems and its own history.
 */
export const sites = pgTable(
  'sites',
  {
    id: primaryId<'site'>(),
    ...tenantColumn,
    customerId: reference<'customer'>('customer_id').notNull(),
    designation: text('designation').notNull(),

    street: text('street'),
    houseNumber: text('house_number'),
    postalCode: text('postal_code'),
    city: text('city'),
    country: text('country').notNull().default('DE'),

    notes: text('notes'),
    /**
     * The state the office chose (#1293), empty while the postal code says it;
     * and the kind of special building it is, which the inspection rules of
     * the states name.
     */
    federalState: text('federal_state').$type<FederalState>(),
    buildingKind: text('building_kind').$type<SiteBuildingKind>(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    // `conflict_of_an_erasure` asks as the owner where a record belongs.
    readableByTheOwner(),
    unique('sites_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'sites_customer_in_tenant',
    }).onDelete('restrict'),
    index('sites_customer_idx').on(table.tenantId, table.customerId),
    // The same code as a customer's (#144).
    check('sites_country_code', sql`${table.country} ~ '^[A-Z]{2}$'`),
    check(
      'sites_federal_state',
      sql`${table.federalState} is null or ${table.federalState} in (${sql.raw(federalStates.map((state) => `'${state}'`).join(', '))})`,
    ),
    check(
      'sites_building_kind',
      sql`${table.buildingKind} is null or ${table.buildingKind} in (${sql.raw(siteBuildingKinds.map((kind) => `'${kind}'`).join(', '))})`,
    ),
  ],
)
