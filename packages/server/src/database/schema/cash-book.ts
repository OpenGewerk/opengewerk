import {
  primaryId,
  reference,
  syncColumns,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import { customers } from './customers.js'
import { incomingPayments } from './incoming-invoices.js'
import { jobs } from './jobs.js'
import { journalEntries } from './journal.js'
import { payments } from './payments.js'

/**
 * A note from the site that a customer paid in cash (#336): the amount at a
 * job, who noted it and when. It books nothing. It stands in the office as
 * "Beim Monteur" until the office takes the money, which writes `taken_at`;
 * until then its author may remove it, and after that nobody may change it.
 * A reversal of the line that took it gives it back, empty again.
 *
 * `created_by` is written by a trigger from the request, like the author of a
 * note at a job. `received_at` is the device's, the moment the money was
 * noted, which can be hours before the device had a network again.
 */
export const cashNotes = pgTable(
  'cash_notes',
  {
    id: primaryId<'cash-note'>(),
    ...tenantColumn,
    jobId: reference<'job'>('job_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    createdBy: text('created_by'),
    takenAt: timestamp('taken_at', { withTimezone: true }),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('cash_notes_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.jobId],
      foreignColumns: [jobs.tenantId, jobs.id],
      name: 'cash_notes_job_in_tenant',
    }).onDelete('restrict'),
    check('cash_notes_amount_positive', sql`${table.amountCents} > 0`),
    index('cash_notes_job_idx').on(table.tenantId, table.jobId),
  ],
)

/**
 * The cash book (#336): every movement of cash, numbered from 1 per business
 * without gaps, with its day and its amount, more than nothing in and less
 * than nothing out. Written once and never changed or removed: the grant
 * stops at INSERT, and a wrong line is cancelled by a `reversal` that names
 * it. Who wrote a line, a trigger writes from the request.
 *
 * An invoice paid in cash is a payment on the cash account (`payment_id`); it
 * books as that payment. Money from a technician is a payment on money in
 * transit, made when the office takes the note (`note_id`), and the line books
 * it from transit into the cash. An invoice of a supplier paid in cash
 * (#1324) books as its payment as well (`incoming_payment_id`); a credit note
 * brings money in. Every other kind books on its own.
 *
 * A line without an invoice may name the customer it is about (#1291): its
 * text is tied to nobody otherwise, and an answer under Art. 15 DSGVO would
 * not find a name in it. Its reversal is found by the line it names.
 */
export const cashEntries = pgTable(
  'cash_entries',
  {
    id: primaryId<'cash-entry'>(),
    ...tenantColumn,
    number: integer('number').notNull(),
    kind: text('kind').notNull(),
    on: date('on').notNull(),
    amountCents: integer('amount_cents').notNull(),
    text: text('text').notNull().default(''),
    tax: text('tax'),
    paymentId: reference<'payment'>('payment_id'),
    noteId: reference<'cash-note'>('note_id'),
    incomingPaymentId: reference<'incoming-payment'>('incoming_payment_id'),
    customerId: reference<'customer'>('customer_id'),
    reversesId: uuid('reverses_id'),
    /** The booking the line made on its own; null for an invoice paid in cash, which books as its payment. */
    journalEntryId: uuid('journal_entry_id'),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('cash_entries_tenant_id_key').on(table.tenantId, table.id),
    unique('cash_entries_number').on(table.tenantId, table.number),
    // A line is cancelled once.
    unique('cash_entries_reversal').on(table.tenantId, table.reversesId),
    unique('cash_entries_incoming_payment').on(table.tenantId, table.incomingPaymentId),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: 'cash_entries_payment_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.noteId],
      foreignColumns: [cashNotes.tenantId, cashNotes.id],
      name: 'cash_entries_note_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.incomingPaymentId],
      foreignColumns: [incomingPayments.tenantId, incomingPayments.id],
      name: 'cash_entries_incoming_payment_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.journalEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'cash_entries_booking_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.reversesId],
      foreignColumns: [table.tenantId, table.id],
      name: 'cash_entries_reverses_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'cash_entries_customer_in_tenant',
    }).onDelete('restrict'),
    check(
      'cash_entries_kind_known',
      sql`${table.kind} in ('invoice', 'receipt', 'contribution', 'withdrawal', 'from_bank', 'to_bank', 'handover', 'supplier', 'reversal')`,
    ),
    check('cash_entries_number_positive', sql`${table.number} > 0`),
    check('cash_entries_amount_not_nothing', sql`${table.amountCents} <> 0`),
    // Which way the money goes is the kind's; a reversal goes the other way
    // of what it cancels, and the money of a credit note comes in. Both the
    // service writes.
    check(
      'cash_entries_direction',
      sql`${table.kind} in ('supplier', 'reversal')
        or (${table.kind} in ('withdrawal', 'to_bank') and ${table.amountCents} < 0)
        or (${table.kind} in ('invoice', 'receipt', 'contribution', 'from_bank', 'handover') and ${table.amountCents} > 0)`,
    ),
    check(
      'cash_entries_tax',
      sql`(${table.kind} = 'receipt') = (${table.tax} is not null)
        and (${table.tax} is null or ${table.tax} in ('standard', 'reduced', 'small_business', 'tax_free'))`,
    ),
    check(
      'cash_entries_payment',
      sql`(${table.kind} in ('invoice', 'handover')) = (${table.paymentId} is not null)`,
    ),
    check('cash_entries_note', sql`(${table.kind} = 'handover') = (${table.noteId} is not null)`),
    check(
      'cash_entries_supplier',
      sql`(${table.kind} = 'supplier') = (${table.incomingPaymentId} is not null)`,
    ),
    check(
      'cash_entries_reverses',
      sql`(${table.kind} = 'reversal') = (${table.reversesId} is not null)`,
    ),
    check(
      'cash_entries_customer',
      sql`${table.customerId} is null or ${table.kind} in ('receipt', 'contribution', 'withdrawal')`,
    ),
    index('cash_entries_customer_idx').on(table.tenantId, table.customerId),
    index('cash_entries_on_idx').on(table.tenantId, table.on, table.number),
  ],
)
