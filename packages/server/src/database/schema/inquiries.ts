import { type InquiryState, inquiryStates } from '@opengewerk/domain'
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
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

import { documents } from './documents.js'
import { incomingInvoices } from './incoming-invoices.js'
import { taxFirms } from './tax-firms.js'

/**
 * A question about a document of the books (#326): an invoice of the
 * business or one of a supplier, and never both. Asked by the tax adviser or
 * by anybody who works with the books, and answered at the document.
 */
export const inquiries = pgTable(
  'inquiries',
  {
    id: primaryId<'inquiry'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id'),
    incomingInvoiceId: reference<'incoming-invoice'>('incoming_invoice_id'),
    body: text('body').notNull(),
    state: text('state').$type<InquiryState>().notNull().default('open'),
    createdBy: text('created_by').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('inquiries_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'inquiries_about_a_document_here',
    }),
    foreignKey({
      columns: [table.tenantId, table.incomingInvoiceId],
      foreignColumns: [incomingInvoices.tenantId, incomingInvoices.id],
      name: 'inquiries_about_an_invoice_here',
    }),
    index('inquiries_document_idx').on(table.tenantId, table.documentId),
    index('inquiries_incoming_invoice_idx').on(table.tenantId, table.incomingInvoiceId),
    check(
      'inquiries_about_one',
      sql`num_nonnulls(${table.documentId}, ${table.incomingInvoiceId}) = 1`,
    ),
    check(
      'inquiries_state_known',
      sql`${table.state} in (${sql.raw(inquiryStates.map((each) => `'${each}'`).join(', '))})`,
    ),
    check('inquiries_body_fits', sql`char_length(${table.body}) between 1 and 5000`),
  ],
)

/** What was written to a question, the oldest first. Written once and never changed. */
export const inquiryAnswers = pgTable(
  'inquiry_answers',
  {
    id: primaryId<'inquiry-answer'>(),
    ...tenantColumn,
    inquiryId: reference<'inquiry'>('inquiry_id').notNull(),
    body: text('body').notNull(),
    createdBy: text('created_by').notNull(),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('inquiry_answers_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.inquiryId],
      foreignColumns: [inquiries.tenantId, inquiries.id],
      name: 'inquiry_answers_to_one_here',
    }),
    index('inquiry_answers_inquiry_idx').on(table.tenantId, table.inquiryId),
    check('inquiry_answers_body_fits', sql`char_length(${table.body}) between 1 and 5000`),
  ],
)

/**
 * What somebody from outside was shown (#326, Feature-Gliederung 4.13): who,
 * when, which answer of the server and about which record, in the fields of
 * the contract with the hub. Written with the answer and never changed. It is
 * somebody with an account here, or a connected firm (#351), which names
 * whoever of its people asked by a number of its own.
 */
export const accessLog = pgTable(
  'access_log',
  {
    id: primaryId<'access-log-entry'>(),
    ...tenantColumn,
    userId: text('user_id'),
    taxFirmId: reference<'tax-firm'>('tax_firm_id'),
    userReference: text('user_reference'),
    requestId: text('request_id'),
    scope: text('scope'),
    missingScope: text('missing_scope'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    statusCode: integer('status_code').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    index('access_log_moment_idx').on(table.tenantId, table.occurredAt, table.id),
    index('access_log_firm_idx').on(table.tenantId, table.taxFirmId, table.occurredAt, table.id),
    foreignKey({
      columns: [table.tenantId, table.taxFirmId],
      foreignColumns: [taxFirms.tenantId, taxFirms.id],
      name: 'access_log_firm_in_tenant',
    }).onDelete('restrict'),
    check('access_log_path_fits', sql`char_length(${table.path}) <= 500`),
    check('access_log_one_reader', sql`(${table.userId} is null) <> (${table.taxFirmId} is null)`),
  ],
)
