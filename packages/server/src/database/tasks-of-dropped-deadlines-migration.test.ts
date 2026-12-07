import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0176 with the deadlines a release before it dropped (#1166),
 * tested the way an installation goes through it: a database on 0175 with
 * deadlines whose sources asked for them no more while the tasks of their day
 * stayed open, then the migrations of this release.
 */

/** The migrations up to 0175, the last before the correction. */
const beforeCorrection = 176

const tenant = newId<'tenant'>()
const paid = newId<'task'>()
const sharedWithOpen = newId<'task'>()
const sharedAllDropped = newId<'task'>()
const sharedWithMoved = newId<'task'>()
const ofAnotherDay = newId<'task'>()
const ofDoneDeadline = newId<'task'>()
const deletedTask = newId<'task'>()

let admin: Pool
let folder: string | undefined

/** A task the reminder of a deadline made, open as that release left it. */
function task(id: string, title: string) {
  return `('${id}', '${tenant}', '${title}', '2026-11-02', 'bruno')`
}

/** A deadline with the task of its day, reminded for `remindedFor`. */
function deadline(taskId: string, status: string, remindedFor = '2026-11-02') {
  return `('${tenant}', 'invoice.overdue', '${newId()}', 'RE-2026-0001', '2026-10-19', '2026-11-02',
           '${remindedFor}', '${taskId}', '${status}', ${status === 'open' ? 'null' : 'now()'})`
}

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeCorrection)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The rows as that release wrote them, past the triggers that would want
  // memberships and a log: the migration reads only these columns.
  await admin.query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${tenant}', 'Elektro Nord GmbH');
     insert into tasks (id, tenant_id, title, due_on, assignee_user_id)
       values ${task(paid, 'Zahlung nachgehen: RE-2026-0001')},
              ${task(sharedWithOpen, 'Geräte prüfen am Objekt Haus Lind')},
              ${task(sharedAllDropped, 'Geräte prüfen am Objekt Haus Berg')},
              ${task(sharedWithMoved, 'Geräte prüfen am Objekt Haus Eck')},
              ${task(ofAnotherDay, 'Zahlung nachgehen: RE-2026-0002')},
              ${task(ofDoneDeadline, 'Zahlung nachgehen: RE-2026-0003')},
              ${task(deletedTask, 'Zahlung nachgehen: RE-2026-0004')};
     update tasks set deleted_at = now() where id = '${deletedTask}';
     insert into deadlines (tenant_id, kind, source_id, source_label, anchor_on, due_on, reminded_for, task_id, status, closed_at)
       values ${deadline(paid, 'dropped')},
              ${deadline(sharedWithOpen, 'dropped')},
              ${deadline(sharedWithOpen, 'open')},
              ${deadline(sharedAllDropped, 'dropped')},
              ${deadline(sharedAllDropped, 'dropped')},
              ${deadline(sharedWithMoved, 'dropped')},
              -- Open, but moved to another day since: the task is not of its day.
              ${deadline(sharedWithMoved, 'open', '2026-10-26')},
              -- Moved to a later day after its reminder: the task is of an older one.
              ${deadline(ofAnotherDay, 'dropped', '2026-10-26')},
              ${deadline(ofDoneDeadline, 'done')},
              ${deadline(deletedTask, 'dropped')};
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  // Also after a setup that failed half way.
  try {
    if (folder !== undefined) {
      rmSync(folder, { recursive: true, force: true })
    }
  } finally {
    await (admin as Pool | undefined)?.end()
  }
})

describe('the tasks of deadlines dropped before the correction', () => {
  it('are done where no open deadline shares them, and stay as they are otherwise', async () => {
    const { rows } = await admin.query<{ id: string; status: string }>(
      'select id, status from tasks where tenant_id = $1',
      [tenant],
    )

    expect(Object.fromEntries(rows.map(({ id, status }) => [id, status]))).toEqual({
      [paid]: 'done',
      [sharedWithOpen]: 'open',
      [sharedAllDropped]: 'done',
      [sharedWithMoved]: 'done',
      [ofAnotherDay]: 'open',
      [ofDoneDeadline]: 'open',
      // Deleted, and left as it was.
      [deletedTask]: 'open',
    })
  })
})
