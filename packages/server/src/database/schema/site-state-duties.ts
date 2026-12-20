import { federalStates, type FederalState } from '@opengewerk/domain'
import {
  type SiteBuildingKind,
  stateDutyLongestInterval,
  stateLawBuildingKinds,
  type StateLawInspector,
  stateLawInspectors,
  type StateLawInstallationKind,
  stateLawInstallationKinds,
} from '@opengewerk/domain/state-duty'
import { primaryId, reference, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { installations } from './installations.js'
import { sites } from './sites.js'

function listed(values: readonly string[]) {
  return sql.raw(values.map((value) => `'${value}'`).join(', '))
}

/**
 * The inspections a state's ordinance asks for that the office took over at a
 * site (#1293, Feature-Gliederung 3.2), each followed by a deadline of the
 * engine (`state_inspection.recurring`). It keeps what the ordinance said on
 * the day: the entry and its version, the interval, who may inspect, what it
 * adds about the installation (#1308), how long the reports are kept and where
 * it stands, so that a later version of the package changes no duty the office
 * already keeps. Optionally it hangs on an
 * installation of the same site, and a site with several installations of a
 * kind has one for each (#1304).
 *
 * No sync columns: the office keeps them at a desk, and no device carries
 * them. Removed by marking, so that the deadline drops and the history of the
 * site still shows the duty; one living duty per site, entry, installation kind
 * and installation, and one that names no installation. The application may add and change a row, never delete one.
 */
export const siteStateDuties = pgTable(
  'site_state_duties',
  {
    id: primaryId<'site-state-duty'>(),
    ...tenantColumn,
    siteId: reference<'site'>('site_id').notNull(),
    installationId: reference<'installation'>('installation_id'),
    state: text('state').$type<FederalState>().notNull(),
    ruleKey: text('rule_key').notNull(),
    ruleValidFrom: date('rule_valid_from').notNull(),
    buildingKind: text('building_kind').$type<SiteBuildingKind | 'any'>().notNull(),
    systemKind: text('system_kind').$type<StateLawInstallationKind>().notNull(),
    intervalMonths: integer('interval_months').notNull(),
    intervalFromOrdinance: boolean('interval_from_ordinance').notNull(),
    inspector: text('inspector').$type<StateLawInspector>().notNull(),
    recurringBySkilledPerson: boolean('recurring_by_skilled_person').notNull().default(false),
    systemNote: text('system_note'),
    retentionYears: integer('retention_years'),
    source: text('source').notNull(),
    law: text('law').notNull(),
    lastInspectedOn: date('last_inspected_on'),
    takenOverOn: date('taken_over_on').notNull(),
    ...timestamps,
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.siteId],
      foreignColumns: [sites.tenantId, sites.id],
      name: 'site_state_duties_site_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.installationId],
      foreignColumns: [installations.tenantId, installations.id],
      name: 'site_state_duties_installation_in_tenant',
    }).onDelete('restrict'),
    index('site_state_duties_site_idx').on(table.tenantId, table.siteId),
    // One for each installation of the kind, and one that names none (#1304).
    uniqueIndex('site_state_duties_one_installation')
      .on(
        table.tenantId,
        table.siteId,
        table.state,
        table.ruleKey,
        table.systemKind,
        table.installationId,
      )
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('site_state_duties_one_without_installation')
      .on(table.tenantId, table.siteId, table.state, table.ruleKey, table.systemKind)
      .where(sql`${table.deletedAt} is null and ${table.installationId} is null`),
    check('site_state_duties_state', sql`${table.state} in (${listed(federalStates)})`),
    check(
      'site_state_duties_building_kind',
      sql`${table.buildingKind} in (${listed(stateLawBuildingKinds)})`,
    ),
    check(
      'site_state_duties_system_kind',
      sql`${table.systemKind} in (${listed(stateLawInstallationKinds)})`,
    ),
    check(
      'site_state_duties_inspector',
      sql`${table.inspector} in (${listed(stateLawInspectors)})`,
    ),
    check(
      'site_state_duties_interval',
      sql`${table.intervalMonths} between 1 and ${sql.raw(String(stateDutyLongestInterval))}`,
    ),
    check(
      'site_state_duties_retention',
      sql`${table.retentionYears} is null or ${table.retentionYears} between 1 and 100`,
    ),
    check(
      'site_state_duties_texts_fit',
      sql`char_length(${table.ruleKey}) between 1 and 100
        and char_length(${table.source}) between 1 and 500
        and char_length(${table.law}) between 1 and 2000`,
    ),
    check(
      'site_state_duties_note_fits',
      sql`${table.systemNote} is null or char_length(${table.systemNote}) between 1 and 1000`,
    ),
  ],
)
