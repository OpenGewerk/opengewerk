import { primaryId, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import { check, integer, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

/**
 * What only the business knows of its procedures (#346), one row per
 * business: how paper is kept, who checks what, what happens in other
 * programs and who runs the server. Null is what nobody wrote yet.
 */
export const procedureNotes = pgTable(
  'procedure_notes',
  {
    id: primaryId<'procedure-note'>(),
    ...tenantColumn,
    paper: text('paper'),
    controls: text('controls'),
    outside: text('outside'),
    operation: text('operation'),
    ...timestamps,
  },
  (table) => [tenantIsolation(table.tenantId), unique('procedure_notes_once').on(table.tenantId)],
)

/**
 * The documentation of the procedures as it was from a day on (#346), as its
 * text. A trigger refuses every change and every deletion: an audit asks how
 * things were done then, for as long as the books of that time are kept.
 */
export const procedureVersions = pgTable(
  'procedure_versions',
  {
    id: primaryId<'procedure-version'>(),
    ...tenantColumn,
    /** 1 for the first one, without gaps. */
    number: integer('number').notNull(),
    content: text('content').notNull(),
    /** The name of the business on that day, for the head of the paper. */
    business: text('business').notNull(),
    /** Which sections differ from the version before; none on the first. */
    changed: text('changed').array().notNull().$type<readonly string[]>(),
    /** The version of the application that wrote it, or null from source. */
    program: text('program'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('procedure_versions_number').on(table.tenantId, table.number),
    check('procedure_versions_number_counts', sql`${table.number} > 0`),
  ],
)
