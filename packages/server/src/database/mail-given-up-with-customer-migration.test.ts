import { rmSync } from 'node:fs'

import { newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrations.js'
import { connect, migrationsFolderUpTo, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Migration 0171 with the mails written before 0136 (GHSA-f2jx-4jhv-f898),
 * tested the way an installation goes through it: a database on 0170 with
 * waiting mails that name no customer, then the migrations of this release.
 * Each one still waiting gets the customer the pass reads from what it is
 * about, so that restricting or deleting him gives it up like a later one.
 */

/** The migrations up to 0170, the last before the correction. */
const beforeCorrection = 171

const tenant = newId<'tenant'>()
const berg = newId<'customer'>()
const lind = newId<'customer'>()
const kern = newId<'customer'>()
const voss = newId<'customer'>()
const offer = newId<'document'>()
const lindJob = newId<'job'>()
const kernJob = newId<'job'>()
const vossJob = newId<'job'>()
const visit = newId<'appointment'>()
const request = newId()

const reminder = newId()
const ofDocument = newId()
const ofJob = newId()
const ofAppointment = newId()
const sent = newId()
const toStaff = newId()
const named = newId()

let admin: Pool
let folder: string

/** A mail as a release before 0136 wrote it, without a customer. */
function mail(
  id: string,
  kind: string,
  columns: Record<string, string>,
  status = 'pending',
  cause = `${kind}:${id}`,
) {
  const names = Object.keys(columns)
  const values = names.map((name) => `'${columns[name]}'`)

  return `insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, subject, body,
            status${names.map((name) => `, ${name}`).join('')})
          values ('${id}', '${tenant}', '${kind}', '${cause}', 'Elektro Nord',
            'kunde@example.org', 'Betreff', 'Guten Tag', '${status}'${values.map((value) => `, ${value}`).join('')});`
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
       values ('${tenant}', 'owner', 'Inhaber', '{}', true);
     insert into memberships (tenant_id, user_id, roles) values ('${tenant}', 'lena', '{owner}');
     insert into customers (id, tenant_id, kind, name)
       values ('${berg}', '${tenant}', 'private', 'Familie Berg'), ('${lind}', '${tenant}', 'private', 'Familie Lind'),
              ('${kern}', '${tenant}', 'private', 'Familie Kern'), ('${voss}', '${tenant}', 'private', 'Familie Voss');
     insert into documents (id, tenant_id, customer_id, kind, status, document_date, subject)
       values ('${offer}', '${tenant}', '${lind}', 'quote', 'issued', '2026-08-01', 'Wallbox');
     insert into jobs (id, tenant_id, customer_id, kind, status, designation)
       values ('${lindJob}', '${tenant}', '${lind}', 'service', 'active', 'Wallbox'),
              ('${kernJob}', '${tenant}', '${kern}', 'service', 'active', 'Zählerschrank'),
              ('${vossJob}', '${tenant}', '${voss}', 'service', 'active', 'Steckdosen');
     insert into appointments (id, tenant_id, job_id, starts_at, ends_at)
       values ('${visit}', '${tenant}', '${vossJob}', '2026-12-10 08:00+01', '2026-12-10 10:00+01');
     insert into erasure_requests (id, tenant_id, customer_id, received_on, channel, answer_due_on, created_by)
       values ('${request}', '${tenant}', '${voss}', '2026-11-20', 'letter', '2026-12-20', 'lena');
     ${mail(reminder, 'customer_reminder', {}, 'pending', `customer_reminder:maintenance:${berg}:${newId()}:2026-12-15`)}
     -- Through its document, not the job beside it, as the pass reads it.
     ${mail(ofDocument, 'document', { document_id: offer, job_id: kernJob })}
     ${mail(ofJob, 'job_instructions', { job_id: kernJob })}
     ${mail(ofAppointment, 'appointment_confirmation', { appointment_id: visit })}
     -- Sent already, and one to somebody of the staff about nothing of a customer.
     ${mail(sent, 'job_instructions', { job_id: kernJob }, 'sent')}
     ${mail(toStaff, 'task_due', {})}
     -- Written for a customer already: it keeps him.
     ${mail(named, 'job_instructions', { job_id: kernJob, customer_id: berg })}
     commit;`,
  )
  await runMigrations(ownerDatabaseUrl())
}, 120_000)

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true })
  await admin?.end()
})

/** The customer and status of every mail of the business, by its id. */
async function mails(): Promise<Record<string, { customer: string | null; status: string }>> {
  const { rows } = await admin.query<{ id: string; customer_id: string | null; status: string }>(
    'select id, customer_id, status from mail_outbox where tenant_id = $1',
    [tenant],
  )

  return Object.fromEntries(
    rows.map((row) => [row.id, { customer: row.customer_id, status: row.status }]),
  )
}

describe('the waiting mails from before 0136', () => {
  it('get the customer of what they are about, and only those that wait without one', async () => {
    expect(await mails()).toEqual({
      [reminder]: { customer: berg, status: 'pending' },
      [ofDocument]: { customer: lind, status: 'pending' },
      [ofJob]: { customer: kern, status: 'pending' },
      [ofAppointment]: { customer: voss, status: 'pending' },
      [sent]: { customer: null, status: 'sent' },
      [toStaff]: { customer: null, status: 'pending' },
      [named]: { customer: berg, status: 'pending' },
    })
  })

  it('keep FORCE where it was', async () => {
    const { rows } = await admin.query<{ relname: string }>(
      `select relname from pg_class
        where relname in ('mail_outbox', 'customers', 'documents', 'jobs', 'appointments', 'audit_entries')
          and not relforcerowsecurity`,
    )

    expect(rows).toEqual([])
  })

  it('are given up once their customer is deleted or restricted', async () => {
    await admin.query('update customers set deleted_at = now() where id = $1', [kern])
    await admin.query(
      `begin;
       select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'lena', true),
              set_config('app.reason', 'Löschanfrage beantwortet', true);
       update erasure_requests set status = 'restricted', restricted_at = now() where id = $2;
       commit;`
        .replaceAll('$1', `'${tenant}'`)
        .replaceAll('$2', `'${request}'`),
    )

    const after = await mails()

    expect(after[ofJob]?.status).toBe('failed')
    expect(after[ofAppointment]?.status).toBe('failed')
    expect([after[reminder]?.status, after[ofDocument]?.status, after[toStaff]?.status]).toEqual([
      'pending',
      'pending',
      'pending',
    ])
  })
})
