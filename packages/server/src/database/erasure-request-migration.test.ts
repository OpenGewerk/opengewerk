import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0169 with the tasks a release before it made (GHSA-pp52-55hm-2pv7),
 * tested the way an installation goes through it: a database on 0168 with a
 * task of a request for deletion on its customer, then the migrations of this
 * release. The task loses its customer, logged, so that devices let it go; a
 * task of another kind keeps its customer.
 */

/** The migrations up to 0168, the last of the release before the correction. */
const beforeCorrection = 169

const tenant = newId<'tenant'>()
const customer = newId<'customer'>()
const erasureTask = newId<'task'>()
const otherTask = newId<'task'>()
const answeredTask = newId<'task'>()
const reopenedTask = newId<'task'>()

let admin: Pool
let folder: string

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
     insert into customers (id, tenant_id, kind, name) values ('${customer}', '${tenant}', 'private', 'Familie Berg');
     insert into memberships (tenant_id, user_id, roles) values ('${tenant}', 'lena', '{owner}');
     insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id)
       values ('${erasureTask}', '${tenant}', 'Löschanfrage beantworten: Löschanfrage vom 01.11.2026', '2026-12-01', 'lena', '${customer}'),
              ('${otherTask}', '${tenant}', 'Wartung fällig', '2026-12-01', 'lena', '${customer}'),
              ('${answeredTask}', '${tenant}', 'Löschanfrage beantworten: Löschanfrage vom 02.10.2026', '2026-11-01', 'lena', '${customer}'),
              ('${reopenedTask}', '${tenant}', 'Löschanfrage beantworten: Löschanfrage vom 05.11.2026', '2026-12-05', 'lena', '${customer}');
     insert into deadlines (tenant_id, kind, source_id, source_label, customer_id, anchor_on, due_on, task_id)
       values ('${tenant}', 'privacy.erasure_request', '${newId()}', 'Löschanfrage vom 01.11.2026', '${customer}', '2026-11-01', '2026-12-01', '${erasureTask}'),
              ('${tenant}', 'maintenance.visit', '${newId()}', 'Wartung', '${customer}', '2026-11-01', '2026-12-01', '${otherTask}');
     insert into deadlines (tenant_id, kind, source_id, source_label, customer_id, anchor_on, due_on, task_id, status, closed_at)
       values ('${tenant}', 'privacy.erasure_request', '${newId()}', 'Löschanfrage vom 02.10.2026', '${customer}', '2026-10-02', '2026-11-02', '${answeredTask}', 'dropped', now()),
              -- Ticked off as done, its task opened again: the request still runs.
              ('${tenant}', 'privacy.erasure_request', '${newId()}', 'Löschanfrage vom 05.11.2026', '${customer}', '2026-11-05', '2026-12-05', '${reopenedTask}', 'done', now());
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin.end()
})

describe('the task of a request for deletion from before the correction', () => {
  it('loses its customer, and its deadline too, while every other task keeps it', async () => {
    const { rows } = await admin.query<{ id: string; customer_id: string | null }>(
      'select id, customer_id from tasks order by id',
    )
    const deadlines = await admin.query<{ kind: string; customer_id: string | null }>(
      'select kind, customer_id from deadlines order by kind',
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.customer_id]))).toEqual({
      [erasureTask]: null,
      [otherTask]: customer,
      [answeredTask]: null,
      [reopenedTask]: null,
    })
    expect(deadlines.rows).toEqual([
      { kind: 'maintenance.visit', customer_id: customer },
      { kind: 'privacy.erasure_request', customer_id: null },
      { kind: 'privacy.erasure_request', customer_id: null },
      { kind: 'privacy.erasure_request', customer_id: null },
    ])
  })

  it('is done when its request was answered already, and stays open while it runs', async () => {
    const { rows } = await admin.query<{ id: string; status: string }>(
      'select id, status from tasks where id = any($1)',
      [[erasureTask, answeredTask, reopenedTask]],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
      [erasureTask]: 'open',
      [answeredTask]: 'done',
      [reopenedTask]: 'open',
    })
  })

  it('is logged as a move, so that a device that held it lets it go', async () => {
    const { rows } = await admin.query<{ field: string }>(
      `select field from audit_entries
        where table_name = 'tasks' and record_id = $1 and field = 'customer_id'`,
      [erasureTask],
    )

    expect(rows).toHaveLength(1)
  })
})
