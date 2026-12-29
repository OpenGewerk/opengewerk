import { reference, writtenByTriggerOnly } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { pgTable, primaryKey, timestamp } from 'drizzle-orm/pg-core'

/**
 * The supplier whose deletion is under way (#1443), from the first trigger of
 * the statement that deletes it to its last: the table is empty for everybody
 * else. It is what allows the rows an import wrote to go past the log, which
 * gets the deletion with their number instead (`supplier_deletion_writing`).
 *
 * Only these two triggers write here. The application may read, and has no
 * right to say itself that a supplier is being deleted.
 */
export const supplierDeletions = pgTable(
  'supplier_deletions',
  {
    ...tenantColumn,
    supplierId: reference<'supplier'>('supplier_id').notNull(),
    beganAt: timestamp('began_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    ...writtenByTriggerOnly(table.tenantId),
    primaryKey({ columns: [table.tenantId, table.supplierId], name: 'supplier_deletions_pk' }),
  ],
)
