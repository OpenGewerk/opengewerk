import { primaryId, reference, tenantIsolation } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { chartChoices, ownAccounts } from './charts.js'
import { customers } from './customers.js'
import { documents } from './documents.js'
import { paymentAllocations, payments } from './payments.js'

/**
 * The journal of a business (#321): one row per booking, its lines in
 * `journal_lines`.
 *
 * A booking is written with its lines and sealed in the same transaction;
 * after that nothing changes it, whoever asks, the owner of the tables
 * included (migration 0165). Sealing is the one change a booking gets: from
 * no `posted_at` to one. The database checks there that debit and credit are
 * equal, and a trigger at the end of the transaction that no booking stays
 * open. A correction is a reversal, a booking of its own that names the one
 * it cancels and turns its lines round, which the seal checks as well.
 *
 * The number runs within the year of the booking from 1 without holes, drawn
 * by the trigger under a lock of the business and the year; the same lock
 * stands in front of closing a month, so that no booking slips into a month
 * while it is closed. `year`, `number`, `created_by` and `created_at` come
 * from the triggers and from nothing a request says.
 *
 * Bound to the chart of the business by a key on its choice: the chart does
 * not change once something is booked on it (decided on 28.11.2026). On the
 * server only; a device does not book.
 */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: primaryId<'journal-entry'>(),
    ...tenantColumn,
    chart: text('chart').notNull(),
    // Both written by the trigger from the day of the booking and the lock of
    // its year; whatever an insert says is overwritten.
    year: integer('year').notNull().default(0),
    number: integer('number').notNull().default(0),
    kind: text('kind').notNull(),
    bookedOn: date('booked_on', { mode: 'string' }).notNull(),
    documentDate: date('document_date', { mode: 'string' }).notNull(),
    text: text('text').notNull(),
    /** The document a booking books, from #322 on. */
    documentId: reference<'document'>('document_id'),
    /**
     * The payment a booking books (#327): the money coming in, with
     * `allocation_id` empty, or one of its allocations. A reversal of either
     * names them as well.
     */
    paymentId: reference<'payment'>('payment_id'),
    allocationId: reference<'payment-allocation'>('allocation_id'),
    /**
     * The customer an opening booking is about (#1291): its text is typed by
     * hand and tied to nobody otherwise. Every other booking reaches its
     * customer by its document or its payment.
     */
    customerId: reference<'customer'>('customer_id'),
    /** The booking a reversal cancels. */
    reversesId: reference<'journal-entry'>('reverses_id'),
    /**
     * Whether the document this books was taxed on what was received (#1230),
     * as the business stood on the day of its work when it was booked: the
     * payments and discounts on it book their tax by this, not by the setting
     * of today. Empty for every other booking and for one from before.
     */
    cashAccounting: boolean('cash_accounting'),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('journal_entries_tenant_id_key').on(table.tenantId, table.id),
    uniqueIndex('journal_entries_number').on(table.tenantId, table.year, table.number),
    // One reversal per booking.
    uniqueIndex('journal_entries_reversal')
      .on(table.reversesId)
      .where(sql`${table.reversesId} is not null`),
    // One booking per document (#322): issued once, booked once.
    uniqueIndex('journal_entries_document')
      .on(table.tenantId, table.documentId)
      .where(
        sql`${table.documentId} is not null and ${table.allocationId} is null and ${table.kind} = 'regular'`,
      ),
    // One booking of the money that came in per payment, one per allocation
    // (#327); each is reversed with the payment.
    uniqueIndex('journal_entries_payment')
      .on(table.tenantId, table.paymentId)
      .where(
        sql`${table.paymentId} is not null and ${table.allocationId} is null and ${table.kind} = 'regular'`,
      ),
    uniqueIndex('journal_entries_allocation')
      .on(table.tenantId, table.allocationId)
      .where(
        sql`${table.allocationId} is not null and ${table.documentId} is null and ${table.kind} = 'regular'`,
      ),
    // The tax of an allocation made due again by the cancellation of a final
    // invoice (#327): once per cancellation, and reversed with the payment.
    uniqueIndex('journal_entries_returned')
      .on(table.tenantId, table.documentId, table.allocationId)
      .where(
        sql`${table.documentId} is not null and ${table.allocationId} is not null and ${table.kind} = 'regular'`,
      ),
    // What a customer owes of a refund that stayed (#1319): once per refund, whose
    // own booking is reversed.
    uniqueIndex('journal_entries_claim')
      .on(table.tenantId, table.allocationId)
      .where(sql`${table.kind} = 'claim'`),
    index('journal_entries_booked_idx').on(table.tenantId, table.bookedOn),
    index('journal_entries_payment_idx').on(table.tenantId, table.paymentId),
    index('journal_entries_customer_idx').on(table.tenantId, table.customerId),
    foreignKey({
      columns: [table.tenantId, table.chart],
      foreignColumns: [chartChoices.tenantId, chartChoices.chart],
      name: 'journal_entries_in_chart_of_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'journal_entries_document_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: 'journal_entries_payment_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.allocationId],
      foreignColumns: [paymentAllocations.tenantId, paymentAllocations.id],
      name: 'journal_entries_allocation_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'journal_entries_customer_in_tenant',
    }).onDelete('restrict'),
    check(
      'journal_entries_customer_of_opening',
      sql`${table.customerId} is null or ${table.kind} in ('opening', 'manual')`,
    ),
    check(
      'journal_entries_allocation_with_payment',
      sql`${table.allocationId} is null or ${table.paymentId} is not null`,
    ),
    foreignKey({
      columns: [table.tenantId, table.reversesId],
      foreignColumns: [table.tenantId, table.id],
      name: 'journal_entries_reverses_in_tenant',
    }).onDelete('restrict'),
    check('journal_entries_chart_known', sql`${table.chart} in ('skr03', 'skr04')`),
    check(
      'journal_entries_kind_known',
      sql`${table.kind} in ('regular', 'opening', 'manual', 'claim', 'reversal')`,
    ),
    check(
      'journal_entries_claim_of_refund',
      sql`${table.kind} <> 'claim' or ${table.allocationId} is not null`,
    ),
    check(
      'journal_entries_reversal_names_its_entry',
      sql`(${table.kind} = 'reversal') = (${table.reversesId} is not null)`,
    ),
    check(
      'journal_entries_year_of_day',
      sql`${table.year} = extract(year from ${table.bookedOn})::integer`,
    ),
    check('journal_entries_number_positive', sql`${table.number} > 0`),
    check(
      'journal_entries_text_given',
      sql`length(btrim(${table.text})) between 1 and 60 and ${table.text} = btrim(${table.text})`,
    ),
  ],
)

