import {
  primaryId,
  reference,
  syncColumns,
  tenantIsolation,
  timestamps,
} from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import {
  bigint,
  date,
  foreignKey,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { people } from './people.js'

/**
 * Where the time account of a person stood at the end of a day (#1329), for
 * the records before that day to go under the deletion concept without the
 * account falling: the target of a day stays agreed, and without the sickness
 * or the time recorded on it the day would count as not worked. One row a
 * person, and the account goes on from there. It holds hours and no reason.
 */
export const timeAccountCarries = pgTable(
  'time_account_carries',
  {
    id: primaryId<'time-account-carry'>(),
    ...tenantColumn,
    personId: reference<'person'>('person_id').notNull(),
    throughDay: date('through_day').notNull(),
    balanceMinutes: integer('balance_minutes').notNull(),
    /** What was worked in it, and by which account to sign in: the file may get another one, or lose it. */
    workedMinutes: integer('worked_minutes').default(0).notNull(),
    userId: text('user_id'),
    /**
     * The change number of the youngest record of time in the sum: what has a
     * higher one was saved after it and counts on top. The number is given
     * out under the counter of the business, in the order of saving, which
     * the moment a record was written is not. It stays the one of the record
     * for good, since none is ever changed (0036): a migration that writes
     * them all the same gives them new ones, and has to sum up again.
     */
    entriesUntil: bigint('entries_until', { mode: 'number' }),
    ...timestamps,
    ...syncColumns,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('time_account_carries_tenant_id_key').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.personId],
      foreignColumns: [people.tenantId, people.id],
      name: 'time_account_carries_of_somebody_here',
    }),
    uniqueIndex('time_account_carries_one_a_person').on(table.tenantId, table.personId),
  ],
)
