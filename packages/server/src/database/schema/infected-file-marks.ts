import { primaryId, tenantIsolation } from '@opengewerk/platform-server'
import { memberships, tenantColumn } from '@opengewerk/platform-server/schema'
import { date, foreignKey, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

/**
 * That a person was told of a refused file by push on a day (#1299): the mark
 * that keeps a device signed in again from ringing for a second finding the
 * same day. Neither the outbox of the mail nor that of push can be the mark:
 * a mail that could not be written leaves none, and the messages of a device
 * go with the device.
 *
 * Written once a push message is, so that a person with no device yet, or
 * with the occasion switched off, is still told by a device of later that
 * day, and a push that could not be written is tried again with the next
 * finding. Gone with the membership, and the marks of the days before go with
 * the pass over every business each minute: a mark says nothing once its day
 * is over. No line in the change log, which would keep what this table lets
 * go after a day.
 */
export const infectedFileMarks = pgTable(
  'infected_file_marks',
  {
    id: primaryId<'infected-file-mark'>(),
    ...tenantColumn,
    userId: text('user_id').notNull(),
    /** The day in Germany the person was told on. */
    day: date('day', { mode: 'string' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    unique('infected_file_marks_person_day').on(table.tenantId, table.userId, table.day),
    foreignKey({
      columns: [table.tenantId, table.userId],
      foreignColumns: [memberships.tenantId, memberships.userId],
      name: 'infected_file_marks_of_somebody_who_works_here',
    }).onDelete('cascade'),
  ],
)
