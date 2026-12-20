import { primaryId, tenantIsolation } from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import { invoiceSyntaxes, type InvoiceFinding } from '@opengewerk/domain/received-invoice'
import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

/** How a received invoice came: the XML itself, or a PDF with the XML inside. */
export const invoiceContainers = ['xml', 'pdf'] as const

const oneOf = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '))

/**
 * An e-invoice the business received (#337), as it came: the original file by
 * its hash, when it came and who took it in, what the rules of EN 16931 found
 * on that day, and the few values a list and a search need. Everything else is
 * read from the original when somebody opens it: the file is the invoice, the
 * columns are not.
 *
 * Written once and never changed or removed: the grant stops at INSERT, and a
 * trigger keeps the row from whoever owns the table. An original has to be
 * kept as it came for eight years (section 14b UStG, GoBD Rz. 131).
 *
 * `seller_key` and `number_key` are the seller and the number written one way,
 * so that the same invoice is found again when it comes as another file.
 */
export const receivedInvoices = pgTable(
  'received_invoices',
  {
    id: primaryId<'received-invoice'>(),
    ...tenantColumn,
    fileSha256: text('file_sha256').notNull(),
    fileName: text('file_name').notNull(),
    container: text('container', { enum: invoiceContainers }).notNull(),
    syntax: text('syntax', { enum: invoiceSyntaxes }).notNull(),
    type: text('type'),
    number: text('number'),
    numberKey: text('number_key'),
    sellerName: text('seller_name'),
    sellerKey: text('seller_key'),
    issuedOn: date('issued_on'),
    dueOn: date('due_on'),
    currency: text('currency'),
    grossCents: bigint('gross_cents', { mode: 'number' }),
    payableCents: bigint('payable_cents', { mode: 'number' }),
    /** What the rules found when it came, by their number and in a sentence. */
    findings: jsonb('findings').$type<readonly InvoiceFinding[]>().notNull(),
    createdBy: text('created_by'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('received_invoices_tenant_id_key').on(table.tenantId, table.id),
    // The same file once, however often it is sent.
    unique('received_invoices_one_file').on(table.tenantId, table.fileSha256),
    foreignKey({
      columns: [table.tenantId, table.fileSha256],
      foreignColumns: [files.tenantId, files.sha256],
      name: 'received_invoices_file_in_tenant',
    }).onDelete('restrict'),
    index('received_invoices_received_idx').on(table.tenantId, table.receivedAt),
    index('received_invoices_number_idx').on(table.tenantId, table.sellerKey, table.numberKey),
    check(
      'received_invoices_container_known',
      sql`${table.container} in (${oneOf(invoiceContainers)})`,
    ),
    check('received_invoices_syntax_known', sql`${table.syntax} in (${oneOf(invoiceSyntaxes)})`),
    check('received_invoices_file_named', sql`char_length(${table.fileName}) between 1 and 255`),
    check('received_invoices_findings_list', sql`jsonb_typeof(${table.findings}) = 'array'`),
  ],
)
