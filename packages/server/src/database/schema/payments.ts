import { primaryId, reference, tenantIsolation } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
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
} from 'drizzle-orm/pg-core'

import { customers } from './customers.js'
import { documents } from './documents.js'

/**
 * Money a customer paid (#189, #327), as the office records it: an amount,
 * the day it came in and the account it came in on. Where it went is in
 * `payment_allocations`; what no allocation takes is the customer's credit
 * (decided by Moritz on 30.11.2026), set off against a later invoice or paid
 * back.
 *
 * A payment that is booked is never removed: a payment recorded by mistake is
 * reversed, with `reversed_on` and a reversal of each of its bookings, and
 * the row stays. `journal` says whether it books: `booked` from the start,
 * `outside` when it was recorded before the business kept a journal, and
 * `pending` for a payment recorded before #327 that a run at the start of
 * the server books.
 *
 * On the server only, like the documents' snapshots: a payment is recorded in
 * the office with a connection, and nothing on site reads it. When the bank is
 * matched (#333), the matching records payments here as well. On the cash
 * account or in transit, a payment comes from the cash book (#336) and is
 * reversed there, with its line.
 *
 * Reversed in the cash book after a refund of its credit (#1318, decided by
 * Moritz on 17.12.2026), the refund stays: the money left the bank.
 * `refunds_kept` says so, and what was paid back is then a claim on the
 * customer, until a credit of his is set off against it.
 */
export const payments = pgTable(
  'payments',
  {
    id: primaryId<'payment'>(),
    ...tenantColumn,
    customerId: reference<'customer'>('customer_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    receivedOn: date('received_on').notNull(),
    account: text('account').notNull().default('bank'),
    journal: text('journal').notNull().default('booked'),
    reversedOn: date('reversed_on'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    refundsKept: boolean('refunds_kept').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payments_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'payments_customer_in_tenant',
    }).onDelete('restrict'),
    check('payments_amount_positive', sql`${table.amountCents} > 0`),
    check('payments_account_known', sql`${table.account} in ('bank', 'cash', 'transit')`),
    check('payments_journal_known', sql`${table.journal} in ('booked', 'outside', 'pending')`),
    check(
      'payments_reversed_together',
      sql`(${table.reversedOn} is null) = (${table.reversedAt} is null)`,
    ),
    check(
      'payments_refunds_kept_reversed',
      sql`not ${table.refundsKept} or ${table.reversedAt} is not null`,
    ),
    index('payments_customer_idx').on(table.tenantId, table.customerId),
  ],
)

/**
 * Where a payment went (#327): an amount of it on an invoice, or paid back to
 * the customer from its credit. One payment may pay several invoices, and an
 * invoice may be paid by several payments.
 *
 * `allocated_on` is the day it takes effect: the day the money came in when
 * it is spread with the payment, the day of the setting off when a credit is
 * set against an invoice later, the day of the transfer for a refund. `split`
 * is the part of the invoice this amount pays, net and tax by rate, worked out
 * so that the parts of one invoice add up to what it billed once it is paid;
 * its booking, the EÜR and the VAT return under cash accounting go by it.
 * Empty for a refund, and for a payment from before #327 until the server
 * has worked it out once (migration 0167).
 *
 * Never changed and never removed on its own: it goes with its payment, which
 * is reversed as a whole.
 *
 * A `release` (#330) gives back to its payment what a Rechnungskorrektur took
 * off an invoice the payment had paid: it names the invoice and the
 * correction, and the part of the invoice it stands for in `split`, net and
 * tax by rate. What it gives back is the customer's credit again, as an
 * overpayment is (#327). It counts against what the payment paid on the
 * invoice, never for it.
 *
 * A `reshare` (#1236) moves what a payment paid on an invoice between its
 * rates after a Rechnungskorrektur changed what the invoice asks for at each:
 * no money, an amount of nought, and in `split` the difference by rate, net
 * and tax, which adds up to nought gross. It names the invoice and the
 * correction like a release.
 */
