import { documentFilePurposes, type StoredDocumentContent } from '@opengewerk/domain'
import {
  primaryId,
  readableByTheOwner,
  reference,
  tenantIsolation,
} from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { documents } from './documents.js'

export const documentFilePurpose = pgEnum('document_file_purpose', documentFilePurposes)

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

/**
 * What a document said on the day it was issued, written in the same
 * transaction that hands out its number.
 *
 * The reason is in `DocumentContent`: a document draws on the customer and
 * the letterhead, both of which change afterwards, and printed a year later
 * from the live rows it would show an address the customer did not have when
 * the invoice went out. This row is what gets printed instead, every time.
 *
 * Written once. The application may insert and read, and since the grant is
 * only half of it, a trigger refuses a change or a deletion from any role at
 * all. An update would never be legitimate here, not even a correction: that
 * is what a cancellation is for.
 */
export const documentSnapshots = pgTable(
  'document_snapshots',
  {
    id: primaryId<'document-snapshot'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id').notNull(),
    // Any shape a snapshot was ever written in. `currentContent` reads an older
    // one in the shape of today; the row itself is never rewritten.
    content: jsonb('content').$type<StoredDocumentContent>().notNull(),
    createdAt,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    // `file_named_by_a_value` runs as the owner, from the trigger that takes the
    // certificate of a qualification, and asks the content written here whether
    // its logo is the file; without the reading half it would find no row and
    // take the logo of a document (migration 0139).
    readableByTheOwner(),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'document_snapshots_document_in_tenant',
    }).onDelete('restrict'),
    // One per document. A second issuing is refused long before this, by the
    // status; the index is the lock behind the lock.
    uniqueIndex('document_snapshots_document').on(table.documentId),
    // Whether the content written names a file as its logo, asked for every
    // file a deletion takes, while the chain of the log of the tenant is
    // locked (`application_file_named_by_a_value`, opengewerk#911): without
    // it, every such question read every document of the tenant.
    index('document_snapshots_logo').on(
      table.tenantId,
      sql`(${table.content} #>> '{issuer,logo,sha256}')`,
    ),
    // And as its letter paper (#1411), asked in the same breath.
    index('document_snapshots_paper').on(
      table.tenantId,
      sql`(${table.content} #>> '{issuer,paper,sha256}')`,
    ),
  ],
)

/**
 * The files an issued document is made of, one per purpose.
 *
 * Written by the first request for the PDF, not at issuing. That keeps the
 * renderer out of the one transaction that must not fail for an operational
 * reason: a business whose renderer is down can still issue an invoice, and
 * the PDF follows as soon as the service is back. Which bytes it will contain
 * is fixed either way, because they come from the snapshot above.
 *
 * Insert and read only, like the snapshot, and with the same trigger. The
 * unique index is what makes two simultaneous first requests harmless: one
 * of them writes the row, the other finds it and returns the same file.
 */
export const documentFiles = pgTable(
  'document_files',
  {
    id: primaryId<'document-file'>(),
    ...tenantColumn,
    documentId: reference<'document'>('document_id').notNull(),
    purpose: documentFilePurpose('purpose').notNull(),
    fileId: reference<'file'>('file_id').notNull(),
    createdAt,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.documentId],
      foreignColumns: [documents.tenantId, documents.id],
      name: 'document_files_document_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.fileId],
      foreignColumns: [files.tenantId, files.id],
      name: 'document_files_file_in_tenant',
    }).onDelete('restrict'),
    uniqueIndex('document_files_purpose').on(table.documentId, table.purpose),
  ],
)
