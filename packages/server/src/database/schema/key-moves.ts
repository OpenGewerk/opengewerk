import { writtenByTriggerOnly } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { bigint, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

/**
 * Every move of a key that ties a row to a customer, a site, a job, a
 * document or an installation (opengewerk#1215): which row, which field, the
 * key before and after, and when. Written by the trigger `record_key_moves`
 * on the tables whose rows move, as its definer, whichever role moved the
 * row; the application only reads it (`writtenByTriggerOnly`).
 *
 * It holds keys and times and no name, and it outlives the deletion of a
 * customer or a site: the change log blacks out every value of what a
 * deletion touches (ADR 0013), the moves of its keys with them, and a later
 * deletion still has to find what was the one it deletes when a mail about
 * it was written (decided by Moritz on 07.12.2026). `sequence` orders the
 * moves as they were written. It goes to no device.
 */
export const keyMoves = pgTable(
  'key_moves',
  {
    sequence: bigint('sequence', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    ...tenantColumn,
    tableName: text('table_name').notNull(),
    recordId: uuid('record_id').notNull(),
    field: text('field').notNull(),
    oldValue: uuid('old_value'),
    newValue: uuid('new_value'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Written by the trigger alone, as its definer; the application reads
    // the moves of its own tenant and writes none.
    ...writtenByTriggerOnly(table.tenantId),
    index('key_moves_record_idx').on(table.tenantId, table.tableName, table.recordId, table.field),
  ],
)