export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    id: primaryId<'payment-allocation'>(),
    ...tenantColumn,
    paymentId: reference<'payment'>('payment_id').notNull(),
    kind: text('kind').notNull(),
    documentId: reference<'document'>('document_id'),
    amountCents: integer('amount_cents').notNull(),
    allocatedOn: date('allocated_on').notNull(),
    split: jsonb('split'),
    /**
     * The cash discount granted with this allocation (#329): what the
     * customer was allowed to keep because the payment came within the
     * discount's days, and the part of the invoice it stands for, net and tax
     * by rate. Zero and empty where none was granted. It settles the invoice
     * together with the amount, and goes with the payment when that is
     * reversed.
     */
    discountCents: integer('discount_cents').notNull().default(0),
    discountSplit: jsonb('discount_split'),
    /** The Rechnungskorrektur a release gives back for (#330) or a reshare follows (#1236). Empty for every other kind. */
    correctionId: reference<'document'>('correction_id'),
    /**
     * Of a refund or a setting off out of a credit: the part of releases it
     * gives back (#330), net and tax by rate. Under cash accounting the tax of
     * a part paid comes off only with the money (section 17 (1) UStG), by this
     * part. Empty where it gives back none.
     */
    returnedSplit: jsonb('returned_split'),
    /** Of a claim (#1318): the reversed payment whose refund the credit covers. Empty for every other kind. */
    claimPaymentId: reference<'payment'>('claim_payment_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('payment_allocations_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: 'payment_allocations_payment_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'payment_allocations_document_in_tenant',
    }).onDelete('restrict'),
    check(
      'payment_allocations_amount_positive',
      sql`(${table.kind} <> 'reshare' and ${table.amountCents} > 0) or (${table.kind} = 'reshare' and ${table.amountCents} = 0)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.correctionId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'payment_allocations_correction_in_tenant',
    }).onDelete('restrict'),
    check(
      'payment_allocations_kind_known',
      sql`${table.kind} in ('invoice', 'refund', 'release', 'reshare', 'claim')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.claimPaymentId],
      foreignColumns: [payments.tenantId, payments.id],
      name: 'payment_allocations_claim_in_tenant',
    }).onDelete('restrict'),
    check(
      'payment_allocations_claim_names_payment',
      sql`(${table.kind} = 'claim') = (${table.claimPaymentId} is not null)`,
    ),
    check(
      'payment_allocations_claim_without_split',
      sql`${table.kind} <> 'claim' or ${table.split} is null`,
    ),
    check(
      'payment_allocations_invoice_names_document',
      sql`(${table.kind} in ('invoice', 'release', 'reshare')) = (${table.documentId} is not null)`,
    ),
    check(
      'payment_allocations_release_names_correction',
      sql`(${table.kind} in ('release', 'reshare')) = (${table.correctionId} is not null)`,
    ),
    check(
      'payment_allocations_release_with_split',
      sql`${table.kind} not in ('release', 'reshare') or ${table.split} is not null`,
    ),
    check(
      'payment_allocations_returned_from_credit',
      sql`${table.kind} not in ('release', 'reshare') or ${table.returnedSplit} is null`,
    ),
    check(
      'payment_allocations_refund_without_split',
      sql`${table.kind} <> 'refund' or ${table.split} is null`,
    ),
    check('payment_allocations_discount_not_negative', sql`${table.discountCents} >= 0`),
    check(
      'payment_allocations_discount_on_invoice',
      sql`${table.kind} = 'invoice' or ${table.discountCents} = 0`,
    ),
    check(
      'payment_allocations_discount_split',
      sql`(${table.discountCents} = 0) = (${table.discountSplit} is null)`,
    ),
    index('payment_allocations_payment_idx').on(table.tenantId, table.paymentId),
    index('payment_allocations_document_idx').on(table.tenantId, table.documentId),
    index('payment_allocations_claim_idx').on(table.tenantId, table.claimPaymentId),
  ],
)
