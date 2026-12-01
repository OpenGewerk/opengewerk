import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0170 with the deletions a release before it did
 * (GHSA-vjv2-xvpr-pp34), tested the way an installation goes through it: a
 * database on 0169 with customers and a site deleted while the mails of their
 * tasks and deadlines stayed in the outbox, then the migrations of this
 * release. The mails are emptied and their values in the log blacked out, in
 * the name of who deleted, while that person still leads.
 */

/** The migrations up to 0169, the last of the release before the correction. */
const beforeCorrection = 170

const tenant = newId<'tenant'>()
const erased = newId<'customer'>()
const erasedSite = newId<'site'>()
const otherSite = newId<'site'>()
const leftByMara = newId<'customer'>()
const kept = newId<'customer'>()
const job = newId<'job'>()
const cabinet = newId<'installation'>()
const customerTask = newId<'task'>()
const jobTask = newId<'task'>()
const maraTask = newId<'task'>()
const keptTask = newId<'task'>()
// At a site of a deleted customer that is not deleted itself.
const keptSite = newId<'site'>()
const keptJob = newId<'job'>()
const atKeptJob = newId<'task'>()
const atKeptSite = newId<'task'>()
const untouched = newId<'task'>()
const madeLater = newId<'task'>()
const deletedLater = newId<'task'>()
const siteUntouched = newId<'task'>()
const siteMadeLater = newId<'task'>()
const laterDeadline = newId<'deadline'>()
// A site deleted by who leads, of a customer deleted by somebody who no
// longer does: only the deletion of the site reaches its mails.
// Deadlines of the deleted customer, on him, his job and his document, and
// one made after his deletion.
const report = newId<'document'>()
const onCustomer = newId<'deadline'>()
const onJob = newId<'deadline'>()
const onDocument = newId<'deadline'>()
const customerLater = newId<'deadline'>()
const maraSite = newId<'site'>()
const maraJob = newId<'job'>()
const atMaraSite = newId<'task'>()
const atMaraJob = newId<'task'>()
const requestTask = newId<'task'>()
const request = newId()
const inspection = newId<'deadline'>()
const waiting = newId()
const sent = newId()
const ofTheSite = newId()
const ofMara = newId()
const ofKept = newId()
const ofTheRequest = newId()
const ofKeptJob = newId()
const ofKeptSite = newId()
const ofUntouched = newId()
const ofMadeLater = newId()
const ofDeletedLater = newId()
const ofSiteUntouched = newId()
const ofSiteMadeLater = newId()
const ofLaterDeadline = newId()
const ofOnCustomer = newId()
const ofOnJob = newId()
const ofOnDocument = newId()
const ofCustomerLater = newId()
const ofMaraSite = newId()
const ofMaraJob = newId()
const erasedMails = [
  waiting,
  sent,
  ofTheSite,
  ofTheRequest,
  ofKeptJob,
  ofKeptSite,
  ofMaraSite,
  ofMaraJob,
  ofOnCustomer,
  ofOnJob,
  ofOnDocument,
]
const keptMails = [
  ofMara,
  ofKept,
  ofUntouched,
  ofMadeLater,
  ofDeletedLater,
  ofSiteUntouched,
  ofSiteMadeLater,
  ofLaterDeadline,
  ofCustomerLater,
]
/** The day the deletions were done, and a day before and after it. */
const [before, deletedAt, after] = ['2026-09-01', '2026-10-01', '2026-11-01']

let admin: Pool
let folder: string

