import { primaryId, syncColumns, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import { check, date, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

/**
 * An audit of the tax office (#345): the days it looks at, and until when
 * the auditor has access. Never deleted, for it says who was shown what.
 */
export const taxAudits = pgTable(
  'tax_audits',
  {
    id: primaryId<'tax-audit'>(),
    ...tenantColumn,
    fromDay: date('from_day').notNull(),
    untilDay: date('until_day').notNull(),
    /** The last day the auditor reads it. */
    openUntil: date('open_until').notNull(),
    /** When the business ended the access, before that day. */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** When the files were last made, and by whom. */
    exportedAt: timestamp('exported_at', { withTimezone: true }),
    exportedBy: text('exported_by'),
    createdBy: text('created_by').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('tax_audits_tenant_id_key').on(table.tenantId, table.id),
    check('tax_audits_in_order', sql`${table.fromDay} <= ${table.untilDay}`),
    check(
      'tax_audits_exported_together',
      sql`(${table.exportedAt} is null) = (${table.exportedBy} is null)`,
    ),
  ],
)
