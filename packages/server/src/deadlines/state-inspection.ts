import type { IsoDate, SiteStateDutyId } from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, inArray, ne } from 'drizzle-orm'

import { deadlines, tasks } from '../database/schema/index.js'
import { closeTasksOfTheirDay, type DeadlineRow, openTaskOfItsDay } from './engine.js'
import { deadlineKinds } from './registry.js'

const kinds = deadlineKinds.kinds
  .filter((kind) => kind.source === 'state_inspection')
  .map((kind) => kind.key)

/**
 * Locks the deadline of an inspection of a state and its task, for whoever is
 * about to record one (#1307), before their first logged change: that change
 * takes the write locks of the business, and a pass of the engine holds the
 * deadline before it waits for those (`lockAheadOfWrites`, #1208). Nothing
 * where the engine has made none yet.
 */
export async function lockInspectionDeadline(
  tx: TenantTransaction,
  duty: SiteStateDutyId,
): Promise<DeadlineRow | null> {
  const [deadline] = await tx
    .select()
    .from(deadlines)
    .where(
      and(
        inArray(deadlines.kind, kinds),
        // The source of a deadline is a key of any table, so its type is its own.
        eq(deadlines.sourceId, duty as string as DeadlineRow['sourceId']),
        ne(deadlines.status, 'dropped'),
      ),
    )
    .for('no key update')

  if (!deadline) {
    return null
  }

  if (deadline.taskId !== null) {
    await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.id, deadline.taskId))
      .for('no key update')
  }

  return deadline
}

/**
 * Moves the deadline of an inspection of a state to the next one, as the next
 * pass of the engine would (#1307): counted from the day just recorded, open,
 * and with the task of the day before closed, which asked for the inspection
 * that is made now. Back on a day it was reminded for, the task of that day
 * opens again, as nothing reminds of it twice. `before` is the deadline as
 * `lockInspectionDeadline` gave it. One the engine has not made yet comes with its next pass, from the same
 * day.
 */
export async function moveInspectionDeadline(
  tx: TenantTransaction,
  before: DeadlineRow | null,
  inspectedOn: IsoDate,
  dueOn: IsoDate,
): Promise<void> {
  if (before === null) {
    return
  }

  const [after] = await tx
    .update(deadlines)
    .set({
      anchorOn: inspectedOn,
      dueOn,
      status: 'open',
      closedAt: null,
      closedBy: null,
      updatedAt: new Date(),
    })
    .where(eq(deadlines.id, before.id))
    .returning()

  if (after !== undefined && before.dueOn !== dueOn) {
    await closeTasksOfTheirDay(tx, [before])
    await openTaskOfItsDay(tx, after)
  }
}
