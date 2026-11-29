import { primaryId, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import { check, foreignKey, pgTable, text, unique, uniqueIndex } from 'drizzle-orm/pg-core'

/**
 * The chart of accounts a business keeps its books in (#320), SKR03 or SKR04.
 * One row per business, which the unique index holds; a business without a
 * row has not started its books.
 *
 * A table of its own for the reason the letterhead has one: `tenants` is read
 * from outside a business. No sync columns; a device does not choose a chart.
 * The chart may change only as long as nothing is booked: the bookings of the
 * journal (#321) point at the choice with a key, as the own accounts do.
 */
export const chartChoices = pgTable(
  'chart_choices',
  {
    id: primaryId<'chart-choice'>(),
    ...tenantColumn,
    chart: text('chart').notNull(),
    ...timestamps,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    uniqueIndex('chart_choices_tenant').on(table.tenantId),
    // The target of the key from the own accounts.
    uniqueIndex('chart_choices_tenant_chart').on(table.tenantId, table.chart),
    check('chart_choices_chart_known', sql`${table.chart} in ('skr03', 'skr04')`),
  ],
)

/**
 * An account a business keeps beside those OpenGewerk books (#320): a number
 * of four digits in the chart it was made for, and a name. Where it goes in
 * the reports follows from the range of its number (`placementOf`), so a row
 * holds nothing else.
 *
 * Bound to its chart by a key on the choice of the business. A number means
 * one thing in SKR03 and another in SKR04, so an own account is made only in
 * the chart the business chose, and the choice does not change while an own
 * account hangs on it: the database refuses, not only the route.
 */
export const ownAccounts = pgTable(
  'own_accounts',
  {
    id: primaryId<'own-account'>(),
    ...tenantColumn,
    chart: text('chart').notNull(),
    number: text('number').notNull(),
    name: text('name').notNull(),
    ...timestamps,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    // The target of the key from the lines of the journal (#321).
    unique('own_accounts_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('own_accounts_number').on(table.tenantId, table.chart, table.number),
    foreignKey({
      columns: [table.tenantId, table.chart],
      foreignColumns: [chartChoices.tenantId, chartChoices.chart],
      name: 'own_accounts_in_chart_of_tenant',
    }).onDelete('restrict'),
    check('own_accounts_chart_known', sql`${table.chart} in ('skr03', 'skr04')`),
    check('own_accounts_number_digits', sql`${table.number} ~ '^[0-9]{4}$'`),
    check(
      'own_accounts_name_given',
      sql`length(btrim(${table.name})) between 1 and 60 and ${table.name} = btrim(${table.name})`,
    ),
  ],
)
