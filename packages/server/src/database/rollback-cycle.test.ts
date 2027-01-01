import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { migrationRole, newId } from '@opengewerk/platform-server'
import { Pool } from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { migrationsFolder, readMigrationIndex } from './migrations.js'
import { connect, ownerDatabaseUrl, resetSchema } from './test-database.js'

/**
 * Every migration run, taken back and run again, with the roles of an
 * installation (#1525): the update runs as the owner of the tables, the
 * rollback as the superuser, the way `docs/entwicklung.md` has it. A rollback
 * that makes a type anew leaves it with the superuser, and one that leaves a
 * value in an enum leaves it in the way: either way the next update stops.
 * The test of the whole way down and back sees neither, for at its end no
 * type is left.
 *
 * The files go through a connection of each role and not through the runner:
 * what it adds is its record, and starting it twice for every migration would
 * take minutes.
 */

const migrations = readMigrationIndex(migrationsFolder).map(({ tag }) => tag)

let superuser: Pool
let owner: Pool

beforeEach(async () => {
  superuser ??= await connect()
  await resetSchema(superuser)
  owner ??= new Pool({ connectionString: ownerDatabaseUrl(), max: 1 })
})

afterAll(async () => {
  await owner.end()
  await superuser.end()
})

/** Sends a file in one transaction, as the runner and `psql -1` do. */
async function send(through: Pool, ...path: string[]): Promise<void> {
  const client = await through.connect()

  try {
    await client.query('begin')

    for (const statement of readFileSync(join(migrationsFolder, ...path), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      await client.query(statement)
    }

    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

const update = (tag: string) => send(owner, `${tag}.sql`)
const takeBack = (tag: string) => send(superuser, 'down', `${tag}.sql`)

/** What in `public` belongs to somebody other than the role that migrates. */
async function ownedByOthers(): Promise<string[]> {
  const { rows } = await superuser.query<{ name: string }>(
    `select name from (
       select oid, relname as name, relowner as owner from pg_class
        where relnamespace = 'public'::regnamespace
       union all
       select oid, typname, typowner from pg_type where typnamespace = 'public'::regnamespace
       union all
       select oid, proname || '()', proowner from pg_proc
        where pronamespace = 'public'::regnamespace
     ) made
      where owner <> $1::regrole
        and not exists (select 1 from pg_depend d
                         where d.objid in (made.oid, (select typelem from pg_type where oid = made.oid))
                           and d.deptype = 'e')
      order by name`,
    [migrationRole],
  )

  return rows.map((row) => row.name)
}

/** The values of every enum in `public`, in their order. */
async function enumValues(): Promise<Map<string, string[]>> {
  const { rows } = await superuser.query<{ type: string; values: string[] }>(
    `select t.typname as type, array_agg(e.enumlabel::text order by e.enumsortorder) as values
       from pg_type t join pg_enum e on e.enumtypid = t.oid
      where t.typnamespace = 'public'::regnamespace
      group by t.typname`,
  )

  return new Map(rows.map(({ type, values }) => [type, values]))
}

describe('a migration taken back', () => {
  it('leaves nothing with the superuser and runs again with the next update', async () => {
    for (const tag of migrations) {
      const before = await enumValues()

      await update(tag)
      await takeBack(tag)

      // With its name, so that a failure says which rollback it is.
      expect([tag, ...(await ownedByOthers())]).toEqual([tag])

      // Every value there was before stands where it stood: a rollback that
      // forgets one deletes the rows that carry it. One that the migration
      // added with IF NOT EXISTS may stay beside them.
      const after = await enumValues()

      for (const [type, values] of before) {
        const left = after.get(type)?.filter((value) => values.includes(value))

        expect([tag, type, left]).toEqual([tag, type, values])
      }

      await update(tag).catch((cause: unknown) => {
        throw new Error(`${tag} does not run again after its rollback`, { cause })
      })
    }
  }, 120_000)

  it('stops while instructions for a service call were sent, without their job as well', async () => {
    const last = migrations.findIndex((tag) => tag.startsWith('0120_'))
    const tag = migrations[last]!
    const tenant = newId<'tenant'>()

    for (const earlier of migrations.slice(0, last + 1)) {
      await update(earlier)
    }

    await superuser.query('insert into tenants (id, name) values ($1, $2)', [
      tenant,
      'Elektro Nord GmbH',
    ])
    await superuser.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, subject, body)
         values ($1, 'job_instructions', 'service', 'Elektro Nord', 'kunde@example.de', 'Betreff', 'Text')`,
      [tenant],
    )

    await expect(takeBack(tag)).rejects.toThrow('Die Rücknahme von 0120 würde sie löschen')

    const { rows } = await superuser.query('select kind::text from mail_outbox')

    expect(rows).toEqual([{ kind: 'job_instructions' }])
  }, 60_000)

  it('takes along what carries a value of an enum it added, and leaves the rest', async () => {
    const first = migrations.findIndex((tag) => tag.startsWith('0099_'))
    const tenant = newId<'tenant'>()

    for (const tag of migrations) {
      await update(tag)
    }

    await superuser.query('insert into tenants (id, name) values ($1, $2)', [
      tenant,
      'Elektro Nord GmbH',
    ])
    await superuser.query(
      "insert into auth_users (id, name, email) values ('jonas', 'Jonas', 'jonas@example.de')",
    )
    await superuser.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'jonas', '{technician}')",
      [tenant],
    )
    await superuser.query(
      `insert into tenant_parameters (tenant_id, key, valid_from, unit, value) values
         ($1, 'invoice.payment_term_days', '2026-01-01', 'days', 14),
         ($1, 'emergency.night_flat_cents', '2026-01-01', 'cents', 5000),
         ($1, 'emergency.night_from_minute', '2026-01-01', 'minutes', 1200),
         ($1, 'appointment.mail_to_customer', '2026-01-01', 'flag', 1),
         ($1, 'customer_reminder.mail', '2026-01-01', 'flag', 1),
         ($1, 'material.markup_basis_points', '2026-01-01', 'basis_points', 1000),
         ($1, 'wage.sunday_basis_points', '2026-01-01', 'basis_points', 5000),
         ($1, 'invoice.transfer_code', '2026-01-01', 'flag', 1)`,
      [tenant],
    )
    await superuser.query(
      `insert into number_ranges (tenant_id, key, pattern) values
         ($1, 'job', 'A-{NR}'), ($1, 'contract', 'V-{NR}')`,
      [tenant],
    )
    await superuser.query(
      `with phone as (
         insert into push_subscriptions (tenant_id, user_id, entry, label, endpoint, p256dh, auth)
           values ($1, 'jonas', 'site', 'Telefon', 'https://push.example.com/jonas', 'p', 'a')
           returning id)
       insert into push_outbox (tenant_id, kind, cause, subscription_id, title, body, url, expires_at)
         select $1, kind::push_kind, kind, phone.id, 'Titel', 'Text', '/', now() + interval '1 day'
           from phone, unnest(array['task_due', 'appointment', 'leave_request', 'leave_decision',
                                    'infected_file']) kind`,
      [tenant],
    )
    await superuser.query(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, subject, body)
         select $1, kind::mail_kind, kind, 'Elektro Nord', 'jonas@example.de', 'Betreff', 'Text'
           from unnest(array['task_due', 'infected_file']) kind`,
      [tenant],
    )

    for (const tag of migrations.slice(first).reverse()) {
      await takeBack(tag)
    }

    const kept = async (table: string, column: string) => {
      const { rows } = await superuser.query<{ value: string }>(
        `select ${column}::text as value from ${table}`,
      )

      return rows.map((row) => row.value)
    }

    expect(await kept('tenant_parameters', 'key')).toEqual(['invoice.payment_term_days'])
    expect(await kept('number_ranges', 'key')).toEqual(['job'])
    expect(await kept('push_outbox', 'kind')).toEqual(['task_due'])
    expect(await kept('mail_outbox', 'kind')).toEqual(['task_due'])

    for (const tag of migrations.slice(first)) {
      await update(tag)
    }
  }, 60_000)
})
