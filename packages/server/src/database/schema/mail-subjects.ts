import { tenantIsolation } from '@opengewerk/platform-server'
import { applicationRole, tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core'

/** Whom a mail can be about: a customer or a site, as a deletion erases them. */
export const mailSubjectKinds = ['customer', 'site'] as const

/**
 * Which customers and sites a mail was about when it was written
 * (opengewerk#1215): through its task, deadline, job, document, appointment
 * or early start, and whatever those hung on at that moment. Written by the
 * trigger `record_mail_subjects` in the transaction that writes the mail, from
 * the rows that transaction sees, so that a deletion finds a mail about what
 * was the deleted one's then and has moved since, and none about what came
 * to him later, whatever the times of the mail and of the move say.
 *
 * It holds keys and no name, and it outlives the deletion of a customer or a
 * site and the blacking out of the change log (ADR 0013): a later deletion
 * still finds what a mail was about. The application reads its own tenant and
 * adds rows only beside a mail of it; it changes and removes none. It goes to
 * no device.
 */
export const mailSubjects = pgTable(
  'mail_subjects',
  {
    ...tenantColumn,
    mailId: uuid('mail_id').notNull(),
    kind: text('kind', { enum: mailSubjectKinds }).notNull(),
    recordId: uuid('record_id').notNull(),
    // Recalculated by migration 0178 from the change log for a mail written
    // before it, rather than seen when the mail was written: the order of
    // such a mail and a deletion it crossed is less sure (`erasure_mails`).
    recalculated: boolean('recalculated').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.mailId, table.kind, table.recordId] }),
    check('mail_subjects_kind', sql`${table.kind} in ('customer', 'site')`),
    index('mail_subjects_record_idx').on(table.tenantId, table.kind, table.recordId),
    tenantIsolation(table.tenantId),
    // Only beside a mail of the same tenant. This stands in for a key to the
    // outbox, which would have to run over the tenant, and the outbox of the
    // foundation offers none; no mail is ever removed. A row the application
    // added itself could make a deletion empty one more of its own mails,
    // which it may empty anyway; it can take none away, without a right to
    // change or remove a row.
    pgPolicy('beside_a_mail_of_its_tenant', {
      as: 'restrictive',
      for: 'insert',
      to: applicationRole,
      withCheck: sql`exists (select 1 from mail_outbox m
        where m.tenant_id = ${table.tenantId} and m.id = ${table.mailId})`,
    }),
  ],
)
