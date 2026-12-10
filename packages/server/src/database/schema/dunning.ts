import { primaryId, reference, tenantIsolation } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  check,
  date,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

import { customers } from './customers.js'
import { documents } from './documents.js'

/**
 * The levels of the Mahnwesen of a business (#328): a reminder, a first and a
 * second Mahnung, each due so many days after the due day of the invoice or
 * after the level before, with the new term it sets and the fee it asks for,
 * one towards a consumer and one towards a business. The fee towards a
 * consumer has no default (decided by Moritz on 10.12.2026); section 309
 * no. 5 BGB holds it to the damage that usually arises.
 *
 * On the server only, as the settings of the office: nothing on site reads
 * them. A reminder issued keeps the level it was issued at by its position and
 * name, so that a level changed or removed later changes no reminder.
 */
export const dunningLevels = pgTable(
  'dunning_levels',
  {
    id: primaryId<'dunning_level'>(),
    ...tenantColumn,
    position: integer('position').notNull(),
    name: text('name').notNull(),
    afterDays: integer('after_days').notNull(),
    termDays: integer('term_days').notNull(),
    feeConsumerCents: integer('fee_consumer_cents').notNull().default(0),
    feeBusinessCents: integer('fee_business_cents').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('dunning_levels_position').on(table.tenantId, table.position),
    check('dunning_levels_position_positive', sql`${table.position} > 0`),
    check('dunning_levels_name', sql`length(btrim(${table.name})) between 1 and 60`),
    check('dunning_levels_after_days', sql`${table.afterDays} between 0 and 365`),
    check('dunning_levels_term_days', sql`${table.termDays} between 1 and 365`),
    check(
      'dunning_levels_fees',
      sql`${table.feeConsumerCents} between 0 and 100000 and ${table.feeBusinessCents} between 0 and 100000`,
    ),
  ],
)

/**
 * An invoice held back from dunning (#328), while the customer disputes it.
 * The invoice itself is issued and never changes; the hold is a row of its
 * own, there while the invoice is held and removed when it is not.
 */
export const dunningHolds = pgTable(
  'dunning_holds',
  {
    id: primaryId<'dunning_hold'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('dunning_holds_document').on(table.tenantId, table.documentId),
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'dunning_holds_document_in_tenant',
    }).onDelete('restrict'),
    check('dunning_holds_reason', sql`length(btrim(${table.reason})) between 1 and 300`),
  ],
)

/** How a customer is dunned (#328); missing is `proposed`. */
export const customerDunningModes = ['proposed', 'automatic', 'none'] as const

/**
 * How the invoices of a customer are dunned (#328): proposed to the office,
 * written and issued by themselves (`automatic`), or not at all. A row only
 * where the office chose, the way without one is `proposed`.
 */
export const customerDunning = pgTable(
  'customer_dunning',
  {
    id: primaryId<'customer_dunning'>(),
    ...tenantColumn,
    customerId: reference<'customer'>('customer_id').notNull(),
    mode: text('mode', { enum: customerDunningModes }).notNull(),
  },
  (table) => [
    unique('customer_dunning_customer').on(table.tenantId, table.customerId),
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'customer_dunning_customer_in_tenant',
    }).onDelete('cascade'),
    check('customer_dunning_mode', sql`${table.mode} in ('proposed', 'automatic', 'none')`),
  ],
)

/**
 * What a reminder (`documents.kind = 'dunning_notice'`, #328) asks for while
 * it is a draft: at which level, by which day and in which words. Its figures
 * are worked out when it is issued and frozen in its snapshot, like every
 * document's.
 */
export const dunningNotices = pgTable(
  'dunning_notices',
  {
    id: primaryId<'dunning_notice'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id').notNull(),
    levelPosition: integer('level_position').notNull(),
    levelName: text('level_name').notNull(),
    payUntil: date('pay_until').notNull(),
    text: text('text').notNull().default(''),
  },
  (table) => [
    unique('dunning_notices_document').on(table.tenantId, table.documentId),
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'dunning_notices_document_in_tenant',
    }).onDelete('cascade'),
    check('dunning_notices_level', sql`${table.levelPosition} > 0`),
    check('dunning_notices_text', sql`length(${table.text}) <= 2000`),
  ],
)

/** The invoices a reminder asks for (#328), one or more of one customer. */
export const dunningNoticeInvoices = pgTable(
  'dunning_notice_invoices',
  {
    id: primaryId<'dunning_notice_invoice'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id').notNull(),
    invoiceId: reference<'document'>('invoice_id').notNull(),
  },
  (table) => [
    unique('dunning_notice_invoices_invoice').on(table.tenantId, table.documentId, table.invoiceId),
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'dunning_notice_invoices_notice_in_tenant',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'dunning_notice_invoices_invoice_in_tenant',
    }).onDelete('restrict'),
  ],
)
