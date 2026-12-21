import { primaryId, tenantIsolation } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  date,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

/**
 * The VAT returns a business handed in (#342): one row per period, with the
 * figures as they were read off then. Written once and never changed: what was
 * returned stays what it was, also when a later version works something out
 * another way. The months of the period are closed with it, so that nothing is
 * booked into them after (a trigger asks for that).
 */
export const vatReturns = pgTable(
  'vat_returns',
  {
    id: primaryId<'vat-return'>(),
    ...tenantColumn,
    year: integer('year').notNull(),
    /** The first month of the period. */
    month: integer('month').notNull(),
    months: integer('months').notNull(),
    filedOn: date('filed_on', { mode: 'string' }).notNull(),
    /** What was to be paid, field 83; below nothing what came back. */
    payableCents: bigint('payable_cents', { mode: 'number' }).notNull(),
    /** The fields of the form as they were read off, with the form they belong to. */
    figures: jsonb('figures').notNull(),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    uniqueIndex('vat_returns_period').on(table.tenantId, table.year, table.month),
    check(
      'vat_returns_period_known',
      sql`(${table.months} = 1 and ${table.month} between 1 and 12) or (${table.months} = 3 and ${table.month} in (1, 4, 7, 10))`,
    ),
  ],
)
