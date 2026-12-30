import { primaryId, reference, tenantIsolation } from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import {
  type IncomingDiscount,
  incomingInvoiceLimits,
  incomingInvoiceStates,
  incomingTaxes,
  type InvoiceParticular,
} from '@opengewerk/domain/incoming-invoice'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { jobs } from './jobs.js'
import { journalEntries } from './journal.js'
import { receivedInvoices } from './received-invoices.js'
import { suppliers } from './stock.js'

const oneOf = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '))

/**
 * An invoice a supplier wrote (#338): whose it is, what it asks for and where
 * it stands. Its values come from an e-invoice (`received_invoice_id`, #337)
 * or from a paper somebody typed in, with the scan as a file.
 *
 * It may be changed while it waits. Approved, it is booked in the same
 * transaction (`journal_entry_id`, and `own_tax_entry_id` and
 * `service_tax_entry_id` where a tax it owes itself arises on another day), and
 * from then on nothing of it changes but that it is cancelled, which reverses
 * the bookings; turned down, it stays as a
 * record of that. A trigger holds this for whoever owns the table as well, and
 * nothing is ever removed: an invoice is kept for eight years (section 14b
 * UStG).
 */
export const incomingInvoices = pgTable(
  'incoming_invoices',
  {
    id: primaryId<'incoming-invoice'>(),
    ...tenantColumn,
    supplierId: reference<'supplier'>('supplier_id').notNull(),
    receivedInvoiceId: reference<'received-invoice'>('received_invoice_id'),
    /** The scan of a paper; an e-invoice has its original in `received_invoices`. */
    fileSha256: text('file_sha256'),
    fileName: text('file_name'),
    number: text('number').notNull(),
    /** The number written one way, so that the same invoice is found a second time. */
    numberKey: text('number_key').notNull(),
    creditNote: boolean('credit_note').notNull(),
    issuedOn: date('issued_on').notNull(),
    suppliedOn: date('supplied_on'),
    receivedOn: date('received_on').notNull(),
    dueOn: date('due_on'),
    discounts: jsonb('discounts').$type<readonly IncomingDiscount[]>().notNull(),
    /** What section 14 (4) UStG asks for and the invoice shows. */
    particulars: text('particulars').array().$type<InvoiceParticular[]>().notNull(),
    netCents: bigint('net_cents', { mode: 'number' }).notNull(),
    taxCents: bigint('tax_cents', { mode: 'number' }).notNull(),
    grossCents: bigint('gross_cents', { mode: 'number' }).notNull(),
    state: text('state', { enum: incomingInvoiceStates }).notNull().default('entered'),
    /** Why it was turned down or cancelled. */
    reason: text('reason'),
    journalEntryId: uuid('journal_entry_id'),
    /**
     * The booking of the tax the business owes itself for goods from the EU and
     * for building work, where its day is not the one of the invoice.
     */
    ownTaxEntryId: uuid('own_tax_entry_id'),
    /** The same for a service from the EU, whose day is told by another rule (#1349). */
    serviceTaxEntryId: uuid('service_tax_entry_id'),
    /** Counted up with every change, so that a form open for long is found out. */
    version: integer('version').notNull().default(1),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: text('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('incoming_invoices_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
      name: 'incoming_invoices_supplier_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.receivedInvoiceId],
      foreignColumns: [receivedInvoices.tenantId, receivedInvoices.id],
      name: 'incoming_invoices_received_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.fileSha256],
      foreignColumns: [files.tenantId, files.sha256],
      name: 'incoming_invoices_file_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.journalEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'incoming_invoices_booking_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.ownTaxEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'incoming_invoices_own_tax_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.serviceTaxEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'incoming_invoices_service_tax_in_tenant',
    }).onDelete('restrict'),
    unique('incoming_invoices_booking').on(table.tenantId, table.journalEntryId),
    unique('incoming_invoices_own_tax_booking').on(table.tenantId, table.ownTaxEntryId),
    unique('incoming_invoices_service_tax_booking').on(table.tenantId, table.serviceTaxEntryId),
    // The same invoice once, as long as it counts: turned down or cancelled, it
    // may come again.
    uniqueIndex('incoming_invoices_once')
      .on(table.tenantId, table.supplierId, table.numberKey, table.creditNote)
      .where(sql`${table.state} in ('entered', 'approved')`),
    uniqueIndex('incoming_invoices_once_per_file')
      .on(table.tenantId, table.receivedInvoiceId)
      .where(
        sql`${table.receivedInvoiceId} is not null and ${table.state} in ('entered', 'approved')`,
      ),
    index('incoming_invoices_state_idx').on(table.tenantId, table.state, table.dueOn),
    check(
      'incoming_invoices_state_known',
      sql`${table.state} in (${oneOf(incomingInvoiceStates)})`,
    ),
    check(
      'incoming_invoices_number_given',
      sql`char_length(btrim(${table.number})) between 1 and ${sql.raw(String(incomingInvoiceLimits.number))}`,
    ),
    check(
      'incoming_invoices_amounts',
      sql`${table.netCents} >= 0 and ${table.taxCents} >= 0 and ${table.grossCents} > 0 and ${table.grossCents} = ${table.netCents} + ${table.taxCents}`,
    ),
    check('incoming_invoices_came_after', sql`${table.receivedOn} >= ${table.issuedOn}`),
    check(
      'incoming_invoices_file_named',
      sql`(${table.fileSha256} is null) = (${table.fileName} is null)`,
    ),
    check(
      'incoming_invoices_booked_when_approved',
      sql`(${table.state} in ('approved', 'cancelled')) = (${table.journalEntryId} is not null)`,
    ),
    check(
      'incoming_invoices_own_tax_beside_booking',
      sql`${table.ownTaxEntryId} is null or ${table.journalEntryId} is not null`,
    ),
    check(
      'incoming_invoices_service_tax_beside_booking',
      sql`${table.serviceTaxEntryId} is null or ${table.journalEntryId} is not null`,
    ),
    check(
      'incoming_invoices_reason_given',
      sql`${table.state} not in ('rejected', 'cancelled') or coalesce(char_length(btrim(${table.reason})), 0) between 1 and 500`,
    ),
  ],
)

