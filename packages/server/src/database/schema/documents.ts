import {
  documentKinds,
  documentStatuses,
  documentTextLimits,
  type DocumentTotals,
  type PaymentTermContent,
  type PaymentTermContentV16,
  largestCashDiscountHundredths,
  longestFormValues,
  longestPaymentTermDays,
  type RecurringTakenOver,
  taxTreatments,
} from '@opengewerk/domain'
import {
  primaryId,
  reference,
  syncColumns,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { sql } from 'drizzle-orm'

import { customers } from './customers.js'
import { installations } from './installations.js'
import { jobs } from './jobs.js'
import { maintenanceContracts } from './maintenance-contracts.js'
import { sites } from './sites.js'
import { stores } from './stock.js'

export const documentKind = pgEnum('document_kind', documentKinds)
export const documentStatus = pgEnum('document_status', documentStatuses)
export const taxTreatment = pgEnum('tax_treatment', taxTreatments)

/**
 * A document. The predecessor reference carries the chain of section 1.4:
 * quote, order confirmation, delivery note, invoice. Walking it is how the
 * quantity comparison works later, instead of guessing from dates.
 *
 * The number stays empty while the document is a draft. It is assigned when
 * the document is issued, server side and gap free, and three things hold that
 * together: `assignDocumentNumber()` takes the counter under a row lock, the
 * trigger `documents_stay_fixed` refuses every later change to an issued
 * document, and the partial unique index below catches a number that somehow
 * got in by another way.
 */
export const documents = pgTable(
  'documents',
  {
    id: primaryId<'document'>(),
    ...tenantColumn,
    customerId: reference<'customer'>('customer_id').notNull(),
    jobId: reference<'job'>('job_id'),
    siteId: reference<'site'>('site_id'),
    installationId: reference<'installation'>('installation_id'),
    predecessorDocumentId: reference<'document'>('predecessor_document_id'),
    kind: documentKind('kind').notNull(),
    status: documentStatus('status').notNull().default('draft'),
    number: text('number'),
    documentDate: date('document_date').notNull(),
    /**
     * When the work was done, section 14 (4) number 6 UStG. A period, with
     * the end left empty for a single day. The check below keeps an end
     * without a start and an end before the start out, because either one
     * printed on an invoice states a time of service that cannot be true.
     */
    serviceFrom: date('service_from'),
    serviceUntil: date('service_until'),
    /**
     * The day of the supply apart from the period (#1037): on a recurring
     * invoice of a contract whose flat price pays for its maintenances, the
     * day of the maintenance the period pays for, and on its cancellation the
     * same. Written by the server alone and reserved in the sync.
     */
    supplyOn: date('supply_on'),
    /**
     * What a recurring invoice took from its contract and its customer
     * (#1037): the flat price of its one flat line and how it is taxed. Its
     * draft hears of a change only for a value it still holds as it took it.
     * Written by the server alone and reserved in the sync; null on every
     * other document and on one laid out before.
     */
    takenOver: jsonb('taken_over').$type<RecurringTakenOver>(),
    // The maintenance contract a recurring invoice bills a period of (#295), one
    // per contract and start of a period; written by the deadline engine.
    maintenanceContractId: reference<'maintenance-contract'>('maintenance_contract_id'),
    // The recurring invoice an invoice bills again what a Rechnungskorrektur
    // took back of after the end of its contract, once that end moved later
    // (#1239). Written by the server alone, reserved in the sync.
    rebilledInvoiceId: reference<'document'>('rebilled_invoice_id'),
    // Whether the line of the emergency surcharge follows the call of the job
    // (#1097): set on the invoice out of a report and on a collective
    // invoice, taken away when the office or a device changes or removes the
    // line by hand or puts a surcharge of its own on the draft. Written by the
    // server alone, reserved in the sync.
    followsCall: boolean('follows_call').notNull().default(false),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    /**
     * The account that issued it, written by the route with `issued_at` and
     * reserved in the sync (#249). No foreign key: an issued document is fixed,
     * and a key that emptied the column when somebody leaves the business
     * would be refused by the trigger that keeps it so. Null for a draft and
     * for every document issued before the column.
     */
    issuedBy: text('issued_by'),
    /**
     * The totals the document froze when it was issued (#1035), copied from
     * its snapshot by the trigger `document_snapshots_give_their_totals`, so
     * that a device shows them without a connection instead of working them
     * out again by the rules of a later version. Null for a draft and a signed
     * report. Reserved in the sync; `document_stays_fixed` lets it be set to
     * what the snapshot holds and nothing else.
     */
    issuedTotals: jsonb('issued_totals').$type<DocumentTotals>(),
    /**
     * The payment term the document froze when it was issued, with its cash
     * discount (#329), copied from its snapshot by the same trigger as the
     * totals: the head of an issued document shows what it went out with,
     * not what its customer has today. Null for a draft and for a kind that
     * states no term. Reserved in the sync like the totals.
     */
    issuedPaymentTerm: jsonb('issued_payment_term').$type<
      PaymentTermContentV16 | PaymentTermContent
    >(),
    /**
     * The account that made it (#786), written by the server and reserved in
     * the sync: whoever made a draft may delete it. No foreign key, for the
     * same reason as `issued_by`. Null for a document made before the column
     * that the change log did not name either.
     */
    createdBy: text('created_by'),
    /** Where the material of a report comes from (#298), booked out when it is signed. */
    storeId: reference<'store'>('store_id'),
    subject: text('subject'),
    /** The paragraphs above and below the lines, free text as it is printed. */
    introText: text('intro_text'),
    closingText: text('closing_text'),
    /**
     * How this document is taxed, written when it is created and frozen when
     * it is issued. Not worked out on reading: the customer flag and the
     * tenant parameter it follows from both change, and an invoice issued
     * under section 19 has to go on saying so afterwards.
     */
    taxTreatment: taxTreatment('tax_treatment').notNull().default('standard'),
    /**
     * The payment term of this one document in days, when it is not the
     * business's setting. Null means the setting of the document's date
     * applies, which is the common case. The check holds the range
     * `paymentTermProblem` allows for every way in that is not a route or the
     * sync; both of those refuse a wrong value first, with the sentence.
     */
    paymentTermDays: integer('payment_term_days'),
    /**
     * The cash discount of this one document (#329), in hundredths of a
     * percent and days, when it is not its customer's. Both null means the
     * customer's applies; both zero that the document offers none although
     * the customer has one. The check holds what `cashDiscountProblem` allows.
     */
    cashDiscountHundredths: integer('cash_discount_hundredths'),
    cashDiscountDays: integer('cash_discount_days'),
    /**
     * The fields the business gives its reports (#78): the version of its
     * definition the report was started with, and the values as JSON text.
     * Text and not `jsonb` for the same reason as the values of a protocol:
     * the sync compares a field by the text a device saw in it. The sync asks
     * the values of the definition before they land; the checks hold the
     * bounds for every other way in.
     */
    fieldsVersion: integer('fields_version'),
    fieldValues: text('field_values'),
    ...timestamps,
    ...syncColumns,
  },
  // Typed, because the stock names a line of a document, and a document its store in turn.
  (table): PgTableExtraConfigValue[] => [
    tenantIsolation(table.tenantId),
    unique('documents_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.maintenanceContractId],
      foreignColumns: [maintenanceContracts.tenantId, maintenanceContracts.id],
      name: 'documents_maintenance_contract_in_tenant',
    }).onDelete('restrict'),
    // One invoice per contract and period, but a cancelled one does not
    // count: the office lays the period out again after a cancellation
    // (#1037).
    uniqueIndex('documents_maintenance_period_key')
      .on(table.maintenanceContractId, table.serviceFrom)
      .where(sql`${table.status} <> 'cancelled'`),
    check(
      'documents_maintenance_period',
      sql`${table.maintenanceContractId} is null or (${table.kind} = 'recurring_invoice' and ${table.serviceFrom} is not null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.rebilledInvoiceId],
      foreignColumns: [table.tenantId, table.id],
      name: 'documents_rebilled_invoice_in_tenant',
    }).onDelete('restrict'),
    index('documents_rebilled_invoice_idx')
      .on(table.rebilledInvoiceId)
      .where(sql`${table.rebilledInvoiceId} is not null`),
    // Only an invoice bills a period again (#1239).
    check(
      'documents_rebilled_by_an_invoice',
      sql`${table.rebilledInvoiceId} is null or ${table.kind} = 'final_invoice'`,
    ),
    foreignKey({
      columns: [table.tenantId, table.storeId],
      foreignColumns: [stores.tenantId, stores.id],
      name: 'documents_store_in_tenant',
    }),
    // Only a report (#298) and a delivery note (#299) take material out of a store.
    check(
      'documents_store_of_a_report',
      sql`${table.storeId} is null or ${table.kind} in ('time_and_material_report', 'delivery_note')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.customerId],
      foreignColumns: [customers.tenantId, customers.id],
      name: 'documents_customer_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.jobId],
      foreignColumns: [jobs.tenantId, jobs.id],
      name: 'documents_job_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.siteId],
      foreignColumns: [sites.tenantId, sites.id],
      name: 'documents_site_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.installationId],
      foreignColumns: [installations.tenantId, installations.id],
      name: 'documents_installation_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.predecessorDocumentId],
      foreignColumns: [table.tenantId, table.id],
      name: 'documents_predecessor_in_tenant',
    }).onDelete('restrict'),
    index('documents_customer_idx').on(table.tenantId, table.customerId),
    index('documents_job_idx').on(table.tenantId, table.jobId),
    index('documents_predecessor_idx').on(table.predecessorDocumentId),
    // The second lock on the numbering. The counter hands out each value once,
    // and this makes sure of it even if somebody ever writes a number by hand
    // or a counter is reset. Partial, because drafts carry no number and would
    // otherwise all collide on null.
    uniqueIndex('documents_number_unique')
      .on(table.tenantId, table.number)
      .where(sql`${table.number} is not null`),
    // A chain does not branch (#129): a document has at most one successor
    // that continues it, and the next is made out of the last link. A deleted
    // draft, a cancelled invoice and the two corrections do not count, as in
    // `continuesChain` in `domain`, which the route asks before it gets here.
    // The cancellation of a reminder (#1261) is left out there and counts
    // here, on purpose: a reminder has no successor in a chain, and the index
    // holds it to one cancellation.
    uniqueIndex('documents_one_successor')
      .on(table.tenantId, table.predecessorDocumentId)
      .where(
        sql`${table.predecessorDocumentId} is not null
          and ${table.deletedAt} is null
          and ${table.status} <> 'cancelled'
          and ${table.kind} not in ('cancellation_invoice', 'credit_note')`,
      ),
    check(
      'documents_service_period',
      sql`${table.serviceUntil} is null
        or (${table.serviceFrom} is not null and ${table.serviceUntil} >= ${table.serviceFrom})`,
    ),
    check(
      'documents_payment_term_days',
      sql`${table.paymentTermDays} is null
        or ${table.paymentTermDays} between 0 and ${sql.raw(String(longestPaymentTermDays))}`,
    ),
    check(
      'documents_cash_discount',
      // Both or neither, as at the customer.
      sql`(${table.cashDiscountHundredths} is null) = (${table.cashDiscountDays} is null)
        and (${table.cashDiscountHundredths} is null
          or (${table.cashDiscountHundredths} = 0 and ${table.cashDiscountDays} = 0)
          or (${table.cashDiscountHundredths} between 1 and ${sql.raw(String(largestCashDiscountHundredths))}
            and ${table.cashDiscountDays} between 1 and ${sql.raw(String(longestPaymentTermDays))}))`,
    ),
    check(
      'documents_field_values',
      sql`${table.fieldValues} is null
        or (${table.fieldsVersion} > 0
          and char_length(${table.fieldValues}) <= ${sql.raw(String(longestFormValues))})`,
    ),
    // Only what has been issued has frozen totals (#1035).
    check(
      'documents_issued_totals',
      sql`${table.issuedTotals} is null or ${table.status} in ('issued', 'cancelled')`,
    ),
    check(
      'documents_issued_payment_term',
      sql`${table.issuedPaymentTerm} is null or ${table.status} in ('issued', 'cancelled')`,
    ),
    // The day of a maintenance is for a recurring invoice and its cancellation (#1037).
    check(
      'documents_supply_on',
      sql`${table.supplyOn} is null or ${table.kind} in ('recurring_invoice', 'cancellation_invoice')`,
    ),
    check(
      'documents_taken_over',
      sql`${table.takenOver} is null or ${table.kind} = 'recurring_invoice'`,
    ),
    // `documentTextLimits`, asked by the routes and the sync before.
    check(
      'documents_texts_fit',
      sql`coalesce(char_length(${table.subject}), 0) <= ${sql.raw(String(documentTextLimits.subject))}
        and coalesce(char_length(${table.introText}), 0) <= ${sql.raw(String(documentTextLimits.introText))}
        and coalesce(char_length(${table.closingText}), 0) <= ${sql.raw(String(documentTextLimits.closingText))}`,
    ),
  ],
)