/**
 * The lines of a booking: an amount in cents on one side of one account of
 * the chart. `own_account_id` is set by a trigger when the account is an own
 * account of the business, and its key keeps such an account from being
 * removed once something is booked on it.
 */
export const journalLines = pgTable(
  'journal_lines',
  {
    id: primaryId<'journal-line'>(),
    ...tenantColumn,
    entryId: reference<'journal-entry'>('entry_id').notNull(),
    position: integer('position').notNull(),
    account: text('account').notNull(),
    side: text('side').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    taxKey: text('tax_key'),
    ownAccountId: reference<'own-account'>('own_account_id'),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    uniqueIndex('journal_lines_position').on(table.entryId, table.position),
    index('journal_lines_account_idx').on(table.tenantId, table.account),
    foreignKey({
      columns: [table.tenantId, table.entryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'journal_lines_entry_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.ownAccountId],
      foreignColumns: [ownAccounts.tenantId, ownAccounts.id],
      name: 'journal_lines_own_account_in_tenant',
    }).onDelete('restrict'),
    check('journal_lines_account_digits', sql`${table.account} ~ '^[0-9]{4}$'`),
    check('journal_lines_side_known', sql`${table.side} in ('debit', 'credit')`),
    check(
      'journal_lines_amount_within',
      sql`${table.amountCents} > 0 and ${table.amountCents} <= 999999999999`,
    ),
    check('journal_lines_tax_key_digits', sql`${table.taxKey} ~ '^[0-9]{1,4}$'`),
    check('journal_lines_position_positive', sql`${table.position} > 0`),
  ],
)

/**
 * The months a business has closed (#321): one row per month, written once.
 * After it the month takes no booking. Closed by the owner, by hand (decided
 * on 29.11.2026), and only a month that is over; it does not open again.
 */
export const journalPeriods = pgTable(
  'journal_periods',
  {
    id: primaryId<'journal-period'>(),
    ...tenantColumn,
    year: integer('year').notNull(),
    month: integer('month').notNull(),
    lockedBy: text('locked_by'),
    lockedAt: timestamp('locked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    uniqueIndex('journal_periods_month').on(table.tenantId, table.year, table.month),
    check('journal_periods_month_known', sql`${table.month} between 1 and 12`),
  ],
)