/** A part of an incoming invoice: an account, a tax and the job it belongs to (#338). */
export const incomingInvoicePositions = pgTable(
  'incoming_invoice_positions',
  {
    id: primaryId<'incoming-invoice-position'>(),
    ...tenantColumn,
    invoiceId: reference<'incoming-invoice'>('invoice_id').notNull(),
    position: integer('position').notNull(),
    account: text('account').notNull(),
    tax: text('tax', { enum: incomingTaxes }).notNull(),
    netCents: bigint('net_cents', { mode: 'number' }).notNull(),
    taxCents: bigint('tax_cents', { mode: 'number' }).notNull(),
    jobId: reference<'job'>('job_id'),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [incomingInvoices.tenantId, incomingInvoices.id],
      name: 'incoming_invoice_positions_invoice_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.jobId],
      foreignColumns: [jobs.tenantId, jobs.id],
      name: 'incoming_invoice_positions_job_in_tenant',
    }).onDelete('restrict'),
    unique('incoming_invoice_positions_place').on(table.tenantId, table.invoiceId, table.position),
    index('incoming_invoice_positions_job_idx').on(table.tenantId, table.jobId),
    check('incoming_invoice_positions_tax_known', sql`${table.tax} in (${oneOf(incomingTaxes)})`),
    check('incoming_invoice_positions_account_shaped', sql`${table.account} ~ '^[0-9]{4}$'`),
    check(
      'incoming_invoice_positions_amounts',
      sql`(${table.tax} = 'import' and ${table.netCents} = 0 and ${table.taxCents} > 0) or (${table.tax} <> 'import' and ${table.netCents} > 0 and ${table.taxCents} >= 0 and (${table.tax} in ('standard', 'reduced') or ${table.taxCents} = 0))`,
    ),
  ],
)

/**
 * The payment of an approved invoice (#338), with the cash discount taken:
 * out of the bank, or out of the cash where a line of the cash book names it
 * (#1324). Written once and booked with it; a wrong one is cancelled as
 * a whole, which reverses the booking.
 */
export const incomingPayments = pgTable(
  'incoming_payments',
  {
    id: primaryId<'incoming-payment'>(),
    ...tenantColumn,
    invoiceId: reference<'incoming-invoice'>('invoice_id').notNull(),
    paidOn: date('paid_on').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull(),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: text('cancelled_by'),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [incomingInvoices.tenantId, incomingInvoices.id],
      name: 'incoming_payments_invoice_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.journalEntryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
      name: 'incoming_payments_booking_in_tenant',
    }).onDelete('restrict'),
    unique('incoming_payments_tenant_id_key').on(table.tenantId, table.id),
    unique('incoming_payments_booking').on(table.tenantId, table.journalEntryId),
    index('incoming_payments_invoice_idx').on(table.tenantId, table.invoiceId),
    check(
      'incoming_payments_amounts',
      sql`${table.amountCents} > 0 and ${table.discountCents} >= 0`,
    ),
  ],
)
