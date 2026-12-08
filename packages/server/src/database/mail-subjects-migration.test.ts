import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0178 with what the mails written before it were about
 * (opengewerk#1215), tested the way an installation goes through it: a
 * database on 0177 with mails and the moves of their keys in the change log,
 * one side of a move blacked out, then the migrations of this release as the
 * owner, and mails written after them.
 */

/** The migrations up to 0177, the last before `mail_subjects`. */
const beforeSubjects = 178

const tenant = newId<'tenant'>()
const otherTenant = newId<'tenant'>()
const [first, second, third, fourth] = [
  newId<'customer'>(),
  newId<'customer'>(),
  newId<'customer'>(),
  newId<'customer'>(),
]
const [site, blacked, elsewhere] = [newId<'site'>(), newId<'site'>(), newId<'site'>()]
const [task, blackedTask, laterTask] = [newId<'task'>(), newId<'task'>(), newId<'task'>()]
const [early, late, between] = [newId(), newId(), newId()]
const [meter, contract, visit] = [newId(), newId(), newId()]
const [listed, unlisted] = [newId(), newId()]
const [overlapping, ahead] = [newId(), newId()]
const [job, filled, reminder, direct, changed] = [newId(), newId(), newId(), newId(), newId()]
const [gone, goneVisit, fromGone] = [newId(), newId(), newId()]
const crossed = newId<'customer'>()
const [crossedTask, crossedDeadline, crossedErasure] = [newId(), newId(), newId()]
const [crossedBefore, crossedTaskMail, crossedDeadlineMail] = [newId(), newId(), newId()]
const [lateDeadline, aboutLate] = [newId(), newId()]

let admin: Pool | undefined
let folder: string | undefined

/** An entry of the log as the trigger wrote it, its fingerprint aside. */
function entry(
  sequence: number,
  table: string,
  record: string,
  field: string,
  before: string | null,
  after: string | null,
  at: string,
) {
  const value = (text: string | null) => (text === null ? 'null' : `'${text}'`)

  return `('${tenant}', gen_random_uuid(), '${table}', '${record}', 'update', '${field}',
           ${value(before)}, ${value(after)}, '${at}', ${String(sequence)}, 'x', 'opengewerk_app')`
}

/** A mail about a task, written at a time. */
function mail(id: string, about: string, at: string) {
  return `('${id}', '${tenant}', 'task_due', 'task_due:${id}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
           'Fällig', 'Kunde', '${about}', '${at}')`
}

/** The subjects of a mail, sorted. */
async function subjectsOf(mailId: string): Promise<string[]> {
  const { rows } = await database().query<{ kind: string; record_id: string }>(
    'select kind, record_id from mail_subjects where mail_id = $1 order by kind, record_id',
    [mailId],
  )

  return rows.map((row) => `${row.kind}:${row.record_id}`)
}

const sorted = (subjects: string[]) => [...subjects].sort()

/** The pool, once `beforeAll` made it. */
function database(): Pool {
  if (admin === undefined) {
    throw new Error('No database')
  }

  return admin
}

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  folder = migrationsFolderUpTo(beforeSubjects)
  await runMigrations(ownerDatabaseUrl(), folder)

  // The rows and the log as that release wrote them, past the triggers that
  // would want a chain: the migration reads only these columns. The site went
  // from the first customer to the second; the other site from the first to
  // the third, the new side of that change blacked out by a deletion, and on
  // to the fourth.
  await database().query(
    `begin;
     set local session_replication_role = replica;
     insert into tenants (id, name) values ('${tenant}', 'Elektro Nord GmbH'), ('${otherTenant}', 'Elektro Süd GmbH');
     insert into customers (id, tenant_id, kind, name) values
       ('${first}', '${tenant}', 'private', 'Erste'), ('${second}', '${tenant}', 'private', 'Zweite'),
       ('${third}', '${tenant}', 'private', 'Dritte'), ('${fourth}', '${tenant}', 'private', 'Vierte');
     insert into sites (id, tenant_id, customer_id, designation) values
       ('${site}', '${tenant}', '${second}', 'Hof'), ('${blacked}', '${tenant}', '${fourth}', 'Scheune'),
       ('${elsewhere}', '${tenant}', '${fourth}', 'Anderswo');
     insert into tasks (id, tenant_id, title, due_on, assignee_user_id, site_id) values
       ('${task}', '${tenant}', 'Zähler', current_date, 'bruno', '${site}'),
       ('${blackedTask}', '${tenant}', 'Zähler', current_date, 'bruno', '${blacked}'),
       ('${laterTask}', '${tenant}', 'Zähler', current_date, 'bruno', '${elsewhere}');
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ${entry(900001, 'sites', site, 'customer_id', first, second, '2026-11-02 08:00+01')},
              ${entry(900002, 'sites', blacked, 'customer_id', first, null, '2026-11-02 08:00+01')},
              ${entry(900003, 'sites', blacked, 'customer_id', third, fourth, '2026-11-04 08:00+01')},
              ${entry(900004, 'maintenance_contracts', contract, 'installation_ids', `["${meter}"]`, '[]', '2026-11-02 08:00+01')},
              ${entry(900005, 'jobs', job, 'customer_id', first, second, '2026-11-02 08:00+01')},
              -- The customers 0171 filled in for waiting mails from before 0136.
              ${entry(900030, 'mail_outbox', filled, 'customer_id', null, second, '2026-11-20 08:00+01')},
              ${entry(900031, 'mail_outbox', reminder, 'customer_id', null, third, '2026-11-20 08:00+01')},
              -- A mail to the first whose customer was changed to the second later.
              ${entry(900033, 'mail_outbox', changed, 'customer_id', first, second, '2026-11-21 08:00+01')};
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ('${tenant}', gen_random_uuid(), 'mail_outbox', '${changed}', 'insert', 'customer_id', null, '${first}',
               '2026-11-01 08:00+01', 900032, 'x', 'opengewerk_app');
     -- A deletion of a customer that a mail run from before #1173 crossed: it
     -- read his task and deadline before and wrote after, so its mails stand
     -- behind the deletion in the log and name him all the same.
     insert into customers (id, tenant_id, kind, name) values ('${crossed}', '${tenant}', 'private', 'Gekreuzt');
     insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id, deleted_at)
       values ('${crossedTask}', '${tenant}', 'Anrufen', current_date, 'bruno', '${crossed}', '2026-11-10 10:00+01');
     insert into deadlines (id, tenant_id, kind, source_id, source_label, customer_id, anchor_on, due_on, created_at)
       values ('${crossedDeadline}', '${tenant}', 'installation.inspection', gen_random_uuid(), 'Prüfung',
               '${crossed}', current_date, current_date, '2026-11-01 08:00+01'),
              -- Stamped before the deletion, written after it in the log.
              ('${lateDeadline}', '${tenant}', 'installation.inspection', gen_random_uuid(), 'Prüfung',
               '${crossed}', current_date, current_date, '2026-11-10 09:00+01');
     insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
       values ('${crossedErasure}', '${tenant}', 'customer', '${crossed}', 'Gekreuzt', false, 0, 'bruno',
               '2026-11-10 10:00+01');
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              task_id, deadline_id, created_at)
       values ('${crossedBefore}', '${tenant}', 'deadline_due', 'deadline_due:${crossedBefore}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Fällig: Gekreuzt', 'Prüfung', null, '${crossedDeadline}',
               '2026-11-10 09:59+01'),
              ('${crossedTaskMail}', '${tenant}', 'task_due', 'task_due:${crossedTaskMail}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Fällig: Gekreuzt', 'Anrufen', '${crossedTask}', null,
               '2026-11-10 10:00:01+01'),
              ('${crossedDeadlineMail}', '${tenant}', 'deadline_due', 'deadline_due:${crossedDeadlineMail}',
               'Elektro Nord', 'bruno@nord.example', 'Bruno', 'Fällig: Gekreuzt', 'Prüfung', null, '${crossedDeadline}',
               '2026-11-10 10:00:01+01'),
              ('${aboutLate}', '${tenant}', 'deadline_due', 'deadline_due:${aboutLate}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Fällig: Gekreuzt', 'Prüfung', null, '${lateDeadline}',
               '2026-11-10 10:00:02+01');
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ('${tenant}', gen_random_uuid(), 'deadlines', '${lateDeadline}', 'insert', 'id', null,
               '${lateDeadline}', '2026-11-10 09:00+01', 900103, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'mail_outbox', '${aboutLate}', 'insert', 'id', null,
               '${aboutLate}', '2026-11-10 10:00:02+01', 900104, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'mail_outbox', '${crossedBefore}', 'insert', 'id', null,
               '${crossedBefore}', '2026-11-10 09:59+01', 900099, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'erasures', '${crossedErasure}', 'insert', 'id', null,
               '${crossedErasure}', '2026-11-10 10:00+01', 900100, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'mail_outbox', '${crossedTaskMail}', 'insert', 'id', null,
               '${crossedTaskMail}', '2026-11-10 10:00:01+01', 900101, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'mail_outbox', '${crossedDeadlineMail}', 'insert', 'id', null,
               '${crossedDeadlineMail}', '2026-11-10 10:00:01+01', 900102, 'x', 'opengewerk_app');
     -- The head of the chain past the entries written by hand, so that what
     -- the tests write afterwards stands behind them whichever runs alone.
     insert into audit_chains (tenant_id, next_sequence, head_hash) values ('${tenant}', 900200, 'x')
       on conflict (tenant_id) do update set next_sequence = 900200, head_hash = 'x';
     -- A contract deleted since, which listed the installation.
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ('${tenant}', gen_random_uuid(), 'maintenance_contracts', '${gone}', 'delete', 'installation_ids',
               '["${meter}"]', null, '2026-11-05 08:00+01', 900006, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'maintenance_contracts', '${gone}', 'delete', 'site_id',
               '${site}', null, '2026-11-05 08:00+01', 900007, 'x', 'opengewerk_app');
     insert into deadlines (id, tenant_id, kind, source_id, source_label, anchor_on, due_on)
       values ('${goneVisit}', '${tenant}', 'maintenance.visit', '${gone}', 'Wartung', current_date, current_date);
     insert into jobs (id, tenant_id, customer_id, kind, designation)
       values ('${job}', '${tenant}', '${second}', 'service', 'Wallbox');
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              job_id, customer_id, created_at)
       values ('${filled}', '${tenant}', 'job_instructions', 'job_instructions:${filled}', 'Elektro Nord',
               'erste@example.org', 'Erste', 'Auftrag', 'Wallbox', '${job}', '${second}', '2026-11-01 08:00+01');
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              customer_id, created_at)
       values ('${reminder}', '${tenant}', 'customer_reminder',
               'customer_reminder:maintenance:${third}:${newId()}:2026-11-01', 'Elektro Nord', 'dritte@example.org',
               'Dritte', 'Wartung', 'Wartung', '${third}', '2026-11-01 08:00+01');
     -- A mail to a customer that named him when it was written, and nothing else.
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              customer_id, created_at)
       values ('${direct}', '${tenant}', 'job_received', 'job_received:${direct}', 'Elektro Nord', 'erste@example.org',
               'Erste', 'Anfrage', 'Danke', '${first}', '2026-11-01 08:00+01'),
              ('${changed}', '${tenant}', 'job_received', 'job_received:${changed}', 'Elektro Nord',
               'erste@example.org', 'Erste', 'Anfrage', 'Danke', '${second}', '2026-11-01 08:00+01');
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              deadline_id, created_at)
       values ('${fromGone}', '${tenant}', 'deadline_due', 'deadline_due:${fromGone}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Fällig', 'Wartung', '${goneVisit}', '2026-11-01 08:00+01');
     -- A mail whose transaction began before the site moved and wrote after:
     -- its place in the log comes after the move, its time before. And one
     -- the other way round, written before the move but stamped after it.
     insert into audit_entries (tenant_id, change_id, table_name, record_id, operation, field, old_value, new_value,
                                changed_at, sequence, hash, database_role)
       values ('${tenant}', gen_random_uuid(), 'mail_outbox', '${overlapping}', 'insert', 'id', null, '${overlapping}',
               '2026-11-01 09:00+01', 900010, 'x', 'opengewerk_app'),
              ('${tenant}', gen_random_uuid(), 'mail_outbox', '${ahead}', 'insert', 'id', null, '${ahead}',
               '2026-11-02 09:00+01', 899999, 'x', 'opengewerk_app');
     insert into installations (id, tenant_id, site_id, kind, designation)
       values ('${meter}', '${tenant}', '${elsewhere}', 'meter_cabinet', 'Zählerschrank');
     insert into maintenance_contracts (id, tenant_id, number, designation, customer_id, quote_id, starts_on,
                                        first_visit_on, interval_months, term_months, renewal, notice_months,
                                        price_kind, installation_ids)
       values ('${contract}', '${tenant}', 'WV-1', 'Wartung', '${first}', gen_random_uuid(), current_date,
               current_date, 12, 12, 'none', 1, 'effort', array[]::uuid[]);
     insert into deadlines (id, tenant_id, kind, source_id, source_label, anchor_on, due_on)
       values ('${visit}', '${tenant}', 'maintenance.visit', '${contract}', 'Wartung', current_date, current_date);
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              deadline_id, created_at)
       values ('${listed}', '${tenant}', 'deadline_due', 'deadline_due:${listed}', 'Elektro Nord', 'bruno@nord.example',
               'Bruno', 'Fällig', 'Wartung', '${visit}', '2026-11-01 08:00+01'),
              ('${unlisted}', '${tenant}', 'deadline_due', 'deadline_due:${unlisted}', 'Elektro Nord',
               'bruno@nord.example', 'Bruno', 'Fällig', 'Wartung', '${visit}', '2026-11-03 08:00+01');
     insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body,
                              task_id, created_at)
       values ${mail(early, task, '2026-11-01 08:00+01')}, ${mail(late, task, '2026-11-03 08:00+01')},
              ${mail(overlapping, task, '2026-11-01 09:00+01')}, ${mail(ahead, task, '2026-11-02 09:00+01')},
              ${mail(between, blackedTask, '2026-11-03 08:00+01')};
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  await admin?.end()

  if (folder !== undefined) {
    rmSync(folder, { recursive: true, force: true })
  }
})

describe('what the mails from before 0178 were about (opengewerk#1215)', () => {
  it('takes the customer a mail was about from the history of its keys', async () => {
    expect(await subjectsOf(early)).toEqual(sorted([`customer:${first}`, `site:${site}`]))
    expect(await subjectsOf(late)).toEqual(sorted([`customer:${second}`, `site:${site}`]))
  })

  it('takes the installations a contract listed when a mail about it was written', async () => {
    expect(await subjectsOf(listed)).toEqual([`site:${elsewhere}`])
    expect(await subjectsOf(unlisted)).toEqual([])
  })

  it('places a mail by its entry in the log where it has one, not by its time', async () => {
    expect(await subjectsOf(overlapping)).toEqual(sorted([`customer:${second}`, `site:${site}`]))
    expect(await subjectsOf(ahead)).toEqual(sorted([`customer:${first}`, `site:${site}`]))
  })

  it('takes the customer a mail went to where it named him when it was written', async () => {
    expect(await subjectsOf(direct)).toEqual([`customer:${first}`])
    // And where it was changed since, as its first entry in the log names him.
    expect(await subjectsOf(changed)).toEqual([`customer:${first}`])
  })

  it('takes the customer of a waiting mail that 0171 filled in from its links, not from that column', async () => {
    expect(await subjectsOf(filled)).toEqual([`customer:${first}`])
    expect(await subjectsOf(reminder)).toEqual([`customer:${third}`])
  })

  it('takes the site and installations of a contract deleted since from its deletion in the log', async () => {
    expect(await subjectsOf(fromGone)).toEqual(sorted([`site:${elsewhere}`, `site:${site}`]))
  })

  it('takes a side of a change a deletion blacked out from the change after it', async () => {
    expect(await subjectsOf(between)).toEqual(sorted([`customer:${third}`, `site:${blacked}`]))
  })
})

describe('what a mail written since is about (opengewerk#1215)', () => {
  it('is what its links name when it is written, and stays when they move', async () => {
    const written = newId()

    await database().query(
      `begin;
       set local role opengewerk_app;
       select set_config('app.tenant_id', '${tenant}', true);
       select set_config('app.user_id', 'bruno', true);
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, task_id)
         values ('${written}', '${tenant}', 'task_due', 'task_due:${written}', 'Elektro Nord', 'bruno@nord.example',
                 'Bruno', 'Fällig', 'Kunde', '${laterTask}');
       commit;`,
    )

    expect(await subjectsOf(written)).toEqual(sorted([`customer:${fourth}`, `site:${elsewhere}`]))

    await database().query(
      `begin;
       set local role opengewerk_app;
       select set_config('app.tenant_id', '${tenant}', true);
       select set_config('app.user_id', 'bruno', true);
       update tasks set site_id = '${site}' where id = '${laterTask}';
       update sites set customer_id = '${first}' where id = '${elsewhere}';
       commit;`,
    )

    expect(await subjectsOf(written)).toEqual(sorted([`customer:${fourth}`, `site:${elsewhere}`]))

    // A change of the mail that leaves its links adds nothing they name today.
    await database().query(
      `update mail_outbox set task_id = task_id, subject = 'Fällig!' where id = $1`,
      [written],
    )

    expect(await subjectsOf(written)).toEqual(sorted([`customer:${fourth}`, `site:${elsewhere}`]))

    // Nor one that gives it another task: what it says was written with the
    // links it had.
    await database().query(`update mail_outbox set task_id = $2 where id = $1`, [written, task])

    expect(await subjectsOf(written)).toEqual(sorted([`customer:${fourth}`, `site:${elsewhere}`]))
  })

  it('lets the application change and remove none, and add none beside a mail of another business', async () => {
    const attempt = async (statement: string) => {
      const application = await database().connect()

      try {
        await application.query('begin')
        await application.query('set local role opengewerk_app')
        await application.query("select set_config('app.tenant_id', $1, true)", [tenant])
        await application.query(statement)

        return ''
      } catch (error) {
        return (error as Error).message
      } finally {
        let broken: Error | undefined

        try {
          await application.query('rollback')
        } catch (error) {
          broken = error as Error
        } finally {
          // A connection whose rollback failed is not handed back to the pool.
          application.release(broken)
        }
      }
    }

    const southern = newId()

    await database().query(
      `begin;
       set local session_replication_role = replica;
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject, body)
         values ('${southern}', '${otherTenant}', 'task_due', 'task_due:${southern}', 'Elektro Süd', 'sven@sued.example',
                 'Sven', 'Fällig', 'Kunde');
       commit;`,
    )

    expect(await attempt(`delete from mail_subjects where mail_id = '${early}'`)).toContain(
      'permission denied',
    )
    expect(
      await attempt(`update mail_subjects set record_id = '${fourth}' where mail_id = '${early}'`),
    ).toContain('permission denied')
    expect(
      await attempt(
        `insert into mail_subjects (tenant_id, mail_id, kind, record_id)
         values ('${tenant}', '${southern}', 'customer', '${first}')`,
      ),
    ).toContain('row-level security')
    expect(await subjectsOf(early)).toEqual(sorted([`customer:${first}`, `site:${site}`]))
  })

  // A mail written while a deletion runs stands before or after all of it in
  // the log, whatever its time says: the times are when the transactions
  // began.
  it('takes a mail into a deletion by its place in the log, not by its time', async () => {
    const [atSite, before, after, toHim] = [newId(), newId(), newId(), newId()]
    const [erasure, ofHim] = [newId<'erasure'>(), newId<'erasure'>()]
    const write = (statements: string) =>
      database().query(
        `begin;
         select set_config('app.tenant_id', '${tenant}', true);
         select set_config('app.user_id', 'bruno', true);
         ${statements};
         commit;`,
      )
    const jobMail = (id: string, at: string) =>
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, job_id, created_at)
       values ('${id}', '${tenant}', 'job_instructions', 'job_instructions:${id}', 'Elektro Nord',
               'vierte@example.org', 'Vierte', 'Auftrag', 'Anderswo', '${atSite}', ${at})`

    await write(
      `insert into jobs (id, tenant_id, customer_id, site_id, kind, designation)
         values ('${atSite}', '${tenant}', '${fourth}', '${elsewhere}', 'service', 'Wallbox')`,
    )
    // Before the deletion in the log, stamped after it.
    await write(jobMail(before, 'now()'))
    await write(
      `insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
         values ('${erasure}', '${tenant}', 'site', '${elsewhere}', 'Anderswo', false, 0, 'bruno',
                 now() - interval '1 hour')`,
    )
    // After it in the log, stamped before it.
    await write(jobMail(after, "now() - interval '2 hours'"))
    // A mail to a customer goes with him even when it came after his deletion.
    await write(
      `insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by)
         values ('${ofHim}', '${tenant}', 'customer', '${third}', 'Dritte', false, 0, 'bruno')`,
    )
    await write(
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, customer_id)
       values ('${toHim}', '${tenant}', 'job_received', 'job_received:${toHim}', 'Elektro Nord', 'dritte@example.org',
               'Dritte', 'Anfrage', 'Danke', '${third}')`,
    )

    const reader = await database().connect()
    let found: string[]
    let broken: Error | undefined

    try {
      await reader.query('begin')
      await reader.query("select set_config('app.tenant_id', $1, true)", [tenant])
      found = (
        await reader.query<{ erasure_id: string; mail_id: string }>(
          'select erasure_id, mail_id from erasure_mails(array[$1, $2]::uuid[])',
          [erasure, ofHim],
        )
      ).rows.map((row) => `${row.erasure_id === erasure ? 'site' : 'customer'}:${row.mail_id}`)
      await reader.query('commit')
    } catch (error) {
      broken = error as Error
      await reader.query('rollback').catch((failed: unknown) => {
        broken = failed as Error
      })
      throw error
    } finally {
      reader.release(broken)
    }

    expect(
      found.filter((row) => [before, after, toHim].some((mail) => row.endsWith(mail))).sort(),
    ).toEqual([`customer:${toHim}`, `site:${before}`])
  })

  // Without places in the log, the times decide as in 0177: a mail about a
  // deadline up to an hour after the deletion goes with it, but only one
  // about a deadline there was by then.
  it('takes a later mail about a deadline only where the deadline was there by the deletion', async () => {
    const [older, newer, aboutOlder, aboutNewer] = [newId(), newId(), newId(), newId()]
    const erasure = newId<'erasure'>()
    const deadlineMail = (id: string, deadline: string) =>
      `('${id}', '${tenant}', 'deadline_due', 'deadline_due:${id}', 'Elektro Nord', 'bruno@nord.example', 'Bruno',
        'Fällig', 'Prüfung', '${deadline}', now())`

    await database().query(
      `begin;
       set local session_replication_role = replica;
       insert into deadlines (id, tenant_id, kind, source_id, source_label, site_id, anchor_on, due_on,
                              created_at)
         values ('${older}', '${tenant}', 'installation.inspection', gen_random_uuid(), 'Prüfung', '${blacked}', current_date,
                 current_date, now() - interval '2 hours');
       insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
         values ('${erasure}', '${tenant}', 'site', '${blacked}', 'Scheune', false, 0, 'bruno',
                 now() - interval '30 minutes');
       insert into deadlines (id, tenant_id, kind, source_id, source_label, site_id, anchor_on, due_on,
                              created_at)
         values ('${newer}', '${tenant}', 'installation.inspection', gen_random_uuid(), 'Prüfung', '${blacked}', current_date,
                 current_date, now());
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, deadline_id, created_at)
         values ${deadlineMail(aboutOlder, older)}, ${deadlineMail(aboutNewer, newer)};
       commit;`,
    )

    const reader = await database().connect()
    let found: string[]
    let broken: Error | undefined

    try {
      await reader.query('begin')
      await reader.query("select set_config('app.tenant_id', $1, true)", [tenant])
      found = (
        await reader.query<{ mail_id: string }>(
          'select mail_id from erasure_mails(array[$1]::uuid[])',
          [erasure],
        )
      ).rows.map((row) => row.mail_id)
      await reader.query('commit')
    } catch (error) {
      broken = error as Error
      await reader.query('rollback').catch((failed: unknown) => {
        broken = failed as Error
      })
      throw error
    } finally {
      reader.release(broken)
    }

    expect(found.filter((mail) => mail === aboutOlder || mail === aboutNewer)).toEqual([aboutOlder])
  })

  // Two transactions at the same time, as a mail and a deletion run: the one
  // that writes to the log first comes first, whichever began first. A mail
  // written while the deletion waited to begin writing goes with it; one
  // that had to wait for the deletion does not.
  it('orders a mail and a deletion running at the same time by the log, not by when they began', async () => {
    const atHof = newId()
    const [sooner, later] = [newId(), newId()]
    const [ofSite, ofCustomer] = [newId<'erasure'>(), newId<'erasure'>()]
    const begin = async (client: PoolClient) => {
      await client.query('begin')
      await client.query("select set_config('app.tenant_id', $1, true)", [tenant])
      await client.query("select set_config('app.user_id', 'bruno', true)")
      // Its time: when it began.
      await client.query('select now()')
    }
    const jobMail = (id: string) =>
      `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, job_id)
       values ('${id}', '${tenant}', 'job_instructions', 'job_instructions:${id}', 'Elektro Nord', 'zweite@example.org',
               'Zweite', 'Auftrag', 'Hof', '${atHof}')`
    const erasure = (id: string, kind: string, record: string) =>
      `insert into erasures (id, tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${id}', '${tenant}', '${kind}', '${record}', 'Gleichzeitig', false, 0, 'bruno')`

    await database().query(
      `begin;
       select set_config('app.tenant_id', '${tenant}', true);
       select set_config('app.user_id', 'bruno', true);
       insert into jobs (id, tenant_id, customer_id, site_id, kind, designation)
         values ('${atHof}', '${tenant}', '${second}', '${site}', 'service', 'Wallbox');
       commit;`,
    )

    const deleting = await database().connect()
    const writing = await database().connect()

    try {
      // The deletion begins first, the mail writes and commits before the
      // deletion writes its line: the mail comes first in the log.
      await begin(deleting)
      await begin(writing)
      await writing.query(jobMail(sooner))
      await writing.query('commit')
      await deleting.query(erasure(ofSite, 'site', site))
      await deleting.query('commit')

      // The mail begins first, the deletion writes its line first: the mail
      // waits for it and comes after it in the log.
      await begin(writing)
      await begin(deleting)
      await deleting.query(erasure(ofCustomer, 'customer', second))
      const writer = (await writing.query<{ pid: number }>('select pg_backend_pid() as pid'))
        .rows[0]?.pid
      const waiting = writing.query(jobMail(later))

      // Caught here as well, so that a failed commit before it leaves no
      // rejection nobody waits for.
      waiting.catch(() => undefined)

      // Until the mail waits for the chain of the log the deletion holds.
      for (let tries = 0; ; tries += 1) {
        const { rows } = await database().query<{ waits: boolean }>(
          `select wait_event_type = 'Lock' as waits from pg_stat_activity where pid = $1`,
          [writer],
        )

        if (rows[0]?.waits === true) {
          break
        }

        if (tries > 100) {
          throw new Error('The mail never waited for the deletion')
        }

        await new Promise((resolve) => setTimeout(resolve, 50))
      }

      await deleting.query('commit')
      await waiting
      await writing.query('commit')
    } finally {
      // Whatever is still open is rolled back, so that no transaction keeps
      // the chain of the log locked for the tests after this one; a
      // connection that cannot even do that is not handed back.
      for (const client of [deleting, writing]) {
        let broken: Error | undefined

        await client.query('rollback').catch((failed: unknown) => {
          broken = failed as Error
        })
        client.release(broken)
      }
    }

    const reader = await database().connect()
    let found: string[]
    let broken: Error | undefined

    try {
      await reader.query('begin')
      await reader.query("select set_config('app.tenant_id', $1, true)", [tenant])
      found = (
        await reader.query<{ erasure_id: string; mail_id: string }>(
          'select erasure_id, mail_id from erasure_mails(array[$1, $2]::uuid[])',
          [ofSite, ofCustomer],
        )
      ).rows.map((row) => `${row.erasure_id === ofSite ? 'site' : 'customer'}:${row.mail_id}`)
      await reader.query('commit')
    } catch (error) {
      broken = error as Error
      await reader.query('rollback').catch((failed: unknown) => {
        broken = failed as Error
      })
      throw error
    } finally {
      reader.release(broken)
    }

    // The sooner mail stands before both deletions in the log, the later one
    // after the deletion of its customer, which it had to wait for.
    expect(found.filter((row) => row.endsWith(sooner) || row.endsWith(later)).sort()).toEqual([
      `customer:${sooner}`,
      `site:${sooner}`,
    ])
  })

  // The mails of a run from before #1173 that crossed a deletion stand behind
  // it in the log and name the deleted one: they go with it as in 0177. A
  // mail written since in the same hour about the same deadline, whose order
  // is sure, does not, nor one about a deadline that came after the deletion
  // in the log, whatever its time says.
  it('keeps the exceptions of 0177 for mails from before it that crossed a deletion, and only for them', async () => {
    const since = newId()

    await database().query(
      `begin;
       select set_config('app.tenant_id', '${tenant}', true);
       select set_config('app.user_id', 'bruno', true);
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name, subject,
                                body, deadline_id, created_at)
         values ('${since}', '${tenant}', 'deadline_due', 'deadline_due:${since}', 'Elektro Nord', 'bruno@nord.example',
                 'Bruno', 'Fällig', 'Prüfung', '${crossedDeadline}', '2026-11-10 10:00:02+01');
       commit;`,
    )

    const reader = await database().connect()
    let found: string[]
    let broken: Error | undefined

    try {
      await reader.query('begin')
      await reader.query("select set_config('app.tenant_id', $1, true)", [tenant])
      found = (
        await reader.query<{ mail_id: string }>(
          'select mail_id from erasure_mails(array[$1]::uuid[])',
          [crossedErasure],
        )
      ).rows.map((row) => row.mail_id)
      await reader.query('commit')
    } catch (error) {
      broken = error as Error
      await reader.query('rollback').catch((failed: unknown) => {
        broken = failed as Error
      })
      throw error
    } finally {
      reader.release(broken)
    }

    expect(found.sort()).toEqual([crossedBefore, crossedTaskMail, crossedDeadlineMail].sort())
  })
})