/** A mail as the notifications wrote it, logged like every write. */
function mail(
  id: string,
  column: 'task_id' | 'deadline_id',
  of: string,
  name: string,
  status = 'pending',
) {
  return `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, recipient_name,
            subject, body, status, ${column})
          values ('${id}', '${tenant}', '${column === 'task_id' ? 'task_due' : 'deadline_due'}', 'cause:${id}',
            'Elektro Nord', 'bruno@nord.example', 'Bruno', 'Fällig: ${name}', 'Bei ${name}', '${status}', '${of}');`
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
     insert into tenant_roles (tenant_id, key, label, rights, leads)
       values ('${tenant}', 'owner', 'Inhaber', '{}', true), ('${tenant}', 'office', 'Büro', '{}', false);
     insert into memberships (tenant_id, user_id, roles) values ('${tenant}', 'lena', '{owner}'), ('${tenant}', 'bruno', '{office}');
     -- Led the business when she deleted, and left it since.
     insert into memberships (tenant_id, user_id, roles, last_day) values ('${tenant}', 'mara', '{owner}', '2026-10-31');
     insert into customers (id, tenant_id, kind, name)
       values ('${erased}', '${tenant}', 'private', 'Gelöscht'), ('${leftByMara}', '${tenant}', 'private', 'Gelöscht'),
              ('${kept}', '${tenant}', 'private', 'Familie Lind');
     insert into sites (id, tenant_id, customer_id, designation)
       values ('${erasedSite}', '${tenant}', '${erased}', 'Gelöscht'), ('${otherSite}', '${tenant}', '${kept}', 'Haus Lind'),
              ('${keptSite}', '${tenant}', '${erased}', 'Haus Berg'), ('${maraSite}', '${tenant}', '${leftByMara}', 'Gelöscht');
     insert into installations (id, tenant_id, site_id, kind, designation)
       values ('${cabinet}', '${tenant}', '${erasedSite}', 'meter_cabinet', 'Gelöscht');
     insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation)
       values ('${job}', '${tenant}', '${erased}', '${erasedSite}', 'project', 'completed', 'Gelöscht'),
              ('${keptJob}', '${tenant}', '${erased}', '${keptSite}', 'project', 'completed', 'Gelöscht'),
              ('${maraJob}', '${tenant}', '${leftByMara}', '${maraSite}', 'project', 'completed', 'Gelöscht');
     insert into tasks (id, tenant_id, title, due_on, assignee_user_id, customer_id, job_id, site_id, deleted_at, created_at)
       values ('${customerTask}', '${tenant}', 'Gelöscht', '2026-11-02', 'bruno', '${erased}', null, null, '${deletedAt}', '${before}'),
              ('${jobTask}', '${tenant}', 'Gelöscht', '2026-11-03', 'bruno', null, '${job}', null, '${deletedAt}', '${before}'),
              ('${maraTask}', '${tenant}', 'Gelöscht', '2026-11-04', 'bruno', '${leftByMara}', null, null, '${deletedAt}', '${before}'),
              ('${keptTask}', '${tenant}', 'Lind anrufen', '2026-11-05', 'bruno', '${kept}', null, null, null, '${before}'),
              -- The task of the request, without its customer since 0169.
              ('${requestTask}', '${tenant}', 'Löschanfrage beantworten', '2026-11-06', 'lena', null, null, null, null, '${before}'),
              -- Emptied with the customer, at his job and at his site that stays.
              ('${atKeptJob}', '${tenant}', 'Gelöscht', '2026-11-07', 'bruno', null, '${keptJob}', null, '${deletedAt}', '${before}'),
              ('${atKeptSite}', '${tenant}', 'Gelöscht', '2026-11-08', 'bruno', null, null, '${keptSite}', '${deletedAt}', '${before}'),
              -- Not emptied by any deletion, and made after one at the site.
              ('${untouched}', '${tenant}', 'Zähler ablesen', '2026-11-09', 'bruno', null, null, '${keptSite}', null, '${before}'),
              ('${madeLater}', '${tenant}', 'Gelöscht', '2026-11-10', 'bruno', null, null, '${keptSite}', '${after}', '${after}'),
              ('${deletedLater}', '${tenant}', 'Gelöscht', '2026-11-15', 'bruno', null, null, '${keptSite}', '${after}', '${before}'),
              ('${siteUntouched}', '${tenant}', 'Zähler tauschen', '2026-11-11', 'bruno', null, null, '${erasedSite}', null, '${before}'),
              ('${siteMadeLater}', '${tenant}', 'Gelöscht', '2026-11-12', 'bruno', null, null, '${erasedSite}', '${after}', '${after}'),
              ('${atMaraSite}', '${tenant}', 'Gelöscht', '2026-11-13', 'bruno', null, null, '${maraSite}', '${deletedAt}', '${before}'),
              ('${atMaraJob}', '${tenant}', 'Gelöscht', '2026-11-14', 'bruno', null, '${maraJob}', null, '${deletedAt}', '${before}');
     insert into erasure_requests (id, tenant_id, customer_id, received_on, channel, status, answer_due_on, erased_at, created_by)
       values ('${request}', '${tenant}', '${erased}', '2026-10-06', 'email', 'erased', '2026-11-06', now(), 'bruno');
     insert into deadlines (tenant_id, kind, source_id, source_label, anchor_on, due_on, task_id, status, closed_at)
       values ('${tenant}', 'privacy.erasure_request', '${request}', 'Löschanfrage vom 06.10.2026', '2026-10-06',
               '2026-11-06', '${requestTask}', 'dropped', now());
     insert into deadlines (id, tenant_id, kind, source_id, source_label, installation_id, site_id, anchor_on, due_on, created_at)
       values ('${inspection}', '${tenant}', 'installation.inspection', '${cabinet}', 'Gelöscht', '${cabinet}',
               '${erasedSite}', '2022-11-01', '2026-11-01', '${before}'),
              ('${laterDeadline}', '${tenant}', 'maintenance.visit', '${newId()}', 'Wartung', null,
               '${erasedSite}', '2026-11-01', '2026-12-01', '${after}');
     insert into documents (id, tenant_id, customer_id, kind, status, document_date, subject)
       values ('${report}', '${tenant}', '${erased}', 'time_and_material_report', 'draft', '2026-08-01', 'Gelöscht');
     insert into deadlines (id, tenant_id, kind, source_id, source_label, customer_id, job_id, document_id, anchor_on, due_on, created_at)
       values ('${onCustomer}', '${tenant}', 'maintenance.visit', '${newId()}', 'Gelöscht', '${erased}', null, null,
               '2026-09-01', '2026-11-01', '${before}'),
              ('${onJob}', '${tenant}', 'maintenance.visit', '${newId()}', 'Gelöscht', null, '${keptJob}', null,
               '2026-09-01', '2026-11-01', '${before}'),
              ('${onDocument}', '${tenant}', 'maintenance.visit', '${newId()}', 'Gelöscht', null, null, '${report}',
               '2026-09-01', '2026-11-01', '${before}'),
              ('${customerLater}', '${tenant}', 'maintenance.visit', '${newId()}', 'Wartung', '${erased}', null, null,
               '2026-11-01', '2026-12-01', '${after}');
     insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by, created_at)
       values ('${tenant}', 'customer', '${erased}', 'Kunde', false, 12, 'lena', '${deletedAt}'),
              ('${tenant}', 'site', '${erasedSite}', 'Objekt', false, 30, 'lena', '${deletedAt}'),
              ('${tenant}', 'customer', '${leftByMara}', 'Kunde', false, 12, 'mara', '${deletedAt}'),
              ('${tenant}', 'site', '${maraSite}', 'Objekt', false, 30, 'lena', '${deletedAt}');
     commit;`,
  )
  await admin.query(
    `begin;
     select set_config('app.tenant_id', '${tenant}', true), set_config('app.reason', 'notification', true);
     ${mail(waiting, 'task_id', customerTask, 'Familie Berg')}
     ${mail(sent, 'task_id', jobTask, 'Küche Berg', 'sent')}
     ${mail(ofTheSite, 'deadline_id', inspection, 'Haus Berg')}
     ${mail(ofMara, 'task_id', maraTask, 'Familie Kern')}
     ${mail(ofKept, 'task_id', keptTask, 'Familie Lind')}
     ${mail(ofTheRequest, 'task_id', requestTask, 'Familie Berg', 'sent')}
     ${mail(ofKeptJob, 'task_id', atKeptJob, 'Bad Berg')}
     ${mail(ofKeptSite, 'task_id', atKeptSite, 'Haus Berg')}
     ${mail(ofUntouched, 'task_id', untouched, 'Haus Berg')}
     ${mail(ofMadeLater, 'task_id', madeLater, 'Haus Berg')}
     ${mail(ofDeletedLater, 'task_id', deletedLater, 'Haus Berg')}
     ${mail(ofSiteUntouched, 'task_id', siteUntouched, 'Haus Berg')}
     ${mail(ofSiteMadeLater, 'task_id', siteMadeLater, 'Haus Berg')}
     ${mail(ofLaterDeadline, 'deadline_id', laterDeadline, 'Haus Berg')}
     ${mail(ofMaraSite, 'task_id', atMaraSite, 'Haus Kern')}
     ${mail(ofOnCustomer, 'deadline_id', onCustomer, 'Familie Berg')}
     ${mail(ofOnJob, 'deadline_id', onJob, 'Bad Berg')}
     ${mail(ofOnDocument, 'deadline_id', onDocument, 'Bericht Berg')}
     ${mail(ofCustomerLater, 'deadline_id', customerLater, 'Familie Berg')}
     ${mail(ofMaraJob, 'task_id', atMaraJob, 'Bad Kern')}
     commit;`,
  )

  await runMigrations(ownerDatabaseUrl())
})

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin.end()
})

describe('the mails of deletions from before the correction', () => {
  it('are emptied, and a mail still waiting is given up', async () => {
    const { rows } = await admin.query<{ id: string }>(
      `select id, recipient_address, recipient_name, subject, body, status, last_error
         from mail_outbox where id = any ($1)`,
      [erasedMails],
    )

    expect(Object.fromEntries(rows.map(({ id, ...rest }) => [id, rest]))).toEqual({
      [waiting]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      [sent]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'sent',
        last_error: null,
      },
      [ofTheSite]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Objekt gelöscht',
      },
      [ofTheRequest]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'sent',
        last_error: null,
      },
      // Of a customer whose site stays: found through his job and his site.
      [ofKeptJob]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      [ofKeptSite]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      // Deadlines of the customer, written while his deletion ran.
      [ofOnCustomer]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      [ofOnJob]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      [ofOnDocument]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Kunde gelöscht',
      },
      // Of a site only its own deletion reaches: at it and at its job.
      [ofMaraSite]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Objekt gelöscht',
      },
      [ofMaraJob]: {
        recipient_address: '',
        recipient_name: null,
        subject: '',
        body: '',
        status: 'failed',
        last_error: 'Objekt gelöscht',
      },
    })
  })

  it('leave no value in the log, blacked out in the name of who deleted', async () => {
    const entries = await admin.query<{ values: number }>(
      `select count(*)::int as values from audit_entries
        where table_name = 'mail_outbox' and record_id = any ($1)
          and (old_value is not null or new_value is not null)`,
      [erasedMails],
    )
    const redactions = await admin.query<{ redacted_by: string; reason: string }>(
      `select distinct r.redacted_by, r.reason from audit_redactions r
         join audit_entries a on a.id = r.entry_id
        where a.table_name = 'mail_outbox' order by r.reason`,
    )

    expect(entries.rows[0]?.values).toBe(0)
    expect(redactions.rows).toEqual([
      {
        redacted_by: 'lena',
        reason:
          'Gelöscht nach dem Löschkonzept: ein Kunde, mit dem nichts mehr läuft, oder einer, der um das Löschen gebeten hat.',
      },
      {
        redacted_by: 'lena',
        reason:
          'Gelöscht nach dem Löschkonzept: ein Objekt eines gelöschten Kunden mit seinen Anlagen, dreißig Jahre nach dem letzten Protokoll oder Auftrag dort.',
      },
    ])
  })

  it('stay of a deletion whose person no longer leads, of a customer nobody deleted, and of what no deletion emptied', async () => {
    const { rows } = await admin.query<{ id: string; subject: string; status: string }>(
      'select id, subject, status from mail_outbox where id = any ($1)',
      [keptMails],
    )
    const redacted = await admin.query(
      `select 1 from audit_redactions r join audit_entries a on a.id = r.entry_id
        where a.record_id = any ($1)`,
      [keptMails],
    )

    expect(Object.fromEntries(rows.map(({ id, ...rest }) => [id, rest]))).toEqual({
      [ofMara]: { subject: 'Fällig: Familie Kern', status: 'pending' },
      [ofKept]: { subject: 'Fällig: Familie Lind', status: 'pending' },
      // A task at a site of a deleted customer that his deletion did not
      // empty, one made after it, one deleted after it, and the same at a
      // deleted site.
      [ofUntouched]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      [ofMadeLater]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      [ofDeletedLater]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      [ofSiteUntouched]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      [ofSiteMadeLater]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      // A deadline at the deleted site made after its deletion.
      [ofLaterDeadline]: { subject: 'Fällig: Haus Berg', status: 'pending' },
      // A deadline of the deleted customer made after his deletion.
      [ofCustomerLater]: { subject: 'Fällig: Familie Berg', status: 'pending' },
    })
    expect(redacted.rowCount).toBe(0)
  })

  it('keep the chain of the log whole, and FORCE where it was', async () => {
    const chain = await admin.query('select problem from verify_audit_chain($1)', [tenant])
    const forced = await admin.query<{ relname: string }>(
      `select relname from pg_class
        where relname in ('mail_outbox', 'audit_entries', 'audit_redactions', 'tasks', 'deadlines')
          and not relforcerowsecurity`,
    )

    expect(chain.rows).toEqual([{ problem: null }])
    expect(forced.rows).toEqual([])
  })
})
