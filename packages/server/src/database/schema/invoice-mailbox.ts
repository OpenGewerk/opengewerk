import { primaryId, reference, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

import { receivedInvoices } from './received-invoices.js'

/**
 * The mailbox a business has its invoices sent to (#339), one per business,
 * and up to which mail it is read. The password is sealed in `secrets` and
 * only its moment is here, where the change log sees it.
 *
 * Changed when a mail was taken in or something went wrong, not every time
 * somebody looks: each change is a line in the log.
 */
export const invoiceMailboxes = pgTable(
  'invoice_mailboxes',
  {
    id: primaryId<'invoice-mailbox'>(),
    ...tenantColumn,
    host: text('host').notNull(),
    port: integer('port').notNull(),
    security: text('security', { enum: ['tls', 'starttls'] }).notNull(),
    username: text('username').notNull(),
    folder: text('folder').notNull(),
    passwordSetAt: timestamp('password_set_at', { withTimezone: true }),
    /** Which numbering `last_uid` belongs to, as the server names it; null until the folder was opened once. */
    uidValidity: text('uid_validity'),
    /** The last mail that was looked at. */
    lastUid: bigint('last_uid', { mode: 'number' }).notNull().default(0),
    /**
     * The last mail that was there already when the server numbered its mails
     * anew (#1502): up to it, one that was dealt with before is passed over.
     */
    againTo: bigint('again_to', { mode: 'number' }).notNull().default(0),
    /** What went wrong the last time, or null. */
    problem: text('problem'),
    /**
     * Whether it is left alone until somebody looks at the settings: a login
     * refused every five minutes locks the mailbox at many a provider.
     */
    stopped: boolean('stopped').notNull().default(false),
    /** One more with every save: a pass that began before it writes nothing any more. */
    revision: integer('revision').notNull().default(1),
    ...timestamps,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('invoice_mailboxes_once').on(table.tenantId),
    check('invoice_mailboxes_security', sql`${table.security} in ('tls', 'starttls')`),
  ],
)

/**
 * What came with a mail and waits for somebody (#339): a PDF that is no
 * e-invoice and has to be entered by hand, or a file that was not kept, with
 * the reason. A row goes once it is entered or put away, and with it a file
 * nobody else names.
 */
export const mailboxFiles = pgTable(
  'mailbox_files',
  {
    id: primaryId<'mailbox-file'>(),
    ...tenantColumn,
    fileName: text('file_name').notNull(),
    /** The kept file; null where `problem` says why there is none. */
    fileSha256: text('file_sha256'),
    problem: text('problem'),
    sender: text('sender'),
    subject: text('subject'),
    receivedOn: date('received_on').notNull(),
    /** The e-invoice that came with the same mail, which this may be a paper to. */
    receivedInvoiceId: reference<'received-invoice'>('received_invoice_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('mailbox_files_one_file').on(table.tenantId, table.fileSha256),
    foreignKey({
      columns: [table.tenantId, table.fileSha256],
      foreignColumns: [files.tenantId, files.sha256],
      name: 'mailbox_files_file_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.receivedInvoiceId],
      foreignColumns: [receivedInvoices.tenantId, receivedInvoices.id],
      name: 'mailbox_files_invoice_in_tenant',
    }).onDelete('restrict'),
    check(
      'mailbox_files_kept_or_told',
      sql`(${table.fileSha256} is null) <> (${table.problem} is null)`,
    ),
  ],
)

/**
 * The mails something was taken from or told of (#1502), by a checksum and
 * nothing that says whose they were. Read again after the server numbered its
 * mails anew, none of them is told twice, and what was put away stays away.
 * Once no mail of that age is read again, they go with the next one something
 * is taken from.
 */
export const mailboxMails = pgTable(
  'mailbox_mails',
  {
    id: primaryId<'mailbox-mail'>(),
    ...tenantColumn,
    mailChecksum: text('mail_checksum').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('mailbox_mails_once').on(table.tenantId, table.mailChecksum),
  ],
)
