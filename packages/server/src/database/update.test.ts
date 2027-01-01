import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import {
  defaultLetterPaperLayout,
  documentContentVersion,
  permissions,
  type RoleKey,
  roles,
  shippedRoles,
} from '@opengewerk/domain'
import { MigrationHistoryError, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { migrationsFolder, readMigrationIndex, runMigrations } from './migrations.js'
import type { AddedMigration } from './test-database.js'
import {
  appliedMigrationCount,
  changeMigration,
  columnNames,
  connect,
  migrationsFolderUpTo,
  ownerDatabaseUrl,
  resetSchema,
  revertMigration,
  tableNames,
} from './test-database.js'

/**
 * What an update has to survive, tested the way an installation goes through
 * it: a database on the state an older release left behind, then the migration
 * run of the current one against exactly that.
 *
 * The interesting case is not the empty database. It is the one with data in
 * it, because that is where a migration first learns what it forgot, and it is
 * the state nobody can try out again afterwards.
 */

/**
 * How many migrations the older release carried. Four leaves the two that
 * follow as the ones to pass over: 0004 hangs five columns on every table that
 * holds records, 0005 brings the rule engine. Both have to get along with rows
 * that are already there.
 */
const olderRelease = 4

const tenant = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const customerOfTheContact = newId<'customer'>()

let admin: Pool
const folders: string[] = []

beforeAll(async () => {
  admin = await connect()
})

afterAll(async () => {
  await admin.end()

  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** The migrations folder of an older release, removed again when tests end. */
function releaseFolder(count: number, ...added: AddedMigration[]): string {
  const folder = migrationsFolderUpTo(count, ...added)
  folders.push(folder)

  return folder
}

/**
 * A database on the older state, with the kind of data that makes a migration
 * fail: rows in the tables it wants to change, and an audit chain over them.
 */
async function olderInstallation(): Promise<void> {
  await resetSchema(admin)
  await runMigrations(ownerDatabaseUrl(), releaseFolder(olderRelease))

  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
  await admin.query(
    "insert into customers (tenant_id, kind, name) values ($1, 'business', 'Bauherr Nord'), " +
      "($1, 'private', 'Familie Weber')",
    [tenant.id],
  )
  await admin.query("update customers set city = 'Mannheim' where name = 'Bauherr Nord'")
}

interface Chain {
  readonly nextSequence: string
  readonly headHash: string | null
}

async function chain(): Promise<Chain> {
  const { rows } = await admin.query<{ next_sequence: string; head_hash: string | null }>(
    'select next_sequence, head_hash from audit_chains where tenant_id = $1',
    [tenant.id],
  )

  const row = rows[0]

  if (!row) {
    throw new Error('The tenant has no audit chain')
  }

  return { nextSequence: row.next_sequence, headHash: row.head_hash }
}

/** The fingerprint of one entry of the log, by its place in the chain. */
async function entryAt(sequence: number): Promise<{ hash: string; previous: string | null }> {
  const { rows } = await admin.query<{ hash: string; previous: string | null }>(
    `select hash, previous_hash as previous from audit_entries
      where tenant_id = $1 and sequence = $2`,
    [tenant.id, sequence],
  )

  const row = rows[0]

  if (!row) {
    throw new Error(`The log has no entry ${String(sequence)}`)
  }

  return row
}

/** What the database says about its own log: null when nothing is broken. */
async function chainProblem(): Promise<string | null> {
  const { rows } = await admin.query<{ problem: string | null }>(
    'select problem from verify_audit_chain($1)',
    [tenant.id],
  )

  return rows[0]?.problem ?? null
}

async function customerNames(): Promise<string[]> {
  const { rows } = await admin.query<{ name: string }>('select name from customers order by name')

  return rows.map((row) => row.name)
}

async function addCustomer(name: string): Promise<void> {
  await admin.query("insert into customers (tenant_id, kind, name) values ($1, 'business', $2)", [
    tenant.id,
    name,
  ])
}

/**
 * Everything the error chain says. The runner wraps the database error in one
 * of its own that repeats only the statement, so the sentence naming the
 * column sits one or two causes further down.
 */
function reasonOf(error: unknown): string {
  const sentences: string[] = []
  let current: unknown = error

  while (current instanceof Error) {
    sentences.push(current.message)
    current = (current as { cause?: unknown }).cause
  }

  return sentences.join(' | ')
}

describe('an update from an older release', () => {
  it('carries the data across two migrations and leaves the audit chain whole', async () => {
    await olderInstallation()

    expect(await appliedMigrationCount(admin)).toBe(olderRelease)
    expect(await columnNames(admin, 'customers')).not.toContain('change_sequence')

    const before = await chain()
    expect(Number(before.nextSequence)).toBeGreaterThan(3)

    // The update itself: the call the migration container makes, against the
    // folder of the current image.
    await runMigrations(ownerDatabaseUrl())

    expect(await appliedMigrationCount(admin)).toBe(readMigrationIndex().length)
    expect(await tableNames(admin)).toContain('tenant_parameters')
    expect(await columnNames(admin, 'customers')).toContain('change_sequence')
    expect(await customerNames()).toEqual(['Bauherr Nord', 'Familie Weber'])

    // The rows written before the update carry the new columns with their
    // defaults. A NOT NULL column without one would have stopped the update,
    // which is the reason to look rather than assume.
    const { rows: stamped } = await admin.query<{ version: number }>(
      'select version from customers order by name',
    )
    expect(stamped.map((row) => row.version)).toEqual([1, 1])

    // The chain is the part that cannot be repaired afterwards. Its head was
    // computed over entries the update passes over, so a column added to the
    // log itself would turn up here as a forgery.
    //
    // The update adds to it: 0063 gives the business its roles as rows, and
    // those are changes like any other. So what is held here is that every
    // entry from before stands as it stood, that the first one after them
    // builds on the head the chain had, and that nothing but those roles came
    // in.
    const lastBefore = Number(before.nextSequence) - 1
    const after = await chain()

    expect((await entryAt(lastBefore)).hash).toBe(before.headHash)
    expect((await entryAt(lastBefore + 1)).previous).toBe(before.headHash)
    expect(await chainProblem()).toBeNull()

    const { rows: added } = await admin.query<{ table_name: string; reason: string | null }>(
      `select distinct table_name, reason from audit_entries
        where tenant_id = $1 and sequence > $2`,
      [tenant.id, lastBefore],
    )

    expect(added).toEqual([{ table_name: 'tenant_roles', reason: 'migration' }])

    // And it goes on from where it stands, rather than starting again beside it.
    await addCustomer('Nach dem Update')

    expect(Number((await chain()).nextSequence)).toBeGreaterThan(Number(after.nextSequence))
    expect(await chainProblem()).toBeNull()
  })

  it('rolls the whole update back when one migration fails, and names the reason', async () => {
    await olderInstallation()

    const namesBefore = await customerNames()
    const chainBefore = await chain()

    // Two migrations, the second of which only works on an empty table. That
    // is the mistake this really guards against: a column added without a
    // default passes every development database that has no rows in it yet.
    const broken = releaseFolder(
      olderRelease,
      { tag: '0004_first_step', sql: 'CREATE TABLE "warranties" ("id" uuid PRIMARY KEY);' },
      {
        tag: '0005_second_step',
        sql: 'ALTER TABLE "customers" ADD COLUMN "credit_limit" numeric(12, 2) NOT NULL;',
      },
    )

    const failure = await runMigrations(ownerDatabaseUrl(), broken).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(reasonOf(failure)).toContain('credit_limit')

    // All or nothing. The first migration ran without complaint, and its table
    // is gone as well, because both were inside one transaction.
    expect(await tableNames(admin)).not.toContain('warranties')
    expect(await columnNames(admin, 'customers')).not.toContain('credit_limit')
    expect(await appliedMigrationCount(admin)).toBe(olderRelease)

    // Runnable, not merely unharmed: the old release goes on writing to this
    // database, and the log goes on with it.
    expect(await customerNames()).toEqual(namesBefore)
    await addCustomer('Nach dem Fehlschlag')

    expect(Number((await chain()).nextSequence)).toBeGreaterThan(Number(chainBefore.nextSequence))
    expect(await chainProblem()).toBeNull()
  })

  it('refuses to take a kind away from a board that still carries it', async () => {
    // `meter_cabinet` leaves `distribution_board_kind` in 0008. It leaves the
    // code, not a database somebody has already filled, and a cast that simply
    // went through would put such a board on a kind nobody chose for it. The
    // database refuses instead, and this is that refusal written down: the
    // whole update stops, the row keeps what it says, and the reason names the
    // value rather than the file.
    //
    // The release is looked up by the tag, not counted. A count would be right
    // today and point at the wrong migration the next time one is added.
    const beforeTheChange = readMigrationIndex().findIndex(
      (entry) => entry.tag === '0008_anlagenarten',
    )
    expect(beforeTheChange).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(beforeTheChange))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `with customer as (
         insert into customers (tenant_id, kind, name)
           values ($1, 'business', 'Hausverwaltung Süd') returning id
       ), site as (
         insert into sites (tenant_id, customer_id, designation)
           select $1, id, 'Haus 4' from customer returning id
       ), installation as (
         insert into installations (tenant_id, site_id, kind, designation)
           select $1, id, 'meter_cabinet', 'Zählerschrank' from site returning id
       )
       insert into distribution_boards (tenant_id, installation_id, kind, designation)
         select $1, id, 'meter_cabinet', 'Zählerschrank' from installation`,
      [tenant.id],
    )

    const failure = await runMigrations(ownerDatabaseUrl()).catch((error: unknown) => error)

    expect(reasonOf(failure)).toContain('meter_cabinet')
    expect(await appliedMigrationCount(admin)).toBe(beforeTheChange)

    const { rows } = await admin.query<{ kind: string }>('select kind from distribution_boards')
    expect(rows.map((row) => row.kind)).toEqual(['meter_cabinet'])
  })

  it('refuses to tie a reference to its business while it points into another one', async () => {
    // Up to 0031 a key on the id alone let a record of one business hang on
    // a record of the next, and nothing in the database said no. 0031 builds
    // the keys over the tenant, and a row that already crosses over would
    // make that fail with a sentence about a constraint. Worse would be to
    // repair it: which of the two businesses the site belongs to is not
    // something a migration can know. So it counts first, names what it
    // found, and stops.
    const beforeTheChange = readMigrationIndex().findIndex(
      (entry) => entry.tag === '0031_references_in_tenant',
    )
    expect(beforeTheChange).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(beforeTheChange))

    const other = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }
    await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
      tenant.id,
      tenant.name,
      other.id,
      other.name,
    ])

    const planted = await admin.query<{ customer: string; site: string }>(
      `with customer as (
         insert into customers (tenant_id, kind, name) values ($1, 'business', 'Bauherr Süd')
           returning id
       )
       insert into sites (tenant_id, customer_id, designation)
         select $1, id, 'Haus Süd' from customer returning customer_id as customer, id as site`,
      [other.id],
    )
    const foreign = planted.rows[0]
    if (!foreign) {
      throw new Error('The other business has no site to point at')
    }

    // One site of this business on a customer of the other, two installations
    // on a site of the other: one of each count, so the sentence is tried in
    // both forms.
    await admin.query(
      "insert into sites (tenant_id, customer_id, designation) values ($1, $2, 'Übergriff')",
      [tenant.id, foreign.customer],
    )
    await admin.query(
      `insert into installations (tenant_id, site_id, kind, designation)
         values ($1, $2, 'meter', 'Zähler 1'), ($1, $2, 'meter', 'Zähler 2')`,
      [tenant.id, foreign.site],
    )

    const failure = await runMigrations(ownerDatabaseUrl()).catch((error: unknown) => error)

    expect(reasonOf(failure)).toContain('sites.customer_id mit 1 Zeile')
    expect(reasonOf(failure)).toContain('installations.site_id mit 2 Zeilen')
    expect(await appliedMigrationCount(admin)).toBe(beforeTheChange)

    // Nothing bent into shape: the site still points where it did.
    const { rows: crossing } = await admin.query<{ customer_id: string }>(
      "select customer_id from sites where designation = 'Übergriff'",
    )
    expect(crossing.map((row) => row.customer_id)).toEqual([foreign.customer])

    // The check lifts FORCE to see the rows at all, and the failed update has
    // to leave it as it was. A table left without it would show its owner
    // every business, and nothing would ever say so.
    const { rows: unforced } = await admin.query<{ relname: string }>(
      `select relname from pg_class
        where relnamespace = 'public'::regnamespace and relkind = 'r'
          and relrowsecurity and not relforcerowsecurity`,
    )
    expect(unforced).toEqual([])

    // Put right, the same update goes through, which is what the sentence
    // tells whoever reads it to do.
    const own = await admin.query<{ id: string }>(
      "insert into customers (tenant_id, kind, name) values ($1, 'business', 'Bauherr Nord') returning id",
      [tenant.id],
    )
    await admin.query("update sites set customer_id = $1 where designation = 'Übergriff'", [
      own.rows[0]?.id,
    ])
    await admin.query(
      "update installations set site_id = (select id from sites where designation = 'Übergriff')",
    )

    await runMigrations(ownerDatabaseUrl())
    expect(await appliedMigrationCount(admin)).toBe(readMigrationIndex().length)
  })

  it('refuses to keep a chain from branching while a document already has two successors', async () => {
    // Up to 0033 any number of successors could be made out of one document,
    // and a final invoice next to a progress invoice deducted nothing of it.
    // 0033 allows one that counts. Which of two stays is a person's decision,
    // so the migration counts first, names the number, and stops.
    const beforeTheChange = readMigrationIndex().findIndex(
      (entry) => entry.tag === '0033_one_successor',
    )
    expect(beforeTheChange).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(beforeTheChange))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const planted = await admin.query<{ id: string; customer_id: string }>(
      `with customer as (
         insert into customers (tenant_id, kind, name) values ($1, 'business', 'Bauherr Nord')
           returning id
       )
       insert into documents (tenant_id, customer_id, kind, document_date)
         select $1, id, 'quote', '2026-09-01' from customer returning id, customer_id`,
      [tenant.id],
    )
    const quote = planted.rows[0]
    if (!quote) {
      throw new Error('There is no quote to make successors out of')
    }

    const side = await admin.query<{ id: string; kind: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date, predecessor_document_id)
         values ($1, $2, 'progress_invoice', '2026-09-02', $3),
                ($1, $2, 'final_invoice', '2026-09-02', $3)
         returning id, kind`,
      [tenant.id, quote.customer_id, quote.id],
    )

    const failure = await runMigrations(ownerDatabaseUrl()).catch((error: unknown) => error)

    expect(reasonOf(failure)).toContain('Aus einem Beleg ist schon mehr als ein Folgebeleg')
    expect(await appliedMigrationCount(admin)).toBe(beforeTheChange)

    // The count lifts FORCE to see the rows, and a failed update leaves it on.
    const { rows: unforced } = await admin.query<{ relname: string }>(
      `select relname from pg_class
        where relnamespace = 'public'::regnamespace and relkind = 'r'
          and relrowsecurity and not relforcerowsecurity`,
    )
    expect(unforced).toEqual([])

    // A deleted draft does not count, so deleting the second one is the way
    // on the sentence names, and the same update goes through.
    await admin.query('update documents set deleted_at = now() where id = $1', [
      side.rows.find((row) => row.kind === 'final_invoice')?.id,
    ])

    await runMigrations(ownerDatabaseUrl())
    expect(await appliedMigrationCount(admin)).toBe(readMigrationIndex().length)
  })
})

/**
 * 0042 gives every job that is closed already the day it was closed (#140),
 * with the day of its last change standing in for it, so that the closed jobs
 * stay their thirty days on a technician's device from there instead of all
 * leaving at once. Planted as the superuser before 0042, updated as an
 * installation is.
 */
describe('the jobs closed before 0042', () => {
  it('get the day of their last change as the day they were closed', async () => {
    const before = readMigrationIndex().findIndex((entry) => entry.tag === '0042_device_scope')
    expect(before).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const customer = newId<'customer'>()
    const done = newId<'job'>()
    const running = newId<'job'>()

    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Berg')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into jobs (id, tenant_id, customer_id, kind, status, designation)
         values ($1, $3, $4, 'service', 'completed', 'Zählerschrank'),
                ($2, $3, $4, 'service', 'active', 'Wallbox')`,
      [done, running, tenant.id, customer],
    )

    const { rows: stamped } = await admin.query<{ updated_at: Date }>(
      'select updated_at from jobs where id = $1',
      [done],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; closed_at: Date | null }>(
      'select id, closed_at from jobs',
    )
    const closedAt = (id: string) => rows.find((row) => row.id === id)?.closed_at ?? null

    expect(closedAt(done)?.getTime()).toBe(stamped[0]?.updated_at.getTime())
    expect(closedAt(running)).toBeNull()
  })
})

/**
 * An instance set up before 0051 has no operator (#188), and its area would
 * be shut to everybody. 0051 names the account whose membership the first run
 * wrote, found in the log of that business, and nobody else. The rows are
 * planted as the superuser with the reasons the application writes, the way a
 * first run and a later invitation left them.
 */
describe('the operators of an instance set up before 0051', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0051_instance')

  it('get the account of the first run, and only that one', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))

    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query("select set_config('app.reason', 'instance.setup', true)")
      await client.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
      await client.query(
        `insert into auth_users (id, name, email)
           values ('first', 'Olga Owner', 'olga@example.de'), ('later', 'Britta Büro', 'britta@example.de')`,
      )
      await client.query(
        "insert into memberships (tenant_id, user_id, roles) values ($1, 'first', '{owner}')",
        [tenant.id],
      )
      await client.query("select set_config('app.reason', 'membership.create', true)")
      await client.query(
        "insert into memberships (tenant_id, user_id, roles) values ($1, 'later', '{owner}')",
        [tenant.id],
      )
      await client.query('commit')
    } finally {
      client.release()
    }

    await runMigrations(ownerDatabaseUrl())

    const { rows: operators } = await admin.query<{ user_id: string }>(
      'select user_id from instance_operators',
    )

    expect(operators.map((row) => row.user_id)).toEqual(['first'])

    const { rows: settings } = await admin.query<{ hosts: string[]; backup_time: string }>(
      'select mail_internal_hosts as hosts, backup_time::text as backup_time from instance_settings',
    )

    expect(settings).toEqual([{ hosts: [], backup_time: '02:30:00' }])

    // Both in the log of the instance, as something the migration did.
    const { rows: logged } = await admin.query<{ table_name: string; reason: string | null }>(
      `select distinct table_name, reason from instance_changes
        where operation = 'insert' order by table_name`,
    )

    expect(logged).toEqual([
      { table_name: 'instance_operators', reason: 'migration' },
      { table_name: 'instance_settings', reason: 'migration' },
    ])
  })

  it('leave an instance nobody set up without one, for the first run to name', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query('select 1 from instance_operators')

    expect(rows).toEqual([])
  })
})

/**
 * Until 0063 what a role may do stood in the code. From 0063 on it stands in
 * the rows of the business, and a business that was there before gets the
 * three roles with exactly the rights the code gave them, so that everybody
 * may do after the update what they could before it.
 *
 * This is the test the migration names. It holds the rows of a business from
 * before it against the roles the code ships, every role against every right.
 * It is also what a later change runs into: a right given to one of the three
 * roles in the code, without a migration that writes it into the rows that
 * are there, leaves a business from before without it, and shows here.
 */
describe('the businesses that were there before 0063', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0063_tenant_roles')
  const second = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

  interface RoleRow {
    readonly key: string
    readonly label: string
    readonly rights: string[]
    readonly leads: boolean
    readonly secondFactor: boolean
  }

  async function rolesOf(tenantId: string): Promise<RoleRow[]> {
    const { rows } = await admin.query<RoleRow>(
      `select key, label, rights, leads, second_factor as "secondFactor"
         from tenant_roles where tenant_id = $1 order by id`,
      [tenantId],
    )

    return rows
  }

  it('get the three roles with the rights the code gave them, right for right', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
      tenant.id,
      tenant.name,
      second.id,
      second.name,
    ])

    await runMigrations(ownerDatabaseUrl())

    for (const business of [tenant, second]) {
      const rows = await rolesOf(business.id)

      // The three, in the order a screen lists them, each with its name and
      // the two things about it that are not rights.
      expect(
        rows.map(({ key, label, leads, secondFactor }) => ({ key, label, leads, secondFactor })),
      ).toEqual(
        shippedRoles.map(({ key, label, leads, secondFactor }) => ({
          key,
          label,
          leads,
          secondFactor,
        })),
      )

      // Every role against every right, one at a time, so that a failure
      // names the role and the right.
      for (const row of rows) {
        for (const permission of permissions) {
          expect({ role: row.key, permission, held: row.rights.includes(permission) }).toEqual({
            role: row.key,
            permission,
            held: roles[row.key as RoleKey].permissions.includes(permission),
          })
        }

        // And nothing the code does not know.
        expect(
          row.rights.filter((right) => !(permissions as readonly string[]).includes(right)),
        ).toEqual([])
      }
    }

    // In the log of each business as something the migration did, and the
    // chain holds.
    const { rows: logged } = await admin.query<{ tenant_id: string; reason: string | null }>(
      `select distinct tenant_id, reason from audit_entries
        where table_name = 'tenant_roles' order by tenant_id`,
    )

    expect(logged).toEqual(
      [tenant.id, second.id].sort().map((id) => ({ tenant_id: id, reason: 'migration' })),
    )
    expect(await chainProblem()).toBeNull()
  })

  it('leave an instance nobody set up without a row, for the first run to write them', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query('select 1 from tenant_roles')

    expect(rows).toEqual([])
  })
})

/**
 * A passkey stored while the plugin was on without confirmation or list
 * (GHSA-jghx-6wmh-mpcj) would sign in again once passkeys came back. 0052
 * takes every one of them, and only them: the account stays.
 */
describe('the passkeys stored before 0052', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0052_passkeys')

  it('are gone after the update, and the account with its password is not', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query(
      "insert into auth_users (id, name, email) values ('planted', 'Paula Planted', 'paula@example.de')",
    )
    await admin.query(
      `insert into auth_passkeys (id, name, user_id, public_key, credential_id, counter, device_type, backed_up)
         values ('old-key', 'Von damals', 'planted', 'key', 'credential', 0, 'singleDevice', false)`,
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: passkeys } = await admin.query('select 1 from auth_passkeys')
    const { rows: users } = await admin.query("select 1 from auth_users where id = 'planted'")

    expect(passkeys).toEqual([])
    expect(users).toHaveLength(1)
  })
})

/**
 * 0081 makes the second factor a property of the session
 * (opengewerk-haustechnik#360). A session from before cannot always say
 * whether it had one: with a passkey it did, with the password on an account
 * that has the app it may or may not. Those end; the rest stay as they were.
 */
describe('the sessions from before 0081', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0081_session_second_factor')

  it('keep a passkey with its second factor, end the password where the account has the app, and leave the rest without', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query(
      `insert into auth_users (id, name, email, two_factor_enabled)
         values ('with-app', 'Anna App', 'anna@example.de', true),
                ('without-app', 'Otto Ohne', 'otto@example.de', false)`,
    )
    await admin.query(
      `insert into auth_sessions (id, token, user_id, expires_at, sign_in_method)
         values ('app-password', 't1', 'with-app', now() + interval '1 day', 'password'),
                ('app-passkey', 't2', 'with-app', now() + interval '1 day', 'passkey'),
                ('plain-password', 't3', 'without-app', now() + interval '1 day', 'password'),
                ('plain-passkey', 't4', 'without-app', now() + interval '1 day', 'passkey')`,
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; second_factor: boolean }>(
      'select id, second_factor from auth_sessions order by id',
    )

    expect(rows).toEqual([
      { id: 'app-passkey', second_factor: true },
      { id: 'plain-passkey', second_factor: true },
      { id: 'plain-password', second_factor: false },
    ])
  })
})

/**
 * 0137 gives every session the count of its account's credentials, which a
 * session written after they were taken back does not have. A session from
 * before gets the count its account starts with and stays signed in; one
 * written after with a count the account no longer has is refused.
 */
describe('the sessions from before 0137', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0137_credential_generation')

  it('carry the count of their account and stay, and a stale count is refused', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query(
      `insert into auth_users (id, name, email)
         values ('anna', 'Anna Alt', 'anna@example.de'), ('otto', 'Otto Alt', 'otto@example.de')`,
    )
    await admin.query(
      `insert into auth_sessions (id, token, user_id, expires_at)
         values ('anna-here', 't1', 'anna', now() + interval '1 day'),
                ('anna-there', 't2', 'anna', now() + interval '1 day'),
                ('otto-here', 't3', 'otto', now() + interval '1 day')`,
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; generation: number | null }>(
      'select id, credential_generation as generation from auth_sessions order by id',
    )

    expect(rows).toEqual([
      { id: 'anna-here', generation: 0 },
      { id: 'anna-there', generation: 0 },
      { id: 'otto-here', generation: 0 },
    ])
    await expect(
      admin.query(
        `insert into auth_sessions (credential_generation, id, token, user_id, expires_at)
           values (-1, 'anna-late', 't4', 'anna', now() + interval '1 day')`,
      ),
    ).rejects.toMatchObject({ code: 'OG015' })
  })
})

/**
 * 0082 gives a conflict the person whose change it was
 * (opengewerk-haustechnik#360). A conflict from before kept only its device;
 * the person comes from the stretches of work in the business that chose that
 * device and covered the moment the conflict came, where they name exactly one.
 */
describe('the conflicts from before 0082', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0082_conflict_person')
  const elsewhere = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

  /** A stretch of work with a device, from days ago until days ago or still open. */
  async function stretch(
    tenantId: string,
    userId: string,
    deviceId: string,
    from: number,
    until: number | null,
  ): Promise<void> {
    await admin.query(
      `insert into tenant_sessions (tenant_id, user_id, session_id, device_id, started_at, ended_at)
         values ($1, $2, $3, $4, now() - make_interval(days => $5),
                 case when $6::int is null then null else now() - make_interval(days => $6::int) end)`,
      [tenantId, userId, `session-${userId}-${deviceId}`, deviceId, from, until],
    )
  }

  /** A conflict of a device, come days ago, named by its device for the test. */
  async function conflict(tenantId: string, deviceId: string, came: number): Promise<void> {
    await admin.query(
      `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                   wanted, seen, found, device_id, recorded_at, created_at)
         values ($1, uuidv7(), 'jobs', uuidv7(), 'changed_elsewhere', '{designation}',
                 '{}', '{}', '{}', $2, now() - make_interval(days => $3),
                 now() - make_interval(days => $3))`,
      [tenantId, deviceId, came],
    )
  }

  it('get the one person who worked with their device when they came, and nobody where that is not one', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
      tenant.id,
      tenant.name,
      elsewhere.id,
      elsewhere.name,
    ])
    await admin.query(
      `insert into auth_users (id, name, email)
         values ('anna', 'Anna Abel', 'anna@example.de'),
                ('bert', 'Bert Berg', 'bert@example.de'),
                ('carla', 'Carla Cron', 'carla@example.de')`,
    )

    // Anna's phone, hers alone and still signed in.
    await stretch(tenant.id, 'anna', 'anna-phone', 10, null)
    await conflict(tenant.id, 'anna-phone', 1)
    // A tablet passed on: Bert until three days ago, Carla since two.
    await stretch(tenant.id, 'bert', 'shared-tablet', 5, 3)
    await stretch(tenant.id, 'carla', 'shared-tablet', 2, null)
    await conflict(tenant.id, 'shared-tablet', 4)
    await conflict(tenant.id, 'shared-tablet', 1)
    // A tablet two people were on at once: nobody can be told.
    await stretch(tenant.id, 'bert', 'busy-tablet', 5, null)
    await stretch(tenant.id, 'carla', 'busy-tablet', 4, null)
    await conflict(tenant.id, 'busy-tablet', 1)
    // A browser at a desk names a device no session chose.
    await conflict(tenant.id, 'desk-browser', 1)
    // A device chosen only in another business.
    await stretch(elsewhere.id, 'anna', 'south-phone', 10, null)
    await conflict(tenant.id, 'south-phone', 1)
    // A device first chosen after the conflict came.
    await stretch(tenant.id, 'anna', 'late-phone', 1, null)
    await conflict(tenant.id, 'late-phone', 2)

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ device_id: string; came: number; user_id: string | null }>(
      `select device_id, extract(day from now() - created_at)::int as came, user_id
         from sync_conflicts order by device_id, created_at`,
    )

    expect(rows).toEqual([
      { device_id: 'anna-phone', came: 1, user_id: 'anna' },
      { device_id: 'busy-tablet', came: 1, user_id: null },
      { device_id: 'desk-browser', came: 1, user_id: null },
      { device_id: 'late-phone', came: 2, user_id: null },
      { device_id: 'shared-tablet', came: 4, user_id: 'bert' },
      { device_id: 'shared-tablet', came: 1, user_id: 'carla' },
      { device_id: 'south-phone', came: 1, user_id: null },
    ])

    // Lifted for the statement and back afterwards.
    const { rows: forced } = await admin.query<{ relname: string; relforcerowsecurity: boolean }>(
      `select relname, relforcerowsecurity from pg_class
         where relname in ('sync_conflicts', 'tenant_sessions') order by relname`,
    )

    expect(forced).toEqual([
      { relname: 'sync_conflicts', relforcerowsecurity: true },
      { relname: 'tenant_sessions', relforcerowsecurity: true },
    ])
  })
})

/**
 * 0083 writes down who stored a file (opengewerk-haustechnik#360): a record
 * names a file only when the person stored it or a row in reach names it. The
 * files of before get the person the change log kept for their row.
 */
describe('the files from before 0083', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0083_file_uploads')
  const elsewhere = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')

  /** A file stored the way the application stores one, by a person or by nobody. */
  async function stored(tenantId: string, userId: string, sha256: string): Promise<void> {
    await admin.query('begin')

    try {
      await admin.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`,
        [tenantId, userId],
      )
      await admin.query(
        `insert into files (tenant_id, sha256, size_bytes, media_type)
           values ($1, $2, 4, 'application/pdf')`,
        [tenantId, sha256],
      )
      await admin.query('commit')
    } catch (error) {
      await admin.query('rollback')
      throw error
    }
  }

  it('get the person who stored them first, and nobody where nobody did', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
      tenant.id,
      tenant.name,
      elsewhere.id,
      elsewhere.name,
    ])

    // Anna's plan, a photo sent from outside without a person, and the same
    // bytes once more in another business, stored there by Bert.
    await stored(tenant.id, 'anna', hash('plan'))
    await stored(tenant.id, '', hash('photo from outside'))
    await stored(elsewhere.id, 'bert', hash('plan'))

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ tenant_id: string; sha256: string; user_id: string }>(
      'select tenant_id, sha256, user_id from file_uploads order by user_id',
    )

    expect(rows).toEqual([
      { tenant_id: tenant.id, sha256: hash('plan'), user_id: 'anna' },
      { tenant_id: elsewhere.id, sha256: hash('plan'), user_id: 'bert' },
    ])

    // Lifted for the statement and back afterwards, and the new table forced too.
    const { rows: forced } = await admin.query<{ relname: string; relforcerowsecurity: boolean }>(
      `select relname, relforcerowsecurity from pg_class
         where relname in ('file_uploads', 'files') order by relname`,
    )

    expect(forced).toEqual([
      { relname: 'file_uploads', relforcerowsecurity: true },
      { relname: 'files', relforcerowsecurity: true },
    ])
  })
})

/**
 * 0029 changed the shipped instructions of every business with four UPDATEs,
 * and as the owner under FORCE ROW LEVEL SECURITY they found no row. 0032 says
 * the same again with FORCE lifted. These are the rows 0027 wrote, planted as
 * the superuser, and the way from there runs as an update does.
 */
describe('the instructions a business had before 0029', () => {
  const release = (tag: string) => readMigrationIndex().findIndex((entry) => entry.tag === tag)

  interface Instruction {
    readonly template: string | null
    readonly title: string
    readonly kinds: string[]
    readonly with_document: boolean
    readonly position: number
  }

  /** The three rows 0027 wrote for a business, and one the business wrote itself. */
  async function plantAsIn0027(): Promise<void> {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into instructions (tenant_id, template, title, kinds, consumers_only, with_document, position)
         values ($1, 'withdrawal', 'Widerrufsbelehrung', '{cost_estimate,quote}', true, false, 1),
                ($1, 'withdrawal_form', 'Muster-Widerrufsformular', '{cost_estimate,quote}', true, false, 2),
                ($1, 'early_start', 'Beginn vor Ablauf der Widerrufsfrist', '{cost_estimate,quote}', true, false, 3)`,
      [tenant.id],
    )
    // Nothing here may touch it, whatever it carries: every statement names
    // the shipped instruction it is for.
    await admin.query(
      `insert into instructions (tenant_id, title, body, kinds, with_document, position)
         values ($1, 'Hinweise zur Baustelle', 'Bitte räumen Sie den Zählerplatz frei.',
                 '{cost_estimate,quote}', false, 5)`,
      [tenant.id],
    )
  }

  async function standing(): Promise<Instruction[]> {
    const { rows } = await admin.query<Instruction>(
      `select template::text as template, title, kinds::text[] as kinds, with_document, position
         from instructions order by position, title`,
    )

    return rows
  }

  const own: Instruction = {
    template: null,
    title: 'Hinweise zur Baustelle',
    kinds: ['cost_estimate', 'quote'],
    with_document: false,
    position: 5,
  }

  it('carries what 0029 meant them to be after an update from before it', async () => {
    const before = release('0029_instructions_for_quotes')
    expect(before).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before))
    await plantAsIn0027()

    // One migration more behind 0032 in the same run, the way a later one
    // will come. It fails if the reason 0032 gives the audit log were still
    // set, so the reason ends with its statements and not with the run.
    const reasonGone = releaseFolder(readMigrationIndex().length, {
      tag: '9999_reason_is_gone',
      sql: `DO $$ BEGIN
              IF current_setting('app.reason', true) = 'migration' THEN
                RAISE EXCEPTION 'The reason of 0032 is still set';
              END IF;
            END $$;`,
    })
    await runMigrations(ownerDatabaseUrl(), reasonGone)

    expect(await standing()).toEqual([
      {
        template: 'withdrawal',
        title: 'Widerrufsbelehrung',
        kinds: ['quote'],
        with_document: true,
        position: 1,
      },
      {
        template: 'withdrawal_form',
        title: 'Muster-Widerrufsformular',
        kinds: ['quote'],
        with_document: true,
        position: 3,
      },
      {
        template: 'early_start',
        title: 'Verlangen auf vorzeitigen Leistungsbeginn',
        kinds: ['quote'],
        with_document: false,
        position: 4,
      },
      own,
    ])

    // FORCE is back on, which the next business on the instance depends on.
    const { rows: forced } = await admin.query<{ forced: boolean }>(
      "select relforcerowsecurity as forced from pg_class where oid = 'instructions'::regclass",
    )
    expect(forced).toEqual([{ forced: true }])

    // Every change is in the log like any other, marked as the migration's,
    // and the chain over it holds.
    const { rows: logged } = await admin.query<{ reason: string | null; role: string }>(
      `select reason, database_role as role from audit_entries
        where table_name = 'instructions' and operation = 'update'`,
    )
    expect(logged.length).toBeGreaterThan(0)
    expect(new Set(logged.map((entry) => `${entry.reason ?? ''} ${entry.role}`))).toEqual(
      new Set(['migration opengewerk_owner']),
    )
    expect(await chainProblem()).toBeNull()
  })

  it('carries it as well where 0029 already ran and the notes came in since', async () => {
    // The case of an installation updated on the day 0029 came out: the
    // migration ran and did nothing, and the next time anybody looked at the
    // instructions the server wrote the notes into second place, beside the
    // form that should have moved.
    const after = release('0029_instructions_for_quotes') + 1

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(after))
    await plantAsIn0027()
    await admin.query(
      `insert into instructions (tenant_id, template, title, kinds, consumers_only, with_document, position)
         values ($1, 'withdrawal_notes', 'Hinweise zum Erlöschen des Widerrufsrechts', '{quote}', true, true, 2)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    expect(
      (await standing()).map((row) => [row.template, row.position, row.kinds, row.with_document]),
    ).toEqual([
      ['withdrawal', 1, ['quote'], true],
      ['withdrawal_notes', 2, ['quote'], true],
      ['withdrawal_form', 3, ['quote'], true],
      ['early_start', 4, ['quote'], false],
      [null, 5, ['cost_estimate', 'quote'], false],
    ])
  })
})

/**
 * What the application role may do with a contact. 0001 granted every right
 * on every table of the time, and nothing ever removed a contact for good: one
 * is marked as deleted, so that a device that was offline hears about it. With
 * the contacts in the foundation (opengewerk-haustechnik#85) the table is
 * described once, as marked and never removed, and 0069 makes that true on an
 * installation that had granted more.
 */
describe('the right to remove a contact for good', () => {
  async function rights(): Promise<string[]> {
    const { rows } = await admin.query<{ privilege_type: string }>(
      `select privilege_type from information_schema.role_table_grants
        where table_schema = 'public' and table_name = 'contacts' and grantee = 'opengewerk_app'
        order by privilege_type`,
    )

    return rows.map((row) => row.privilege_type)
  }

  it('goes with the update, comes back with the rollback, and no row is touched', async () => {
    // The 69 migrations up to 0068, the state 0.5.0 left behind.
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(69))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Bauherr Nord')",
      [customerOfTheContact, tenant.id],
    )
    await admin.query(
      "insert into contacts (tenant_id, customer_id, family_name) values ($1, $2, 'Brandt')",
      [tenant.id, customerOfTheContact],
    )

    const before = await admin.query('select id, version, change_sequence from contacts')
    const logged = await admin.query('select count(*)::int as entries from audit_entries')

    expect(await rights()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE'])

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    expect(await rights()).toEqual(['INSERT', 'SELECT', 'UPDATE'])
    expect((await admin.query('select id, version, change_sequence from contacts')).rows).toEqual(
      before.rows,
    )
    expect((await admin.query('select count(*)::int as entries from audit_entries')).rows).toEqual(
      logged.rows,
    )

    await revertMigration(admin, '0069_contacts_kept')

    expect(await rights()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE'])
  })
})

/**
 * The log of an instance from before 0078 (ADR 0013): every entry there is
 * hashed over its values, written by the trigger of that release. After the
 * update it is an entry of version 1, measured exactly as it was written, so
 * the chain checks through; whoever leads blacks out a value of it, and the
 * chain still checks through. The rollback takes the redactions out again.
 */
describe('the log of an instance from before 0078', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0078_audit_redactions')
  const customer = newId<'customer'>()

  async function chain(): Promise<{
    checked: string
    broken_at: string | null
    problem: string | null
  }> {
    const { rows } = await admin.query<{
      checked: string
      broken_at: string | null
      problem: string | null
    }>('select * from verify_audit_chain($1)', [tenant.id])

    return rows[0] ?? { checked: '0', broken_at: null, problem: 'nothing' }
  }

  it('keeps its chain through the update, and a value of it is blacked out with the chain whole', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Bauherr Nord')",
      [customer, tenant.id],
    )

    const written = await chain()

    expect(written.problem).toBeNull()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    expect(
      (await admin.query('select distinct fingerprint_version from audit_entries')).rows,
    ).toEqual([{ fingerprint_version: 1 }])
    expect(await chain()).toEqual(written)

    // Somebody who leads, and the name of the customer as the old trigger logged it.
    await admin.query(
      `insert into auth_users (id, name, email) values ('lead', 'Lena Leitung', 'lena@example.de')`,
    )
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ($1, 'lead', 'Leitung', '{}', true, false)`,
      [tenant.id],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'lead', '{lead}')",
      [tenant.id],
    )

    const { rows: named } = await admin.query<{ id: string }>(
      "select id from audit_entries where table_name = 'customers' and field = 'name'",
    )
    const entry = named[0]?.id ?? ''
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('set local role "opengewerk_app"')
      await client.query("select set_config('app.tenant_id', $1, true)", [tenant.id])
      await client.query("select set_config('app.user_id', 'lead', true)")
      await client.query(
        `insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
         values ($1, $2, 'new', 'Auskunft der Person', 'lead')`,
        [tenant.id, entry],
      )
      await client.query('commit')
    } finally {
      client.release()
    }

    const { rows: gone } = await admin.query<{ new_value: string | null }>(
      'select new_value from audit_entries where id = $1',
      [entry],
    )

    expect(gone).toEqual([{ new_value: null }])
    expect((await chain()).problem).toBeNull()

    await revertMigration(admin, '0078_audit_redactions')

    expect(await tableNames(admin)).not.toContain('audit_redactions')
    expect(await columnNames(admin, 'audit_entries')).not.toContain('fingerprint_version')
  })
})

/**
 * The log of an instance from before 0092 (B13 of the security audit, amending
 * ADR 0013): its entries are of version 2, fingerprinted over their values
 * alone. After the update they check through as before and a value of them is
 * blacked out as before; what changes is written in version 3, with a nonce
 * for each value. The rollback leaves a chain that still checks through.
 */
describe('the log of an instance from before 0092', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0092_audit_value_nonces')
  const customer = newId<'customer'>()

  async function chain(): Promise<string | null> {
    const { rows } = await admin.query<{ problem: string | null }>(
      'select problem from verify_audit_chain($1)',
      [tenant.id],
    )

    const row = rows[0]

    return row ? row.problem : 'nothing'
  }

  async function versions(): Promise<number[]> {
    const { rows } = await admin.query<{ fingerprint_version: number }>(
      'select distinct fingerprint_version from audit_entries order by fingerprint_version',
    )

    return rows.map((row) => row.fingerprint_version)
  }

  it('checks its entries of version 2 through the update and writes version 3 from then on', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Bauherr Nord')",
      [customer, tenant.id],
    )

    expect(await chain()).toBeNull()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    expect(await versions()).toEqual([2])
    expect(await chain()).toBeNull()

    // Somebody who leads blacks out the name as the trigger of 0091 logged it.
    await admin.query(
      `insert into auth_users (id, name, email) values ('lead', 'Lena Leitung', 'lena@example.de')`,
    )
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
       values ($1, 'lead', 'Leitung', '{}', true, false)`,
      [tenant.id],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'lead', '{lead}')",
      [tenant.id],
    )

    const { rows: named } = await admin.query<{ id: string }>(
      "select id from audit_entries where table_name = 'customers' and field = 'name'",
    )
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('set local role "opengewerk_app"')
      await client.query("select set_config('app.tenant_id', $1, true)", [tenant.id])
      await client.query("select set_config('app.user_id', 'lead', true)")
      await client.query(
        `insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
         values ($1, $2, 'new', 'Auskunft der Person', 'lead')`,
        [tenant.id, named[0]?.id],
      )
      await client.query('commit')
    } finally {
      client.release()
    }

    expect(await chain()).toBeNull()

    // A change after the update, written with nonces.
    await admin.query("update customers set name = 'Bauherr Süd' where id = $1", [customer])

    expect(await versions()).toEqual([2, 3])
    expect(
      Number((await admin.query('select count(*) from audit_value_nonces')).rows[0]?.count),
    ).toBeGreaterThan(0)
    expect(await chain()).toBeNull()

    await revertMigration(admin, '0092_audit_value_nonces')

    expect(await tableNames(admin)).not.toContain('audit_value_nonces')
    expect(await chain()).toBeNull()
  })
})

/**
 * 0095 brings the confirmation of a new address (opengewerk#754), and every
 * address that was there before counts as confirmed. Migrated the way an
 * installation does it, as the owner of the tables: 0095 alone found no
 * account under FORCE ROW LEVEL SECURITY, and 0096 does what it meant to, for
 * the accounts from before 0095 and for no other.
 */
describe('the addresses of the accounts from before 0095', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0095_address_confirmations')

  it('are all confirmed by an update that brings 0095 and 0096 together', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query(
      `insert into auth_users (id, name, email, email_verified)
         values ('confirmed', 'Clara Confirmed', 'clara@example.de', true),
                ('unconfirmed', 'Uwe Unconfirmed', 'uwe@example.de', false)`,
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; email_verified: boolean }>(
      'select id, email_verified from auth_users order by id',
    )

    expect(rows).toEqual([
      { id: 'confirmed', email_verified: true },
      { id: 'unconfirmed', email_verified: true },
    ])
  })

  it('are confirmed after 0.6.4, and an account set up under 0.6.4 is not', async () => {
    // An installation that ran 0095 with 0.6.4: its accounts from before stay
    // unconfirmed there, and one redeemed a link since with an address that
    // never had a mail. Only the first may count as confirmed afterwards.
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query(
      `insert into auth_users (id, name, email, email_verified, created_at)
         values ('earlier', 'Erna Earlier', 'erna@example.de', false, '2026-10-01T08:00:00Z')`,
    )
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before() + 1))
    await admin.query(
      `insert into auth_users (id, name, email, email_verified)
         values ('since', 'Sina Since', 'sina@example.de', false)`,
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; email_verified: boolean }>(
      'select id, email_verified from auth_users order by id',
    )

    expect(rows).toEqual([
      { id: 'earlier', email_verified: true },
      { id: 'since', email_verified: false },
    ])
  })
})

/**
 * The contacts of an instance from before 0097 (#555): a customer or a site
 * deleted there left its contacts standing. The update marks them, with the
 * moment of their parent, and leaves every other contact as it was.
 */
describe('the contacts of customers and sites deleted before 0097', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0097_contacts_follow_deletion')

  const others = `select id, version, change_sequence from contacts
                   where family_name in ('Ehlers', 'Weber', 'Hansen') order by family_name`

  it('are marked as deleted by the update, and no other contact is touched', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const gone = new Date('2026-10-01T08:00:00Z')
    const earlier = new Date('2026-09-01T08:00:00Z')
    const [deletedCustomer, keptCustomer] = [newId<'customer'>(), newId<'customer'>()]
    const [deletedSite, keptSite] = [newId<'site'>(), newId<'site'>()]

    await admin.query(
      `insert into customers (id, tenant_id, kind, name, deleted_at)
         values ($1, $3, 'business', 'Bauherr Nord', $4), ($2, $3, 'private', 'Familie Weber', null)`,
      [deletedCustomer, keptCustomer, tenant.id, gone],
    )
    await admin.query(
      `insert into sites (id, tenant_id, customer_id, designation, deleted_at)
         values ($1, $3, $4, 'Lager', $5), ($2, $3, $4, 'Wohnhaus', null)`,
      [deletedSite, keptSite, tenant.id, keptCustomer, gone],
    )
    await admin.query(
      `insert into contacts (tenant_id, customer_id, site_id, family_name, deleted_at)
         values ($1, $2, null, 'Brandt', null),
                ($1, $2, null, 'Ehlers', $6),
                ($1, $3, null, 'Weber', null),
                ($1, null, $4, 'Gerdes', null),
                ($1, null, $5, 'Hansen', null)`,
      [tenant.id, deletedCustomer, keptCustomer, deletedSite, keptSite, earlier],
    )

    const untouched = await admin.query(others)

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ family_name: string; deleted_at: Date | null }>(
      'select family_name, deleted_at from contacts order by family_name',
    )
    expect(rows).toEqual([
      { family_name: 'Brandt', deleted_at: gone },
      { family_name: 'Ehlers', deleted_at: earlier },
      { family_name: 'Gerdes', deleted_at: gone },
      { family_name: 'Hansen', deleted_at: null },
      { family_name: 'Weber', deleted_at: null },
    ])
    expect((await admin.query(others)).rows).toEqual(untouched.rows)

    // FORCE is back on all three, which the next business depends on.
    const { rows: forced } = await admin.query<{ relname: string; forced: boolean }>(
      `select relname, relforcerowsecurity as forced from pg_class
        where oid in ('contacts'::regclass, 'customers'::regclass, 'sites'::regclass)
        order by relname`,
    )
    expect(forced).toEqual([
      { relname: 'contacts', forced: true },
      { relname: 'customers', forced: true },
      { relname: 'sites', forced: true },
    ])

    // Both changes are in the log, marked as the migration's, and the chain holds.
    const { rows: logged } = await admin.query<{ reason: string | null; role: string }>(
      `select reason, database_role as role from audit_entries
        where table_name = 'contacts' and operation = 'update'`,
    )
    expect(logged).toEqual([
      { reason: 'migration', role: 'opengewerk_owner' },
      { reason: 'migration', role: 'opengewerk_owner' },
    ])
    expect(await chainProblem()).toBeNull()
  })
})

describe('the articles and their suppliers before 0099', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0099_markups')

  it('get the oldest supplier of each article as its main one, and a price entered by hand stays fixed', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const [north, south] = [newId<'supplier'>(), newId<'supplier'>()]
    const [byHand, imported, handBefore, handAfter, removed, bare] = [
      newId<'article'>(),
      newId<'article'>(),
      newId<'article'>(),
      newId<'article'>(),
      newId<'article'>(),
      newId<'article'>(),
    ]
    const delivery = newId<'article-import'>()

    await admin.query(
      `insert into suppliers (id, tenant_id, name) values ($1, $3, 'Nord'), ($2, $3, 'Süd')`,
      [north, south, tenant.id],
    )
    await admin.query(
      `insert into article_imports (id, tenant_id, supplier_id, status, files, valid_from)
         values ($1, $2, $3, 'applied', '[]', '2026-01-01')`,
      [delivery, tenant.id, north],
    )
    await admin.query(
      `insert into articles (id, tenant_id, number, designation, unit)
         select id, $1, 'A-' || ordinality, 'Artikel ' || ordinality, 'piece'
           from unnest($2::uuid[]) with ordinality as listed(id, ordinality)`,
      [tenant.id, [byHand, imported, handBefore, handAfter, removed, bare]],
    )
    // Who brought what first: south brought the first article before north.
    for (const [article, supplier, at] of [
      [byHand, south, '2026-01-01T08:00:00Z'],
      [byHand, north, '2026-02-01T08:00:00Z'],
      [imported, north, '2026-01-01T08:00:00Z'],
      [imported, south, '2026-03-01T08:00:00Z'],
      [handAfter, north, '2026-01-01T08:00:00Z'],
    ]) {
      await admin.query(
        `insert into supplier_articles (tenant_id, article_id, supplier_id, created_at)
           values ($1, $2, $3, $4)`,
        [tenant.id, article, supplier, at],
      )
    }
    // The latest price of each article decides: by hand, from an import, or none left.
    for (const [article, day, importId, deleted] of [
      [byHand, '2026-05-01', null, false],
      [imported, '2026-05-01', delivery, false],
      [handBefore, '2026-01-01', null, false],
      [handBefore, '2026-05-01', delivery, false],
      [handAfter, '2026-01-01', delivery, false],
      [handAfter, '2026-12-01', null, false],
      [removed, '2026-05-01', null, true],
    ] as const) {
      await admin.query(
        `insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents, import_id, deleted_at)
           values ($1, $2, $3, 100, $4, $5)`,
        [tenant.id, article, day, importId, deleted ? new Date() : null],
      )
    }

    await runMigrations(ownerDatabaseUrl())

    const { rows: mains } = await admin.query<{ article_id: string; supplier_id: string }>(
      'select article_id, supplier_id from supplier_articles where main order by created_at',
    )
    expect(mains).toEqual([
      { article_id: byHand, supplier_id: south },
      { article_id: imported, supplier_id: north },
      { article_id: handAfter, supplier_id: north },
    ])

    const { rows: fixed } = await admin.query<{ article_id: string }>(
      'select article_id from article_markups where fixed and basis_points is null',
    )
    expect(fixed.map((row) => row.article_id).sort()).toEqual([byHand, handAfter].sort())

    const { rows: forced } = await admin.query<{ relname: string; forced: boolean }>(
      `select relname, relforcerowsecurity as forced from pg_class
        where oid in ('articles'::regclass, 'article_prices'::regclass, 'supplier_articles'::regclass,
                      'article_markups'::regclass, 'supplier_markups'::regclass)
        order by relname`,
    )
    expect(forced.every((row) => row.forced)).toBe(true)
    expect(forced).toHaveLength(5)

    // Both statements are in the log, marked as the migration's, and the chain holds.
    const { rows: logged } = await admin.query<{
      table_name: string
      operation: string
      entries: number
    }>(
      `select table_name, operation, count(distinct change_id)::int as entries from audit_entries
        where reason = 'migration' group by table_name, operation order by table_name`,
    )
    expect(logged).toEqual([
      { table_name: 'article_markups', operation: 'insert', entries: 2 },
      { table_name: 'supplier_articles', operation: 'update', entries: 3 },
    ])
    expect(await chainProblem()).toBeNull()
  })
})

describe('the copper of the links before 0101', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0101_metal_surcharge')

  it('moves to the metal of each link, and no link without copper gets one', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const supplier = newId<'supplier'>()
    const [cable, box] = [newId<'article'>(), newId<'article'>()]
    const [cableLink, boxLink] = [newId<'supplier-article'>(), newId<'supplier-article'>()]

    await admin.query(`insert into suppliers (id, tenant_id, name) values ($1, $2, 'Nord')`, [
      supplier,
      tenant.id,
    ])
    await admin.query(
      `insert into articles (id, tenant_id, number, designation, unit)
         values ($1, $3, '1042', 'Mantelleitung', 'metre'), ($2, $3, '5001', 'Abzweigdose', 'piece')`,
      [cable, box, tenant.id],
    )
    await admin.query(
      `insert into supplier_articles (id, tenant_id, article_id, supplier_id, copper_base_euros, copper_grams_per_thousand)
         values ($1, $3, $4, $6, 150, 43200), ($2, $3, $5, $6, null, null)`,
      [cableLink, boxLink, tenant.id, cable, box, supplier],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: metals } = await admin.query<{
      tenant_id: string
      supplier_article_id: string
      metal: string
      base_euros: number
      grams_per_thousand: number
    }>(
      'select tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand from supplier_article_metals',
    )
    expect(metals).toEqual([
      {
        tenant_id: tenant.id,
        supplier_article_id: cableLink,
        metal: 'copper',
        base_euros: 150,
        grams_per_thousand: 43_200,
      },
    ])

    const { rows: columns } = await admin.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_name = 'supplier_articles' and column_name like 'copper%'`,
    )
    expect(columns).toEqual([])

    const { rows: forced } = await admin.query<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class
        where oid in ('supplier_articles'::regclass, 'supplier_article_metals'::regclass,
                      'supplier_metal_prices'::regclass)`,
    )
    expect(forced).toEqual([{ forced: true }, { forced: true }, { forced: true }])

    // The move is in the log, marked as the migration's, and the chain holds.
    const { rows: logged } = await admin.query<{ table_name: string; entries: number }>(
      `select table_name, count(distinct change_id)::int as entries from audit_entries
        where reason = 'migration' group by table_name order by table_name`,
    )
    expect(logged).toEqual([{ table_name: 'supplier_article_metals', entries: 1 }])
    expect(await chainProblem()).toBeNull()
  })
})

describe('the drafts and roles before 0102', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0102_draft_creator')

  it('give each draft the account the change log names as its maker, and the owner and the office the right to delete drafts', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{document.write}', true, true),
                ($1, 'office', 'Büro', '{document.write}', false, false),
                ($1, 'technician', 'Monteur', '{document.write}', false, false)`,
      [tenant.id],
    )

    const customer = newId<'customer'>()
    const [byMax, unknown, fixed] = [newId<'document'>(), newId<'document'>(), newId<'document'>()]
    const made = await admin.connect()

    try {
      await made.query('begin')
      await made.query(`select set_config('app.user_id', 'max', true)`)
      await made.query(
        `insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Bauherr Nord')`,
        [customer, tenant.id],
      )
      await made.query(
        `insert into documents (id, tenant_id, customer_id, kind, document_date)
           values ($1, $3, $4, 'time_and_material_report', '2026-10-01'),
                  ($2, $3, $4, 'final_invoice', '2026-10-01')`,
        [byMax, fixed, tenant.id, customer],
      )
      await made.query('commit')
    } finally {
      made.release()
    }

    // Made with nobody in the log, and one that is fixed since.
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date)
         values ($1, $2, $3, 'quote', '2026-10-01')`,
      [unknown, tenant.id, customer],
    )
    await admin.query(
      `update documents set status = 'issued', number = 'RE-2026-1', issued_at = now() where id = $1`,
      [fixed],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: makers } = await admin.query<{ id: string; created_by: string | null }>(
      'select id, created_by from documents order by id',
    )
    expect(Object.fromEntries(makers.map((row) => [row.id, row.created_by]))).toEqual({
      [byMax]: 'max',
      [unknown]: null,
      [fixed]: null,
    })

    const { rows: roles } = await admin.query<{ key: string; deletes: boolean }>(
      `select key, 'document.delete' = any(rights) as deletes from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', deletes: false },
      { key: 'office', deletes: true },
      { key: 'owner', deletes: true },
      { key: 'tax_adviser', deletes: false },
      { key: 'tax_auditor', deletes: false },
      { key: 'technician', deletes: false },
    ])

    const { rows: forced } = await admin.query<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class
        where oid in ('documents'::regclass, 'tenant_roles'::regclass)`,
    )
    expect(forced).toEqual([{ forced: true }, { forced: true }])
    expect(await chainProblem()).toBeNull()
  })
})

describe('the articles before 0103', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0103_article_search')

  it("give the search a row for each article not deleted and each supplier's number", async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const [kept, deleted] = [newId<'article'>(), newId<'article'>()]
    const supplier = newId<'supplier'>()
    const [numbered, bare] = [newId<'supplier-article'>(), newId<'supplier-article'>()]

    await admin.query(
      `insert into articles (id, tenant_id, number, designation, unit, ean, deleted_at)
         values ($1, $3, 'A-1', 'Abzweigdose AP 85', 'piece', '4012345678901', null),
                ($2, $3, 'A-2', 'Abgekündigte Dose', 'piece', null, now())`,
      [kept, deleted, tenant.id],
    )
    await admin.query(`insert into suppliers (id, tenant_id, name) values ($1, $2, 'Rexel')`, [
      supplier,
      tenant.id,
    ])
    await admin.query(
      `insert into supplier_articles (id, tenant_id, article_id, supplier_id, supplier_number)
         values ($1, $3, $4, $6, 'RX-4711'), ($2, $3, $5, $6, null)`,
      [numbered, bare, tenant.id, kept, deleted, supplier],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows } = await admin.query<{ id: string; article_id: string; text: string }>(
      'select id, article_id, text from article_search order by text',
    )
    expect(rows).toEqual([
      { id: kept, article_id: kept, text: 'a-1 abzweigdose ap 85 4012345678901' },
      { id: numbered, article_id: kept, text: 'rx-4711' },
    ])

    const { rows: forced } = await admin.query<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class
        where oid in ('articles'::regclass, 'supplier_articles'::regclass)`,
    )
    expect(forced).toEqual([{ forced: true }, { forced: true }])
  })
})

describe('the roles before 0109', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0109_people')

  it('give the owner the rights of the files of the people, and nobody else', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{article.write}', true, true),
                ($1, 'office', 'Büro', '{article.write}', false, false),
                ($1, 'technician', 'Monteur', '{article.read}', false, false)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; reads: boolean; keeps: boolean }>(
      `select key, 'person.read' = any(rights) as reads, 'person.write' = any(rights) as keeps
         from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', reads: false, keeps: false },
      { key: 'office', reads: false, keeps: false },
      { key: 'owner', reads: true, keeps: true },
      { key: 'tax_adviser', reads: false, keeps: false },
      { key: 'tax_auditor', reads: false, keeps: false },
      { key: 'technician', reads: false, keeps: false },
    ])
  })
})

describe('the articles and roles before 0104', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0104_stock')

  it('give the owner and the office the right to book the stores, cut a description to the bound of the stock and keep the unit', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{article.write}', true, true),
                ($1, 'office', 'Büro', '{article.write}', false, false),
                ($1, 'technician', 'Monteur', '{article.read}', false, false)`,
      [tenant.id],
    )

    const [long, short] = [newId<'article'>(), newId<'article'>()]

    await admin.query(
      `insert into articles (id, tenant_id, number, designation, unit, description)
         values ($1, $3, 'A-1', 'Mantelleitung', 'metre', repeat('x', 2500)),
                ($2, $3, 'A-2', 'Arbeitsstunde', 'hour', 'kurz')`,
      [long, short, tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; books: boolean }>(
      `select key, 'stock.write' = any(rights) as books from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', books: false },
      { key: 'office', books: true },
      { key: 'owner', books: true },
      { key: 'tax_adviser', books: false },
      { key: 'tax_auditor', books: false },
      { key: 'technician', books: false },
    ])

    const { rows: kept } = await admin.query<{ id: string; unit: string; length: number }>(
      'select id, unit, char_length(description) as length from articles order by number',
    )
    expect(kept).toEqual([
      { id: long, unit: 'metre', length: 2000 },
      { id: short, unit: 'hour', length: 4 },
    ])

    const { rows: forced } = await admin.query<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class
        where oid in ('articles'::regclass, 'tenant_roles'::regclass)`,
    )
    expect(forced).toEqual([{ forced: true }, { forced: true }])
    expect(await chainProblem()).toBeNull()
  })
})

describe('the migration run', () => {
  it('refuses a migration that was changed after it had run', async () => {
    await olderInstallation()

    const changed = releaseFolder(olderRelease)
    changeMigration(
      changed,
      '0002_nummernkreise',
      'CREATE TABLE "smuggled" ("id" uuid PRIMARY KEY);',
    )

    const failure = await runMigrations(ownerDatabaseUrl(), changed).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(MigrationHistoryError)
    expect((failure as Error).message).toContain('0002_nummernkreise')

    // Without the refusal this would go through without a word: the runner
    // compares timestamps, finds nothing newer and does nothing. Whoever made
    // the change would take it for applied.
    expect(await tableNames(admin)).not.toContain('smuggled')
    expect(await appliedMigrationCount(admin)).toBe(olderRelease)
  })

  it('refuses to pass over a migration the runner would skip', async () => {
    await olderInstallation()

    const index = readMigrationIndex()
    const outOfOrder = releaseFolder(olderRelease, {
      tag: '0004_late_arrival',
      sql: 'CREATE TABLE "warranties" ("id" uuid PRIMARY KEY);',
      // Before the last one that has already run, which is what two branches
      // merged in the wrong order leave behind.
      when: (index[olderRelease - 1]?.when ?? 0) - 1000,
    })

    const failure = await runMigrations(ownerDatabaseUrl(), outOfOrder).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(MigrationHistoryError)
    expect((failure as Error).message).toContain('0004_late_arrival')
    expect((failure as Error).message).toContain('Es wurde nichts eingespielt.')

    // Refused before the run, so the installation is where it was. The runner
    // would have passed over the migration without a word.
    expect(await tableNames(admin)).not.toContain('warranties')
    expect(await appliedMigrationCount(admin)).toBe(olderRelease)
  })

  it('refuses an image that is older than the database', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl())

    const failure = await runMigrations(ownerDatabaseUrl(), releaseFolder(olderRelease)).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(MigrationHistoryError)
    expect((failure as Error).message).toContain('älter als die Datenbank')
  })
})

/**
 * The statements of a file as psql sends them on its own: one at a time,
 * split at a semicolon that ends a line outside a `$$` block, without the
 * comments between them.
 */
function statementsOf(text: string): string[] {
  const statements: string[] = []
  let current = ''
  let quoted = false

  for (const line of text.split(/\r?\n/)) {
    if (!quoted && line.trimStart().startsWith('--')) {
      continue
    }

    current = `${current}${line}${String.fromCharCode(10)}`

    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) {
      quoted = !quoted
    }

    // psql ends a statement at its semicolon, also where drizzle's marker
    // follows it on the same line.
    if (
      !quoted &&
      line
        .replace(/--> statement-breakpoint\s*$/u, '')
        .trimEnd()
        .endsWith(';')
    ) {
      statements.push(current)
      current = ''
    }
  }

  return current.trim() === '' ? statements : [...statements, current]
}

/**
 * The rollback of 0151 (#1026) stops while a business has confirmed the
 * notice for a customer, also played in the way the docs say, as superuser
 * with psql, which sends one statement after the other and goes on after one
 * that failed (CodeRabbit).
 */
describe('the rollback of 0151', () => {
  it('keeps the confirmations of the notice, also played statement by statement', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into customers (tenant_id, kind, name, email, reminder_ground, reminder_ground_on,
         objection_notice_address)
       values ($1, 'private', 'Familie Albers', 'albers@example.com', 'existing_customer',
         '2024-03-12', 'albers@example.com')`,
      [tenant.id],
    )

    const failures: string[] = []
    const rollback = readFileSync(
      join(migrationsFolder, 'down', '0151_objection_notice.sql'),
      'utf8',
    )

    for (const statement of statementsOf(rollback)) {
      await admin.query(statement).catch((error: unknown) => {
        failures.push(reasonOf(error))
      })
    }

    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('Die Rücknahme von 0151 würde sie löschen')
    expect(await columnNames(admin, 'customers')).toContain('objection_notice_address')
    // The confirmation itself is still there, not only its column (CodeRabbit).
    expect(
      (
        await admin.query<{ address: string | null }>(
          `select objection_notice_address as address from customers where name = 'Familie Albers'`,
        )
      ).rows,
    ).toEqual([{ address: 'albers@example.com' }])
  })
})

/**
 * The rollback of 0152 (#1046) stops while a customer has given the
 * declaration for the zero rate with a signature: it is the proof the
 * business keeps for a line at 0 percent. Also played statement by statement.
 */
describe('the rollback of 0152', () => {
  it('keeps the declarations for the zero rate, also played statement by statement', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const customer = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg') returning id`,
      [tenant.id],
    )
    const document = await admin.query<{ id: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date)
       values ($1, $2, 'time_and_material_report', '2026-09-21') returning id`,
      [tenant.id, customer.rows[0]?.id],
    )

    await admin.query(
      `insert into document_signatures
         (tenant_id, document_id, signer_name, signed_at, path, content_fingerprint, zero_rate_declaration)
       values ($1, $2, 'Erika Berg', now(), 'M1,1L2,2', 'sha256:00', 'Erklärung zum Nullsteuersatz')`,
      [tenant.id, document.rows[0]?.id],
    )

    const failures: string[] = []
    const rollback = readFileSync(
      join(migrationsFolder, 'down', '0152_signature_zero_rate.sql'),
      'utf8',
    )

    for (const statement of statementsOf(rollback)) {
      await admin.query(statement).catch((error: unknown) => {
        failures.push(reasonOf(error))
      })
    }

    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('Die Rücknahme von 0152 würde sie löschen')
    expect(
      (
        await admin.query<{ declaration: string | null }>(
          'select zero_rate_declaration as declaration from document_signatures',
        )
      ).rows,
    ).toEqual([{ declaration: 'Erklärung zum Nullsteuersatz' }])
  })
})

/**
 * The rollback of 0195 (#1304) stops while a site has an inspection of a state
 * for several installations: the version before keeps one. Also played
 * statement by statement.
 */
describe('the rollback of 0195', () => {
  it('keeps the duties of several installations, and goes through once one is left', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const { rows: made } = await admin.query<{ id: string }>(
      `with customer as (
         insert into customers (tenant_id, kind, name) values ($1, 'business', 'Einzelhandel GmbH')
         returning id),
       site as (
         insert into sites (tenant_id, customer_id, designation)
         select $1, id, 'Markt' from customer returning id)
       insert into installations (tenant_id, site_id, kind, designation)
       select $1, site.id, 'meter_cabinet', name
         from site, unnest(array['Lüftung Verkaufsraum', 'Lüftung Lager']) as name
       returning id`,
      [tenant.id],
    )

    await admin.query(
      `insert into site_state_duties
         (tenant_id, site_id, installation_id, state, rule_key, rule_valid_from, building_kind,
          system_kind, interval_months, interval_from_ordinance, inspector, source, law,
          taken_over_on)
       select $1, site_id, id, 'DE-NW', 'technical_installations', '2009-12-28', 'retail',
              'ventilation', 36, true, 'certified_expert', '§§ 1 und 2 PrüfVO NRW',
              'Prüfverordnung NRW', '2026-12-19'
         from installations where id = any($2)`,
      [tenant.id, made.map((row) => row.id)],
    )

    const statements = statementsOf(
      readFileSync(join(migrationsFolder, 'down', '0195_state_duty_installations.sql'), 'utf8'),
    )
    const indexes = async () =>
      (
        await admin.query<{ indexname: string }>(
          `select indexname from pg_indexes
            where tablename = 'site_state_duties' and indexname like '%_one_%' order by 1`,
        )
      ).rows.map((row) => row.indexname)

    await expect(admin.query(statements[0] ?? '').catch(reasonOf)).resolves.toContain(
      'Die Rücknahme von 0195 löscht keine davon',
    )
    expect(await indexes()).toEqual([
      'site_state_duties_one_installation',
      'site_state_duties_one_without_installation',
    ])

    await admin.query(
      'update site_state_duties set deleted_at = now() where installation_id = $1',
      [made[0]?.id],
    )

    for (const statement of statements) {
      await admin.query(statement)
    }

    expect(await indexes()).toEqual(['site_state_duties_one_living'])
    expect((await admin.query('select id from site_state_duties')).rows).toHaveLength(2)
  })
})

/**
 * The rollback of 0211 (#1411) stops while a business has a letter paper, in
 * use or as a draft, and gives the question for the files named by a value
 * its form of before. Also played statement by statement.
 */
describe('the rollback of 0211', () => {
  it('keeps a letter paper, and goes through once there is none', async () => {
    await resetSchema(admin)

    const position = readMigrationIndex().findIndex((entry) => entry.tag === '0211_letter_paper')

    await runMigrations(ownerDatabaseUrl(), releaseFolder(position + 1))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const { rows: files } = await admin.query<{ id: string }>(
      `insert into files (tenant_id, sha256, size_bytes, media_type)
       values ($1, $2, 10, 'image/png') returning id`,
      [tenant.id, 'a'.repeat(64)],
    )
    const statements = statementsOf(
      readFileSync(join(migrationsFolder, 'down', '0211_letter_paper.sql'), 'utf8'),
    )
    const columns = async () =>
      (
        await admin.query(
          `select 1 from information_schema.columns
            where table_name = 'letterheads' and column_name like 'paper%'`,
        )
      ).rowCount
    const layout = JSON.stringify(defaultLetterPaperLayout)

    expect(statements).toHaveLength(1)

    for (const which of ['paper', 'paper_draft']) {
      await admin.query('delete from letterheads')
      await admin.query(
        `insert into letterheads (tenant_id, ${which}_file_id, ${which}_layout) values ($1, $2, $3)`,
        [tenant.id, files[0]?.id, layout],
      )
      await expect(admin.query(statements[0] ?? '').catch(reasonOf)).resolves.toContain(
        'Es gibt Betriebe mit einem eigenen Briefpapier',
      )
      expect(await columns()).toBe(4)
    }

    await admin.query(
      'update letterheads set paper_draft_file_id = null, paper_draft_layout = null',
    )
    await admin.query(statements[0] ?? '')

    expect(await columns()).toBe(0)

    const { rows: asked } = await admin.query<{ body: string; config: string[] }>(
      `select prosrc as body, proconfig as config from pg_proc
        where proname = 'application_file_named_by_a_value'`,
    )

    expect(asked).toHaveLength(1)
    expect(asked[0]?.body).not.toContain('{issuer,paper,sha256}')
    // The logo is asked for as before, and what 0211 creates is free again.
    expect(asked[0]?.body).toContain("content #>> '{issuer,logo,sha256}' = p_hash")
    expect(
      (await admin.query(`select 1 from pg_indexes where indexname = 'document_snapshots_paper'`))
        .rowCount,
    ).toBe(0)
    expect(asked[0]?.config).toEqual(['search_path=pg_catalog, public, pg_temp'])
  })
})

/**
 * The migration that came with each version of the content of a document,
 * from the first release on. A document fixed with that version keeps it, and
 * the version before cannot read it (#1229).
 */
const contentVersions: readonly { readonly version: number; readonly tag: string }[] = [
  { version: 12, tag: '0048_guarantee_notice' },
  { version: 13, tag: '0060_line_price_base' },
  { version: 14, tag: '0106_delivery_note_mail_on_signature' },
  { version: 15, tag: '0108_article_durability' },
  { version: 16, tag: '0160_contract_rate_day' },
  { version: 17, tag: '0179_payment_terms_of_customers' },
  { version: 18, tag: '0184_progress_cash_discount' },
  { version: 19, tag: '0185_dunning' },
  { version: 20, tag: '0211_letter_paper' },
  { version: 21, tag: '0220_transfer_code' },
]

/**
 * What a rollback could change: columns, constraints, indexes, the values of
 * the enums and the rows the rollbacks above delete.
 */
async function shapeOfDatabase(): Promise<string> {
  const { rows } = await admin.query<{ shape: string }>(
    `select string_agg(item, ',' order by item) as shape from (
       select table_name || '.' || column_name || ':' || data_type as item
         from information_schema.columns where table_schema = 'public'
       union all select conrelid::regclass::text || '.' || conname
         from pg_constraint where connamespace = 'public'::regnamespace
       union all select indexname from pg_indexes where schemaname = 'public'
       union all select t.typname || '.' || e.enumlabel
         from pg_enum e join pg_type t on t.oid = e.enumtypid
       union all select 'instructions:' || count(*) from instructions
       union all select 'parameters:' || count(*) from tenant_parameters
     ) items`,
  )

  return rows[0]?.shape ?? ''
}

/**
 * The rollback of a migration that came with a version of the content stops
 * while a document was fixed with that version or a later one (#1229), also
 * played statement by statement as psql does, and changes nothing. One fixed
 * with the version before does not stop it.
 */
describe('the rollback of a migration that came with a version of the content', () => {
  it('is known for every version since the first release', () => {
    const versions = contentVersions.map((entry) => entry.version)

    expect(versions.at(-1)).toBe(documentContentVersion)
    expect(versions).toEqual(versions.map((_, position) => 12 + position))
  })

  // Each one with its own version and with the newest, which it holds back too.
  const stops = contentVersions.flatMap((entry) =>
    [...new Set([entry.version, documentContentVersion])].map((fixed) => ({ ...entry, fixed })),
  )

  it.each(stops)(
    'stops at $tag while a document has version $fixed',
    async ({ version, tag, fixed }) => {
      const position = readMigrationIndex().findIndex((migration) => migration.tag === tag)
      expect(position, `${tag} is no migration`).toBeGreaterThan(-1)

      await resetSchema(admin)
      await runMigrations(ownerDatabaseUrl(), releaseFolder(position + 1))
      await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
      // The setting 0106 deletes, so that its rollback has a row to delete.
      if (tag === '0106_delivery_note_mail_on_signature') {
        await admin.query(
          `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
           values ($1, 'delivery_note.mail_on_signature', '2026-11-01', 'flag', 1)`,
          [tenant.id],
        )
      }

      const customer = await admin.query<{ id: string }>(
        `insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Brandt') returning id`,
        [tenant.id],
      )

      async function fixedWith(contentVersion: number): Promise<void> {
        const document = await admin.query<{ id: string }>(
          `insert into documents (tenant_id, customer_id, kind, document_date)
           values ($1, $2, 'final_invoice', '2026-11-02') returning id`,
          [tenant.id, customer.rows[0]?.id],
        )
        await admin.query(
          'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
          [tenant.id, document.rows[0]?.id, { version: contentVersion }],
        )
      }

      const rollback = readFileSync(join(migrationsFolder, 'down', `${tag}.sql`), 'utf8')

      // The version before: the rollback goes through, here in a transaction
      // that is thrown away again.
      await fixedWith(version - 1)
      const client = await admin.connect()

      try {
        await client.query('begin')
        await expect(client.query(rollback)).resolves.toBeDefined()
      } finally {
        await client.query('rollback')
        client.release()
      }

      await fixedWith(fixed)
      const before = await shapeOfDatabase()
      const failures: string[] = []

      for (const statement of statementsOf(rollback)) {
        await admin.query(statement).catch((error: unknown) => {
          failures.push(reasonOf(error))
        })
      }

      expect(failures).toHaveLength(1)
      expect(failures[0]).toContain(`mit Fassung ${version} ihres Inhalts`)
      expect(failures[0]).toContain(`die Rücknahme von ${tag.slice(0, 4)} bricht deshalb ab`)
      expect(await shapeOfDatabase()).toBe(before)
    },
  )
})

describe('the migrations in this repository', () => {
  const index = readMigrationIndex()

  it('have a rollback file each', () => {
    for (const migration of index) {
      const path = join(migrationsFolder, 'down', `${migration.tag}.sql`)

      expect(
        () => readFileSync(path, 'utf8'),
        `${migration.tag} has no rollback file`,
      ).not.toThrow()
    }
  })

  it('have timestamps that only ever increase', () => {
    // The runner compares against the newest applied migration and nothing
    // else. One arriving with an older timestamp is skipped, and the check
    // that catches it runs on somebody's installation. Here it costs a line.
    const timestamps = index.map((migration) => migration.when)

    expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right))
    expect(new Set(timestamps).size).toBe(timestamps.length)
  })

  it('hold nothing that cannot run inside a transaction', () => {
    // Every pending migration shares one transaction, which is what leaves a
    // failed update on the state before it. CREATE INDEX CONCURRENTLY and
    // VACUUM refuse to run in one and would take that away.
    for (const migration of index) {
      const sql = readFileSync(join(migrationsFolder, `${migration.tag}.sql`), 'utf8')

      expect(sql, `${migration.tag} uses CONCURRENTLY`).not.toMatch(/\bconcurrently\b/i)
      expect(sql, `${migration.tag} uses VACUUM`).not.toMatch(/\bvacuum\b/i)
    }
  })
})

/**
 * The rollback of 0114 (#303): the appliances of a business and their test
 * protocols are records it keeps, a signed protocol evidence. The rollback
 * deletes none of them; while there is one, it stops and changes nothing,
 * not even whether the policies hold for the owner.
 */
describe('the rollback of the register of appliances', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no appliance and no test of one, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const site = newId<'site'>()
    const appliance = newId<'appliance'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Rheinstraße 12')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class)
       values ($1, $2, $3, 'Kaffeemaschine', 'I')`,
      [appliance, tenant.id, site],
    )
    await admin.query(
      `insert into form_records (tenant_id, definition_key, definition_version, appliance_id, performed_on, status)
       values ($1, 'dguv-v3', 1, $2, '2026-11-02', 'signed')`,
      [tenant.id, appliance],
    )

    await expect(revertMigration(admin, '0114_appliances')).rejects.toThrow(
      'Die Rücknahme von 0114 löscht keine Nachweise',
    )
    expect((await admin.query('select id from appliances')).rows).toEqual([{ id: appliance }])
    expect(
      (
        await admin.query(
          'select count(*)::int as kept from form_records where appliance_id = $1',
          [appliance],
        )
      ).rows,
    ).toEqual([{ kept: 1 }])
    expect(await forced('appliances')).toBe(true)
    expect(await forced('form_records')).toBe(true)

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from form_records; delete from appliances; commit;`,
    )
    // The files of an appliance (0143, #817) hang on the table, the trigger of
    // 0144 on their column, and the facts of a signed test (0146, #954) on the
    // appliance of a protocol, with heating power and cross-section since 0147
    // (#816); a rollback takes back the later migrations first.
    await revertMigration(admin, '0147_appliance_heating')
    await revertMigration(admin, '0146_signed_appliance_facts')
    await revertMigration(admin, '0144_signed_photos_stay')
    await revertMigration(admin, '0143_appliance_files')
    await revertMigration(admin, '0114_appliances')

    expect(await tableNames(admin)).not.toContain('appliances')
    expect(await columnNames(admin, 'form_records')).not.toContain('appliance_id')
    expect(await forced('form_records')).toBe(true)
  })

  it('of 0143 deletes no file of an appliance, and stops while there is one (#817)', async () => {
    const customer = newId<'customer'>()
    const site = newId<'site'>()
    const appliance = newId<'appliance'>()
    const file = newId<'attachment'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Rheinstraße 12')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class)
       values ($1, $2, $3, 'Kaffeemaschine', 'I')`,
      [appliance, tenant.id, site],
    )
    await admin.query(
      "insert into attachments (id, tenant_id, appliance_id, title) values ($1, $2, $3, 'Anschlussleitung')",
      [file, tenant.id, appliance],
    )

    // The trigger of 0144 hangs on the column; a rollback takes it back first.
    await revertMigration(admin, '0144_signed_photos_stay')
    await expect(revertMigration(admin, '0143_appliance_files')).rejects.toThrow(
      'Die Rücknahme von 0143 löscht keine Dateien',
    )
    expect((await admin.query('select appliance_id from attachments')).rows).toEqual([
      { appliance_id: appliance },
    ])
    expect(await forced('attachments')).toBe(true)

    // Hung on the site by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update attachments set appliance_id = null, site_id = '${site}'; commit;`,
    )
    await revertMigration(admin, '0143_appliance_files')

    expect(await columnNames(admin, 'attachments')).not.toContain('appliance_id')
    expect((await admin.query('select id from attachments')).rows).toEqual([{ id: file }])
    expect(await forced('attachments')).toBe(true)
  })
})

/**
 * The facts of a signed test of an appliance (0146, opengewerk#954). An
 * installation migrates as the owner of the tables, under FORCE: the tests
 * signed before get the facts their appliance has at the update all the same,
 * a draft none, and the lock on a signed protocol holds again afterwards. The
 * rollback deletes none of them and stops while there is one.
 */
describe('the facts of the tests signed before 0146', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0146_signed_appliance_facts')
  const customer = newId<'customer'>()
  const site = newId<'site'>()
  const appliance = newId<'appliance'>()
  const signed = newId<'form-record'>()
  const draft = newId<'form-record'>()

  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  async function facts(): Promise<Record<string, unknown>> {
    const { rows } = await admin.query<{ id: string; appliance_facts: string | null }>(
      'select id, appliance_facts from form_records order by id',
    )

    return Object.fromEntries(
      rows.map((row) => [
        row.id,
        row.appliance_facts === null ? null : (JSON.parse(row.appliance_facts) as unknown),
      ]),
    )
  }

  it('get those of their appliance at the update, a draft none, and stay signed', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Rheinstraße 12')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class, cord_length_milli)
       values ($1, $2, $3, 'Verlängerungsleitung', 'I', 25000)`,
      [appliance, tenant.id, site],
    )
    // And one emptied with an erased site, in the bin, which gets none.
    const erased = newId<'form-record'>()

    await admin.query(
      `insert into form_records (id, tenant_id, definition_key, definition_version, appliance_id, performed_on, status, deleted_at)
       values ($1, $4, 'dguv-v3', 1, $5, '2026-11-02', 'signed', null),
              ($2, $4, 'dguv-v3', 1, $5, '2026-11-03', 'draft', null),
              ($3, $4, 'dguv-v3', 1, $5, '2016-11-03', 'signed', '2026-11-04')`,
      [signed, draft, erased, tenant.id, appliance],
    )

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    expect(await facts()).toEqual({
      [signed]: { protectionClass: 'I', cordLengthMilli: 25_000 },
      [draft]: null,
      [erased]: null,
    })
    expect(await forced('form_records')).toBe(true)
    expect(await forced('appliances')).toBe(true)
    await expect(
      admin.query(`update form_records set performed_on = '2026-11-04' where id = $1`, [signed]),
    ).rejects.toThrow('Ein unterschriebenes Protokoll wird nicht mehr geändert.')
  })

  it('stay at a rollback, which stops while a test holds them', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Rheinstraße 12')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class)
       values ($1, $2, $3, 'Kaffeemaschine', 'II')`,
      [appliance, tenant.id, site],
    )
    await admin.query(
      `insert into form_records (id, tenant_id, definition_key, definition_version, appliance_id, performed_on, status)
       values ($1, $2, 'dguv-v3', 1, $3, '2026-11-02', 'signed')`,
      [signed, tenant.id, appliance],
    )

    await expect(revertMigration(admin, '0146_signed_appliance_facts')).rejects.toThrow(
      'Die Rücknahme von 0146 löscht keine Nachweise',
    )
    expect(await facts()).toEqual({
      [signed]: {
        protectionClass: 'II',
        cordLengthMilli: null,
        cordCrossSectionMilli: null,
        heatingPowerWatts: null,
      },
    })
    expect(await forced('form_records')).toBe(true)

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from form_records; commit;`,
    )
    await revertMigration(admin, '0147_appliance_heating')
    await revertMigration(admin, '0146_signed_appliance_facts')

    expect(await columnNames(admin, 'form_records')).not.toContain('appliance_facts')
    expect(await forced('form_records')).toBe(true)
  })
})

/**
 * The heating power of an appliance and the cross-section of its lead (0147,
 * opengewerk#816). A test signed before keeps the facts it was signed with,
 * a test signed after names the two as well. The rollback deletes none of
 * them and stops while an appliance holds one.
 */
describe('the heating power and the cross-section of the lead from 0147', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0147_appliance_heating')
  const customer = newId<'customer'>()
  const site = newId<'site'>()
  const appliance = newId<'appliance'>()

  async function factsOf(id: string): Promise<unknown> {
    const { rows } = await admin.query<{ appliance_facts: string | null }>(
      'select appliance_facts from form_records where id = $1',
      [id],
    )
    const facts = rows[0]?.appliance_facts ?? null

    return facts === null ? null : JSON.parse(facts)
  }

  async function signedTest(): Promise<string> {
    const id = newId<'form-record'>()

    await admin.query(
      `insert into form_records (id, tenant_id, definition_key, definition_version, appliance_id, performed_on, status)
       values ($1, $2, 'dguv-v3', 1, $3, '2026-11-16', 'signed')`,
      [id, tenant.id, appliance],
    )

    return id
  }

  async function anInstallation(migrations: string): Promise<void> {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrations)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Rheinstraße 12')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into appliances (id, tenant_id, site_id, designation, protection_class, cord_length_milli)
       values ($1, $2, $3, 'Heizlüfter', 'I', 1800)`,
      [appliance, tenant.id, site],
    )
  }

  it('leave a test signed before as it was signed, and are named in one signed after', async () => {
    expect(before()).toBeGreaterThan(0)

    await anInstallation(releaseFolder(before()))

    const earlier = await signedTest()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query(
      'update appliances set heating_power_watts = 2000, cord_cross_section_milli = 1500 where id = $1',
      [appliance],
    )

    const later = await signedTest()

    expect(await factsOf(earlier)).toEqual({ protectionClass: 'I', cordLengthMilli: 1800 })
    expect(await factsOf(later)).toEqual({
      protectionClass: 'I',
      cordLengthMilli: 1800,
      cordCrossSectionMilli: 1500,
      heatingPowerWatts: 2000,
    })
  })

  it('stay at a rollback, which stops while an appliance holds one', async () => {
    // Up to 0147, so that its line is the last of the history whatever comes
    // after it.
    const upToIt = releaseFolder(before() + 1)

    await anInstallation(upToIt)
    await admin.query('update appliances set heating_power_watts = 2000 where id = $1', [appliance])

    await expect(revertMigration(admin, '0147_appliance_heating')).rejects.toThrow(
      'Die Rücknahme von 0147 löscht keine Angaben',
    )
    expect(
      (await admin.query('select heating_power_watts from appliances where id = $1', [appliance]))
        .rows,
    ).toEqual([{ heating_power_watts: 2000 }])

    // Taken out by hand, as the sentence says, the rollback goes through, and
    // a test signed afterwards names what the version before knew.
    await admin.query('update appliances set heating_power_watts = null where id = $1', [appliance])
    await revertMigration(admin, '0147_appliance_heating')

    expect(await columnNames(admin, 'appliances')).not.toContain('heating_power_watts')
    expect(await factsOf(await signedTest())).toEqual({
      protectionClass: 'I',
      cordLengthMilli: 1800,
    })

    // Applied again once its line of the history is gone as well, the unit it
    // left in the enum does not stop it.
    await admin.query(
      `delete from drizzle.__drizzle_migrations
        where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`,
    )
    await runMigrations(ownerDatabaseUrl(), upToIt)

    expect(await columnNames(admin, 'appliances')).toContain('heating_power_watts')
  })
})

/**
 * The rollback of 0115 (#305): a handover is the folder a business gave its
 * customer, and a forecast is what the office typed in. The rollback deletes
 * neither; while there is one, it stops and changes nothing, not even whether
 * the policies hold for the owner.
 */
describe('the rollback of the papers of a PV system', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no handover and no forecast, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const site = newId<'site'>()
    const system = newId<'installation'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Wohnhaus')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into installations (id, tenant_id, site_id, kind, designation, yield_forecast_kwh)
       values ($1, $2, $3, 'pv_system', 'PV-Anlage Dach', 9120)`,
      [system, tenant.id, site],
    )

    await expect(revertMigration(admin, '0115_pv_documentation')).rejects.toThrow(
      'Die Rücknahme von 0115 löscht sie nicht',
    )
    expect(
      (await admin.query('select yield_forecast_kwh from installations where id = $1', [system]))
        .rows,
    ).toEqual([{ yield_forecast_kwh: 9120 }])
    expect(await forced('installations')).toBe(true)
    expect(await forced('pv_handovers')).toBe(true)

    // A handover alone stops it as well.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update installations set yield_forecast_kwh = null; commit;`,
    )
    await admin.query(
      `insert into pv_handovers (tenant_id, installation_id, handed_over_on, content)
       values ($1, $2, '2026-11-02', '{}')`,
      [tenant.id, system],
    )
    await expect(revertMigration(admin, '0115_pv_documentation')).rejects.toThrow(
      'Die Rücknahme von 0115 löscht sie nicht',
    )

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica; delete from pv_handovers; commit;`,
    )
    await revertMigration(admin, '0115_pv_documentation')

    expect(await tableNames(admin)).not.toContain('pv_handovers')
    expect(await columnNames(admin, 'installations')).not.toContain('yield_forecast_kwh')
    expect(await forced('installations')).toBe(true)
  })
})

describe('the roles before 0116', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0116_grid_operators')

  it('give the owner and the office the rights to the grid operators, and nobody else', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{installation.write}', true, true),
                ($1, 'office', 'Büro', '{installation.write}', false, false),
                ($1, 'technician', 'Monteur', '{installation.write}', false, false)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; reads: boolean; keeps: boolean }>(
      `select key, 'grid_operator.read' = any(rights) as reads,
              'grid_operator.write' = any(rights) as keeps
         from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', reads: false, keeps: false },
      { key: 'office', reads: true, keeps: true },
      { key: 'owner', reads: true, keeps: true },
      { key: 'tax_adviser', reads: false, keeps: false },
      { key: 'tax_auditor', reads: false, keeps: false },
      { key: 'technician', reads: false, keeps: false },
    ])
  })
})

describe('the roles before 0121', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0121_on_call')

  it('give the owner, the office and the technician the right to make a call on call (#293)', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{job.write}', true, true),
                ($1, 'office', 'Büro', '{job.write}', false, false),
                ($1, 'technician', 'Monteur', '{job.progress}', false, false),
                ($1, 'apprentice', 'Azubi', '{job.read}', false, false)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; onCall: boolean }>(
      `select key, 'job.on_call' = any(rights) as "onCall" from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'apprentice', onCall: false },
      { key: 'bookkeeping', onCall: false },
      { key: 'office', onCall: true },
      { key: 'owner', onCall: true },
      { key: 'tax_adviser', onCall: false },
      { key: 'tax_auditor', onCall: false },
      { key: 'technician', onCall: true },
    ])
  })
})

/**
 * The rollback of 0116 (#306): a grid operator is what the office typed in,
 * with the entry of the business in its directory. The rollback deletes none,
 * nor the grid operator an installation names; while there is one, it stops
 * and changes nothing, not even whether the policies hold for the owner.
 */
describe('the rollback of the grid operators', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no grid operator and no reference, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const site = newId<'site'>()
    const system = newId<'installation'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Wohnhaus')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into installations (id, tenant_id, site_id, kind, designation, grid_operator_reference)
       values ($1, $2, $3, 'pv_system', 'PV-Anlage Dach', 'SNN-2026-04711')`,
      [system, tenant.id, site],
    )

    await expect(revertMigration(admin, '0116_grid_operators')).rejects.toThrow(
      'Die Rücknahme von 0116 löscht sie nicht',
    )
    expect(
      (
        await admin.query('select grid_operator_reference from installations where id = $1', [
          system,
        ])
      ).rows,
    ).toEqual([{ grid_operator_reference: 'SNN-2026-04711' }])
    expect(await forced('installations')).toBe(true)
    expect(await forced('grid_operators')).toBe(true)

    // A grid operator alone stops it as well.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update installations set grid_operator_reference = null; commit;`,
    )
    await admin.query(
      "insert into grid_operators (tenant_id, name, registration_number) values ($1, 'Stadtwerke Neckartal Netze GmbH', 'IV-2023-0417')",
      [tenant.id],
    )
    await expect(revertMigration(admin, '0116_grid_operators')).rejects.toThrow(
      'Die Rücknahme von 0116 löscht sie nicht',
    )

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica; delete from grid_operators; commit;`,
    )
    await revertMigration(admin, '0116_grid_operators')

    expect(await tableNames(admin)).not.toContain('grid_operators')
    expect(await columnNames(admin, 'installations')).not.toContain('grid_operator_id')
    expect(await forced('installations')).toBe(true)
  })
})

describe('the roles before 0117', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0117_funding_programs')

  it('give the owner and the office the rights to the funding programmes, and nobody else', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{installation.write}', true, true),
                ($1, 'office', 'Büro', '{installation.write}', false, false),
                ($1, 'technician', 'Monteur', '{installation.write}', false, false)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; reads: boolean; keeps: boolean }>(
      `select key, 'funding_program.read' = any(rights) as reads,
              'funding_program.write' = any(rights) as keeps
         from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', reads: false, keeps: false },
      { key: 'office', reads: true, keeps: true },
      { key: 'owner', reads: true, keeps: true },
      { key: 'tax_adviser', reads: false, keeps: false },
      { key: 'tax_auditor', reads: false, keeps: false },
      { key: 'technician', reads: false, keeps: false },
    ])
  })
})

/**
 * The rollback of 0117 (#307): a funding programme is what the office typed
 * in, a capacity or a power what it read off a data sheet. The rollback
 * deletes none of them; while there is one, it stops and changes nothing.
 */
describe('the rollback of the funding programmes', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no programme and no rating, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const site = newId<'site'>()
    const wallbox = newId<'installation'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      "insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Wohnhaus')",
      [site, tenant.id, customer],
    )
    await admin.query(
      `insert into installations (id, tenant_id, site_id, kind, designation, rated_power_w)
       values ($1, $2, $3, 'wallbox', 'Wallbox Garage', 11000)`,
      [wallbox, tenant.id, site],
    )

    await expect(revertMigration(admin, '0117_funding_programs')).rejects.toThrow(
      'Die Rücknahme von 0117 löscht sie nicht',
    )
    expect(
      (await admin.query('select rated_power_w from installations where id = $1', [wallbox])).rows,
    ).toEqual([{ rated_power_w: 11000 }])
    expect(await forced('installations')).toBe(true)
    expect(await forced('funding_programs')).toBe(true)

    // A programme alone stops it as well.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update installations set rated_power_w = null; commit;`,
    )
    await admin.query(
      `insert into funding_programs (tenant_id, name, kinds, evidence)
       values ($1, 'Ladeinfrastruktur 2026', '{wallbox}', '[{"source":"invoice","label":"Rechnung"}]')`,
      [tenant.id],
    )
    await expect(revertMigration(admin, '0117_funding_programs')).rejects.toThrow(
      'Die Rücknahme von 0117 löscht sie nicht',
    )

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica; delete from funding_programs; commit;`,
    )
    await revertMigration(admin, '0117_funding_programs')

    expect(await tableNames(admin)).not.toContain('funding_programs')
    expect(await columnNames(admin, 'installations')).not.toContain('rated_power_w')
    expect(await forced('installations')).toBe(true)
  })
})

/**
 * The rollback of 0118 (#310): an acceptance is a signed form the business
 * keeps as proof, and the terms of a job and the guarantee of an installation
 * are what the office decided. The rollback deletes none of them.
 */
describe('the rollback of the acceptance', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no acceptance and no terms, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const job = newId<'job'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into jobs (id, tenant_id, customer_id, kind, designation, building_work)
       values ($1, $2, $3, 'project', 'Wallbox Garage montieren', true)`,
      [job, tenant.id, customer],
    )

    await expect(revertMigration(admin, '0118_acceptance')).rejects.toThrow(
      'Die Rücknahme von 0118 löscht sie nicht',
    )
    expect((await admin.query('select building_work from jobs where id = $1', [job])).rows).toEqual(
      [{ building_work: true }],
    )
    expect(await forced('jobs')).toBe(true)
    expect(await forced('form_records')).toBe(true)

    // An acceptance alone stops it as well.
    await admin.query(
      `begin; set local session_replication_role = replica; update jobs set building_work = null; commit;`,
    )
    await admin.query(
      `insert into form_records (tenant_id, definition_key, definition_version, job_id, performed_on, values)
       values ($1, 'acceptance', 1, $2, '2026-11-05', '{}')`,
      [tenant.id, job],
    )
    await expect(revertMigration(admin, '0118_acceptance')).rejects.toThrow(
      'Die Rücknahme von 0118 löscht sie nicht',
    )

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      `begin; set local session_replication_role = replica; delete from form_records; commit;`,
    )
    await revertMigration(admin, '0118_acceptance')

    expect(await columnNames(admin, 'jobs')).not.toContain('vob_agreed')
    expect(await columnNames(admin, 'installations')).not.toContain('manufacturer_warranty_ends_on')
    expect(await forced('jobs')).toBe(true)
  })
})

describe('the roles before 0126', () => {
  const before = () => readMigrationIndex().findIndex((entry) => entry.tag === '0126_prospects')

  it('give the owner and the office the rights to the leads, and nobody else', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{customer.write}', true, true),
                ($1, 'office', 'Büro', '{customer.write}', false, false),
                ($1, 'technician', 'Monteur', '{customer.read}', false, false)`,
      [tenant.id],
    )

    await runMigrations(ownerDatabaseUrl())

    const { rows: roles } = await admin.query<{ key: string; reads: boolean; keeps: boolean }>(
      `select key, 'prospect.read' = any(rights) as reads,
              'prospect.write' = any(rights) as keeps
         from tenant_roles order by key`,
    )
    expect(roles).toEqual([
      { key: 'bookkeeping', reads: false, keeps: false },
      { key: 'office', reads: true, keeps: true },
      { key: 'owner', reads: true, keeps: true },
      { key: 'tax_adviser', reads: false, keeps: false },
      { key: 'tax_auditor', reads: false, keeps: false },
      { key: 'technician', reads: false, keeps: false },
    ])

    const { rows: forced } = await admin.query<{ forced: boolean }>(
      `select relforcerowsecurity as forced from pg_class where relname = 'tenant_roles'`,
    )
    expect(forced).toEqual([{ forced: true }])
  })
})

/**
 * The rollback of 0126 (#312): a lead is somebody who asked, the source of a
 * customer what the office was told. The rollback deletes neither; while
 * there is one, it stops and changes nothing.
 */
describe('the rollback of the leads', () => {
  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('deletes no lead and no source, and stops while there is one', async () => {
    const customer = newId<'customer'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'office', 'Büro', '{customer.write,prospect.read,prospect.write}', false, false)`,
      [tenant.id],
    )
    await admin.query(
      "insert into customers (id, tenant_id, kind, name, source) values ($1, $2, 'private', 'Familie Weber', 'referral')",
      [customer, tenant.id],
    )

    await expect(revertMigration(admin, '0126_prospects')).rejects.toThrow(
      'Die Rücknahme von 0126 löscht sie nicht',
    )
    expect(
      (await admin.query('select source from customers where id = $1', [customer])).rows,
    ).toEqual([{ source: 'referral' }])
    expect(await forced('customers')).toBe(true)
    expect(await forced('prospects')).toBe(true)

    // A lead alone stops it as well.
    await admin.query(
      `begin; set local session_replication_role = replica; update customers set source = null; commit;`,
    )
    await admin.query(
      `insert into prospects (tenant_id, name, source, last_contact_on) values ($1, 'Café Rosengarten', 'website', '2026-11-02')`,
      [tenant.id],
    )
    await expect(revertMigration(admin, '0126_prospects')).rejects.toThrow(
      'Die Rücknahme von 0126 löscht sie nicht',
    )

    // Taken out by hand, as the sentence says, the rollback goes through, after
    // that of 0133, whose requests for access point at a lead (#318).
    await admin.query(
      `begin; set local session_replication_role = replica; delete from prospects; commit;`,
    )
    await revertMigration(admin, '0133_access_requests')
    await revertMigration(admin, '0126_prospects')

    expect(await tableNames(admin)).not.toContain('prospects')
    expect(await columnNames(admin, 'customers')).not.toContain('source')
    expect(
      (await admin.query<{ rights: string[] }>('select rights from tenant_roles')).rows,
    ).toEqual([{ rights: ['customer.write'] }])
    expect(await forced('customers')).toBe(true)
    expect(await forced('tenant_roles')).toBe(true)
  })
})

/**
 * The rollback of 0127 (#841): a decline is what a customer told the office.
 * The rollback deletes none; while there is one, it stops and changes nothing.
 */
describe('the rollback of the declined offers', () => {
  it('deletes no decline, and stops while there is one', async () => {
    const customer = newId<'customer'>()
    const quote = newId<'document'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Kern, Ingrid')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, status, number, document_date, issued_at)
       values ($1, $2, $3, 'quote', 'issued', 'AN-2026-0450', '2026-10-21', now())`,
      [quote, tenant.id, customer],
    )
    await admin.query(
      "insert into offer_declines (tenant_id, document_id, declined_on) values ($1, $2, '2026-11-04')",
      [tenant.id, quote],
    )

    await expect(revertMigration(admin, '0127_offer_declines')).rejects.toThrow(
      'Die Rücknahme von 0127 löscht sie nicht',
    )
    expect((await admin.query('select count(*)::int as count from offer_declines')).rows).toEqual([
      { count: 1 },
    ])

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      'begin; set local session_replication_role = replica; delete from offer_declines; commit;',
    )
    await revertMigration(admin, '0127_offer_declines')

    expect(await tableNames(admin)).not.toContain('offer_declines')
  })
})

/**
 * The mark of the line of the surcharge (0155, opengewerk#1087). An
 * installation migrates as the owner of the tables, under FORCE: a draft
 * from before gets it on the line its invoice was given, as long as nobody
 * changed that line, it is the only surcharge on the draft and the draft's
 * job is an emergency call. Every other line stays the office's.
 */
describe('the line of the surcharge on the drafts from before 0155', () => {
  const before = () =>
    readMigrationIndex().findIndex(
      (entry) => entry.tag === '0155_document_line_emergency_surcharge',
    )
  const customer = newId<'customer'>()
  const call = newId<'job'>()
  const plain = newId<'job'>()
  const given = newId<'document'>()
  const changedByHand = newId<'document'>()
  const noCall = newId<'document'>()
  const twice = newId<'document'>()
  const typedLater = newId<'document'>()
  const report = newId<'document'>()
  const source = newId<'document'>()
  const copied = newId<'document'>()
  const collected = newId<'document'>()
  const withHeading = newId<'document'>()
  const withTypedWord = newId<'document'>()
  const fromDevice = newId<'document'>()

  async function forced(table: string): Promise<boolean> {
    const { rows } = await admin.query<{ forced: boolean }>(
      'select relrowsecurity and relforcerowsecurity as forced from pg_class where relname = $1',
      [table],
    )

    return rows[0]?.forced ?? false
  }

  it('is set on the line the invoice was given and on no other', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Arslan')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into jobs (id, tenant_id, customer_id, kind, status, designation, emergency_at)
       values ($1, $3, $4, 'service', 'active', 'Heizung ohne Strom', '2026-10-28T01:14:00Z'),
              ($2, $3, $4, 'service', 'active', 'Steckdose lose', null)`,
      [call, plain, tenant.id, customer],
    )
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id)
       values ($1, $5, $6, 'final_invoice', '2026-10-28', $7),
              ($2, $5, $6, 'final_invoice', '2026-10-28', $7),
              ($3, $5, $6, 'final_invoice', '2026-10-28', $8),
              ($4, $5, $6, 'final_invoice', '2026-10-28', $7),
              ($9, $5, $6, 'final_invoice', '2026-10-28', $7)`,
      [given, changedByHand, noCall, twice, tenant.id, customer, call, plain, typedLater],
    )

    // Two more given their surcharge: one with a heading of the word, one
    // with a surcharge the office typed as the word alone. And one a device
    // sent with its lines in one transmission, so at the same moment.
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id)
       values ($1, $3, $4, 'final_invoice', '2026-10-28', $5),
              ($2, $3, $4, 'final_invoice', '2026-10-28', $5),
              ($6, $3, $4, 'final_invoice', '2026-10-28', $5)`,
      [withHeading, withTypedWord, tenant.id, customer, call, fromDevice],
    )

    // Two reports that carry the surcharge as a line of their own: the
    // invoice made out of the first copied that line in its transaction, and
    // so did a collective invoice over the second.
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id)
       values ($1, $3, $4, 'time_and_material_report', '2026-10-28', $5),
              ($2, $3, $4, 'time_and_material_report', '2026-10-28', $5)`,
      [report, source, tenant.id, customer, call],
    )

    for (const reportId of [report, source]) {
      await admin.query(
        `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit, unit_price_cents, net_cents)
         values ($1, $2, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500)`,
        [tenant.id, reportId],
      )
    }

    await admin.query(
      `update documents set status = 'issued', number = 'RB-2026-0001', issued_at = now()
       where id = $1`,
      [source],
    )
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id, predecessor_document_id)
       values ($1, $3, $4, 'final_invoice', '2026-10-28', $5, $6),
              ($2, $3, $4, 'final_invoice', '2026-10-28', $5, null)`,
      [copied, collected, tenant.id, customer, call, report],
    )
    await admin.query(
      `insert into document_sources (tenant_id, document_id, source_document_id, position)
       values ($1, $2, $3, 1)`,
      [tenant.id, collected, source],
    )

    // Given with the invoice, so in its transaction and with its moment; the
    // last one typed by the office later, in a transaction of its own.
    for (const [document, lines, withTheInvoice] of [
      [given, 1, true],
      [changedByHand, 1, true],
      [noCall, 1, true],
      [twice, 2, true],
      [typedLater, 1, false],
      [copied, 1, true],
      [collected, 1, true],
      [withHeading, 1, true],
      [withTypedWord, 1, true],
      [fromDevice, 1, true],
    ] as const) {
      await admin.query(
        `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit, unit_price_cents, net_cents, created_at)
         values ($1, $2, 1, 'Arbeitszeit', 1000, 'hour', 0, 0, (select created_at from documents where id = $2))`,
        [tenant.id, document],
      )

      for (let line = 0; line < lines; line += 1) {
        await admin.query(
          `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit, unit_price_cents, net_cents, created_at)
           values ($1, $2, $3, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500,
             case when $4::boolean then (select created_at from documents where id = $2) else now() end)`,
          [tenant.id, document, line + 2, withTheInvoice],
        )
      }
    }

    await admin.query(
      `insert into document_lines (tenant_id, document_id, kind, position, designation, quantity_milli, unit, unit_price_cents, net_cents)
       values ($1, $2, 'title', 8, 'Notdienstzuschlag Hinweis', 0, 'piece', 0, 0),
              ($1, $3, 'item', 9, 'Notdienstzuschlag', 1000, 'flat_rate', 3000, 3000)`,
      [tenant.id, withHeading, withTypedWord],
    )

    // What the device sent stands in the operations of the sync. A change of
    // the line the given invoice got, refused as a conflict, left it as it
    // was, and it is the server's all the same.
    await admin.query(
      `insert into sync_operations (id, tenant_id, entity, record_id, outcome, device_id)
       select gen_random_uuid(), tenant_id, 'document_lines', id, 'conflict', 'geraet-im-keller'
       from document_lines where document_id = $1 and unit = 'flat_rate'`,
      [given],
    )
    await admin.query(
      `insert into sync_operations (id, tenant_id, entity, record_id, outcome, device_id)
       select gen_random_uuid(), tenant_id, 'document_lines', id, 'applied', 'geraet-im-keller'
       from document_lines where document_id = $1`,
      [fromDevice],
    )

    // The office lowered the surcharge of this one by hand.
    await admin.query(
      `update document_lines set unit_price_cents = 4000, net_cents = 4000
       where document_id = $1 and unit = 'flat_rate'`,
      [changedByHand],
    )

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ document_id: string; marked: number }>(
      `select document_id, count(*) filter (where emergency_surcharge)::int as marked
       from document_lines group by document_id`,
    )

    expect(Object.fromEntries(rows.map((row) => [row.document_id, row.marked]))).toEqual({
      [given]: 1,
      [changedByHand]: 0,
      [noCall]: 0,
      [twice]: 0,
      [typedLater]: 0,
      [report]: 0,
      [source]: 0,
      [copied]: 0,
      [collected]: 0,
      [withHeading]: 1,
      [withTypedWord]: 0,
      [fromDevice]: 0,
    })
    // On both the position of the surcharge, not the heading next to it.
    for (const document of [given, withHeading]) {
      expect(
        (
          await admin.query(
            'select designation from document_lines where document_id = $1 and emergency_surcharge',
            [document],
          )
        ).rows,
        document,
      ).toEqual([{ designation: 'Notdienstzuschlag Nacht' }])
    }

    for (const table of [
      'document_lines',
      'documents',
      'jobs',
      'document_sources',
      'sync_operations',
    ]) {
      expect(await forced(table), table).toBe(true)
    }
  })
})

/**
 * Whether a draft follows its call (0157, opengewerk#1097). One from before
 * does where it has a marked line, came out of a report or is a collective
 * invoice, unless the office typed a surcharge on it or took over the line of
 * the server, by changing or by removing it; an invoice made by hand and an
 * issued one do not. Under FORCE, as an installation migrates.
 */
describe('the drafts from before 0157 that follow their call', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0157_document_follows_call')
  const customer = newId<'customer'>()
  const job = newId<'job'>()
  // One report per invoice made out of one: a report has one successor.
  const reports = [
    newId<'document'>(),
    newId<'document'>(),
    newId<'document'>(),
    newId<'document'>(),
    newId<'document'>(),
    newId<'document'>(),
    newId<'document'>(),
  ]
  const fromReport = newId<'document'>()
  const collective = newId<'document'>()
  const marked = newId<'document'>()
  const typed = newId<'document'>()
  const byHand = newId<'document'>()
  const issued = newId<'document'>()
  const removed = newId<'document'>()
  const renamed = newId<'document'>()
  const taxed = newId<'document'>()

  it('is set where the draft follows and nowhere else', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Arslan')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into jobs (id, tenant_id, customer_id, kind, status, designation)
       values ($1, $2, $3, 'service', 'active', 'Heizung ohne Strom')`,
      [job, tenant.id, customer],
    )
    for (const [index, report] of reports.entries()) {
      await admin.query(
        `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id)
         values ($1, $2, $3, 'time_and_material_report', '2026-10-28', $4)`,
        [report, tenant.id, customer, job],
      )
      await admin.query(
        `update documents set status = 'issued', number = $2, issued_at = now() where id = $1`,
        [report, `RB-2026-000${String(index + 1)}`],
      )
    }

    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id, predecessor_document_id)
       values ($1, $7, $8, 'final_invoice', '2026-10-28', $9, $10),
              ($2, $7, $8, 'final_invoice', '2026-10-28', $9, null),
              ($3, $7, $8, 'final_invoice', '2026-10-28', $9, null),
              ($4, $7, $8, 'final_invoice', '2026-10-28', $9, $11),
              ($5, $7, $8, 'final_invoice', '2026-10-28', $9, null),
              ($6, $7, $8, 'final_invoice', '2026-10-28', $9, $12)`,
      [
        fromReport,
        collective,
        marked,
        typed,
        byHand,
        issued,
        tenant.id,
        customer,
        job,
        reports[0],
        reports[1],
        reports[2],
      ],
    )
    await admin.query(
      `insert into document_sources (tenant_id, document_id, source_document_id, position)
       values ($1, $2, $3, 1)`,
      [tenant.id, collective, reports[3]],
    )
    // A line of the server, taken away, on an invoice made by hand; a surcharge
    // the office typed on one out of the report.
    await admin.query(
      `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit,
         unit_price_cents, net_cents, emergency_surcharge, deleted_at)
       values ($1, $2, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500, true, now()),
              ($1, $3, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500, false, null)`,
      [tenant.id, marked, typed],
    )
    await admin.query(
      `update documents set status = 'issued', number = 'RE-2026-0001', issued_at = now() where id = $1`,
      [issued],
    )

    // Two out of a report whose line of the server the office took over
    // before the update, as the routes of then did: removed, and renamed.
    // Either took the mark away, which the log of the line keeps.
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id, predecessor_document_id)
       values ($1, $3, $4, 'final_invoice', '2026-10-28', $5, $6),
              ($2, $3, $4, 'final_invoice', '2026-10-28', $5, $7)`,
      [removed, renamed, tenant.id, customer, job, reports[4], reports[5]],
    )
    await admin.query(
      `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit,
         unit_price_cents, net_cents, emergency_surcharge)
       values ($1, $2, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500, true),
              ($1, $3, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500, true)`,
      [tenant.id, removed, renamed],
    )
    await admin.query(
      `update document_lines set emergency_surcharge = false, deleted_at = now() where document_id = $1`,
      [removed],
    )
    // And one whose line of the server the office gave a rate of tax of its
    // own, which kept the mark then (CodeRabbit on #1112).
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id, predecessor_document_id)
       values ($1, $2, $3, 'final_invoice', '2026-10-28', $4, $5)`,
      [taxed, tenant.id, customer, job, reports[6]],
    )
    await admin.query(
      `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit,
         unit_price_cents, net_cents, emergency_surcharge, vat_rate)
       values ($1, $2, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500, true, 'zero')`,
      [tenant.id, taxed],
    )
    await admin.query(
      `update document_lines set emergency_surcharge = false, designation = 'Zuschlag Nachteinsatz'
       where document_id = $1`,
      [renamed],
    )

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ id: string; follows_call: boolean }>(
      "select id, follows_call from documents where kind = 'final_invoice'",
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.follows_call]))).toEqual({
      [fromReport]: true,
      [collective]: true,
      [marked]: true,
      [typed]: false,
      [byHand]: false,
      [issued]: false,
      [removed]: false,
      [renamed]: false,
      [taxed]: false,
    })

    for (const table of ['documents', 'document_lines', 'document_sources', 'audit_entries']) {
      const { rows: forced } = await admin.query<{ forced: boolean }>(
        'select relrowsecurity and relforcerowsecurity as forced from pg_class where relname = $1',
        [table],
      )

      expect(forced[0]?.forced, table).toBe(true)
    }
  })

  it('is not set where the office renamed the line of the server before any line had a mark (security review of #1097)', async () => {
    const report = newId<'document'>()
    const invoice = newId<'document'>()
    const repriced = newId<'document'>()
    const secondReport = newId<'document'>()
    const unmarked = readMigrationIndex().findIndex(
      (entry) => entry.tag === '0155_document_line_emergency_surcharge',
    )

    expect(unmarked).toBeGreaterThan(0)

    // An installation on 0.8.0, before the lines had a mark.
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(unmarked))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Arslan')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into jobs (id, tenant_id, customer_id, kind, status, designation)
       values ($1, $2, $3, 'service', 'active', 'Heizung ohne Strom')`,
      [job, tenant.id, customer],
    )
    for (const [index, source] of [report, secondReport].entries()) {
      await admin.query(
        `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id)
         values ($1, $2, $3, 'time_and_material_report', '2026-10-28', $4)`,
        [source, tenant.id, customer, job],
      )
      await admin.query(
        `update documents set status = 'issued', number = $2, issued_at = now() where id = $1`,
        [source, `RB-2026-001${String(index)}`],
      )
    }
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, job_id, predecessor_document_id)
       values ($1, $3, $4, 'final_invoice', '2026-10-28', $5, $6),
              ($2, $3, $4, 'final_invoice', '2026-10-28', $5, $7)`,
      [invoice, repriced, tenant.id, customer, job, report, secondReport],
    )
    // The line of the server as 0.8.0 wrote it, without a mark, then renamed
    // on one invoice and only repriced on the other.
    await admin.query(
      `insert into document_lines (tenant_id, document_id, position, designation, quantity_milli, unit,
         unit_price_cents, net_cents)
       values ($1, $2, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500),
              ($1, $3, 1, 'Notdienstzuschlag Nacht', 1000, 'flat_rate', 4500, 4500)`,
      [tenant.id, invoice, repriced],
    )
    await admin.query(
      `update document_lines set designation = 'Zuschlag Nachteinsatz' where document_id = $1`,
      [invoice],
    )
    await admin.query(
      `update document_lines set unit_price_cents = 5000, net_cents = 5000 where document_id = $1`,
      [repriced],
    )

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ id: string; follows_call: boolean }>(
      'select id, follows_call from documents where id = any($1)',
      [[invoice, repriced]],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.follows_call]))).toEqual({
      [invoice]: false,
      [repriced]: false,
    })
  })
})

/**
 * The day of the rate of the recurring invoices of a contract (0160,
 * opengewerk#1037): a contract from before keeps the end of the period it
 * had, one made after takes the day of the maintenance. Under FORCE, as an
 * installation migrates.
 */
describe('the contracts from before 0160', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0160_contract_rate_day')
  const customer = newId<'customer'>()
  const quotes = [newId<'document'>(), newId<'document'>()] as const
  const contracts = [newId<'maintenance-contract'>(), newId<'maintenance-contract'>()] as const

  async function contractOn(index: 0 | 1) {
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date)
       values ($1, $2, $3, 'quote', '2026-01-01')`,
      [quotes[index], tenant.id, customer],
    )
    await admin.query(
      `insert into maintenance_contracts (id, tenant_id, number, designation, customer_id, quote_id,
         starts_on, first_visit_on, interval_months, term_months, renewal, notice_months, price_kind,
         flat_cents, payment_rhythm)
       values ($1, $2, $3, 'Wartung Elektroanlage', $4, $5, '2026-01-01', '2026-01-15', 6, 24,
         'none', 0, 'flat', 3900, 'monthly')`,
      [contracts[index], tenant.id, `WV-2026-000${String(index + 1)}`, customer, quotes[index]],
    )
  }

  it('keep the end of the period, and a new one takes the day of the maintenance', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await contractOn(0)

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await contractOn(1)

    const { rows } = await admin.query<{ id: string; rate_day: string }>(
      'select id, rate_day from maintenance_contracts where id = any($1)',
      [[...contracts]],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.rate_day]))).toEqual({
      [contracts[0]]: 'period_end',
      [contracts[1]]: 'visit',
    })
  })
})

/**
 * The rollback of 0160 (opengewerk#1037): a period laid out again after a
 * cancellation has two invoices, which the old key cannot hold. The rollback
 * says so before it changes anything.
 */
describe('the rollback of the day of the rate', () => {
  it('stops before it changes anything where a period was laid out again', async () => {
    const customer = newId<'customer'>()
    const quote = newId<'document'>()
    const contract = newId<'maintenance-contract'>()
    const first = newId<'document'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Hausverwaltung Süd GmbH')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date)
       values ($1, $2, $3, 'quote', '2026-01-01')`,
      [quote, tenant.id, customer],
    )
    await admin.query(
      `insert into maintenance_contracts (id, tenant_id, number, designation, customer_id, quote_id,
         starts_on, first_visit_on, interval_months, term_months, renewal, notice_months, price_kind,
         flat_cents, payment_rhythm)
       values ($1, $2, 'WV-2026-0001', 'Wartung Elektroanlage', $3, $4, '2026-01-01', '2026-01-15',
         6, 24, 'none', 0, 'flat', 3900, 'monthly')`,
      [contract, tenant.id, customer, quote],
    )
    await admin.query(
      `insert into documents (id, tenant_id, customer_id, kind, document_date, service_from, service_until, maintenance_contract_id)
       values ($1, $2, $3, 'recurring_invoice', '2026-01-01', '2026-01-01', '2026-01-31', $4)`,
      [first, tenant.id, customer, contract],
    )
    await admin.query(
      `update documents set status = 'issued', number = 'RE-2026-0001', issued_at = now() where id = $1`,
      [first],
    )
    await admin.query(`update documents set status = 'cancelled' where id = $1`, [first])
    await admin.query(
      `insert into documents (tenant_id, customer_id, kind, document_date, service_from, service_until, maintenance_contract_id)
       values ($1, $2, 'recurring_invoice', '2026-02-01', '2026-01-01', '2026-01-31', $3)`,
      [tenant.id, customer, contract],
    )

    await expect(revertMigration(admin, '0160_contract_rate_day')).rejects.toThrow(
      'die Rücknahme von 0160 hält das nicht',
    )
    expect(await columnNames(admin, 'maintenance_contracts')).toContain('rate_day')
  })
})

/**
 * The totals of the documents issued before 0159 (opengewerk#1035): an issued
 * and a cancelled one take those of their snapshot, a draft none. Under FORCE,
 * as an installation migrates.
 */
describe('the documents issued before 0159', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0159_document_issued_totals')
  const customer = newId<'customer'>()
  const issued = newId<'document'>()
  const cancelled = newId<'document'>()
  const draft = newId<'document'>()
  // A snapshot without totals, which no version wrote: it stays without, and
  // the migration goes on.
  const bare = newId<'document'>()
  const totals = (netCents: number) => ({
    netCents,
    taxCents: netCents * 0.16,
    grossCents: netCents * 1.16,
    byRate: [
      {
        rate: 'standard',
        basisPoints: 1600,
        netCents,
        taxCents: netCents * 0.16,
        grossCents: netCents * 1.16,
      },
    ],
    taxNote: null,
  })

  it('take the totals of their snapshot, and a draft none', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Arslan')",
      [customer, tenant.id],
    )
    for (const document of [issued, cancelled, draft, bare]) {
      await admin.query(
        `insert into documents (id, tenant_id, customer_id, kind, document_date)
         values ($1, $2, $3, 'final_invoice', '2021-01-04')`,
        [document, tenant.id, customer],
      )
    }
    for (const [index, document] of [issued, cancelled, bare].entries()) {
      await admin.query(
        `update documents set status = 'issued', number = $2, issued_at = now() where id = $1`,
        [document, `RE-2021-000${String(index + 1)}`],
      )
      await admin.query(
        'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
        [
          tenant.id,
          document,
          document === bare
            ? { version: 15 }
            : { version: 15, totals: totals(10000 * (index + 1)) },
        ],
      )
    }
    await admin.query(`update documents set status = 'cancelled' where id = $1`, [cancelled])

    const sequences = async () =>
      Object.fromEntries(
        (
          await admin.query<{ id: string; change_sequence: string }>(
            'select id, change_sequence from documents where id = any($1)',
            [[issued, cancelled, draft]],
          )
        ).rows.map((row) => [row.id, BigInt(row.change_sequence)]),
      )
    const stampedBefore = await sequences()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ id: string; issued_totals: unknown }>(
      'select id, issued_totals from documents where id = any($1)',
      [[issued, cancelled, draft, bare]],
    )
    const stampedAfter = await sequences()

    expect(Object.fromEntries(rows.map((row) => [row.id, row.issued_totals]))).toEqual({
      [issued]: totals(10000),
      [cancelled]: totals(20000),
      [draft]: null,
      [bare]: null,
    })
    // A device that pulled them before the update gets them with its next
    // exchange, which asks for what changed since its cursor.
    expect(stampedAfter[issued]).toBeGreaterThan(stampedBefore[issued] ?? 0n)
    expect(stampedAfter[cancelled]).toBeGreaterThan(stampedBefore[cancelled] ?? 0n)
    expect(stampedAfter[draft]).toBe(stampedBefore[draft])
  })
})

describe('the documents issued before 0179', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0179_payment_terms_of_customers')
  const customer = newId<'customer'>()
  const issued = newId<'document'>()
  const cancelled = newId<'document'>()
  const draft = newId<'document'>()
  // An invoice for nothing froze no term: it stays without one.
  const none = newId<'document'>()
  const term = (days: number) => ({ days, dueOn: `2021-01-${String(4 + days).padStart(2, '0')}` })

  it('take the payment term of their snapshot, and a draft none', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Arslan')",
      [customer, tenant.id],
    )
    for (const document of [issued, cancelled, draft, none]) {
      await admin.query(
        `insert into documents (id, tenant_id, customer_id, kind, document_date)
         values ($1, $2, $3, 'final_invoice', '2021-01-04')`,
        [document, tenant.id, customer],
      )
    }
    for (const [index, document] of [issued, cancelled, none].entries()) {
      await admin.query(
        `update documents set status = 'issued', number = $2, issued_at = now() where id = $1`,
        [document, `RE-2021-000${String(index + 1)}`],
      )
      await admin.query(
        'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
        [
          tenant.id,
          document,
          { version: 16, paymentTerm: document === none ? null : term(7 * (index + 1)) },
        ],
      )
    }
    await admin.query(`update documents set status = 'cancelled' where id = $1`, [cancelled])

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ id: string; issued_payment_term: unknown }>(
      'select id, issued_payment_term from documents where id = any($1)',
      [[issued, cancelled, draft, none]],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.issued_payment_term]))).toEqual({
      [issued]: term(7),
      [cancelled]: term(14),
      [draft]: null,
      [none]: null,
    })
    // In the log of the business as something the migration did, and the
    // three tables lifted for it are forced again (CodeRabbit).
    const { rows: logged } = await admin.query<{ record_id: string; reason: string | null }>(
      `select distinct record_id, reason from audit_entries
        where table_name = 'documents' and field = 'issued_payment_term' order by record_id`,
    )

    expect(logged).toEqual(
      [issued, cancelled].sort().map((id) => ({ record_id: id, reason: 'migration' })),
    )

    const { rows: forced } = await admin.query<{ relname: string; relforcerowsecurity: boolean }>(
      `select relname, relforcerowsecurity from pg_class
         where relname in ('audit_entries', 'document_snapshots', 'documents') order by relname`,
    )

    expect(forced).toEqual([
      { relname: 'audit_entries', relforcerowsecurity: true },
      { relname: 'document_snapshots', relforcerowsecurity: true },
      { relname: 'documents', relforcerowsecurity: true },
    ])
    // And it stays as it went out, as the totals do.
    await expect(
      admin.query('update documents set issued_payment_term = $2 where id = $1', [
        issued,
        term(30),
      ]),
    ).rejects.toThrow()
  })
})

/**
 * The rollback of 0179 (#329) stops while a payment that stands granted a
 * cash discount: without it the invoice would be open again beside a booking
 * that settled it. Also played statement by statement.
 */
describe('the rollback of 0179', () => {
  it('keeps the discounts granted, also played statement by statement', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const customer = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg') returning id`,
      [tenant.id],
    )
    const invoice = await admin.query<{ id: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date)
       values ($1, $2, 'final_invoice', '2026-09-21') returning id`,
      [tenant.id, customer.rows[0]?.id],
    )
    const payment = await admin.query<{ id: string }>(
      `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
       values ($1, $2, 116620, '2026-09-25', 'outside') returning id`,
      [tenant.id, customer.rows[0]?.id],
    )
    const split = (grossCents: number) =>
      JSON.stringify({ netCents: grossCents, taxCents: 0, grossCents, byRate: [] })

    await admin.query(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents,
         allocated_on, split, discount_cents, discount_split)
       values ($1, $2, 'invoice', $3, 116620, '2026-09-25', $4, 2380, $5)`,
      [tenant.id, payment.rows[0]?.id, invoice.rows[0]?.id, split(116_620), split(2_380)],
    )

    const failures: string[] = []
    const rollback = readFileSync(
      join(migrationsFolder, 'down', '0179_payment_terms_of_customers.sql'),
      'utf8',
    )

    for (const statement of statementsOf(rollback)) {
      await admin.query(statement).catch((error: unknown) => {
        failures.push(reasonOf(error))
      })
    }

    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('Die Rücknahme von 0179 würde es löschen')
    expect(
      (
        await admin.query<{ discount: number }>(
          'select discount_cents as discount from payment_allocations',
        )
      ).rows,
    ).toEqual([{ discount: 2380 }])
    // Nothing else went either: the rollback is one block (CodeRabbit).
    expect(await columnNames(admin, 'customers')).toEqual(
      expect.arrayContaining([
        'payment_term_days',
        'cash_discount_hundredths',
        'cash_discount_days',
      ]),
    )
    expect(await columnNames(admin, 'documents')).toEqual(
      expect.arrayContaining([
        'cash_discount_hundredths',
        'cash_discount_days',
        'issued_payment_term',
      ]),
    )
  })

  // A snapshot never changes, and the version before cannot read version 17
  // (opengewerk#1229): one fixed with it stops the rollback as well.
  it('keeps the documents fixed with version 17, also played statement by statement', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const customer = await admin.query<{ id: string }>(
      `insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg') returning id`,
      [tenant.id],
    )
    const invoice = await admin.query<{ id: string }>(
      `insert into documents (tenant_id, customer_id, kind, document_date)
       values ($1, $2, 'final_invoice', '2026-09-21') returning id`,
      [tenant.id, customer.rows[0]?.id],
    )

    await admin.query(
      `update documents set status = 'issued', number = 'RE-2026-0001', issued_at = now() where id = $1`,
      [invoice.rows[0]?.id],
    )
    await admin.query(
      'insert into document_snapshots (tenant_id, document_id, content) values ($1, $2, $3)',
      [tenant.id, invoice.rows[0]?.id, { version: 17, paymentTerm: null }],
    )

    const failures: string[] = []
    const rollback = readFileSync(
      join(migrationsFolder, 'down', '0179_payment_terms_of_customers.sql'),
      'utf8',
    )

    for (const statement of statementsOf(rollback)) {
      await admin.query(statement).catch((error: unknown) => {
        failures.push(reasonOf(error))
      })
    }

    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('mit Fassung 17 ihres Inhalts oder einer neueren festgeschrieben')
    expect(await columnNames(admin, 'payment_allocations')).toContain('discount_cents')
    expect(await columnNames(admin, 'customers')).toContain('payment_term_days')
    expect(await columnNames(admin, 'documents')).toContain('issued_payment_term')
  })
})

/**
 * The rollback of 0128 (#313): an entry in the history is what somebody said
 * or noted. The rollback deletes none; while there is one, it stops.
 */
describe('the rollback of the history', () => {
  it('deletes no entry, and stops while there is one', async () => {
    const customer = newId<'customer'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      `insert into communications (tenant_id, customer_id, kind, text, happened_at)
       values ($1, $2, 'note', 'Schlüssel beim Hausmeister.', now())`,
      [tenant.id, customer],
    )

    await expect(revertMigration(admin, '0128_communications')).rejects.toThrow(
      'Die Rücknahme von 0128 löscht sie nicht',
    )
    expect((await admin.query('select count(*)::int as count from communications')).rows).toEqual([
      { count: 1 },
    ])

    // Taken out by hand, as the sentence says, the rollback goes through.
    await admin.query(
      'begin; set local session_replication_role = replica; delete from communications; commit;',
    )
    await revertMigration(admin, '0128_communications')

    expect(await tableNames(admin)).not.toContain('communications')
  })
})

/**
 * The rollback of 0129 (#317): the protocol of the deletion concept says what
 * went, and the rollback deletes no line of it; while there is one, it stops.
 */
describe('the rollback of the deletion concept', () => {
  it('deletes no line of the protocol, and stops while there is one', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    // Who deleted comes from the transaction, as in the application.
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${tenant.id}', 'prospect', '${newId<'prospect'>()}',
               'Lead aus einem Anruf, letzter Kontakt 02.10.2025', false, 9, 'lena');
       commit;`,
    )

    await expect(revertMigration(admin, '0129_erasures')).rejects.toThrow(
      'Die Rücknahme von 0129 löscht sie nicht',
    )
    expect((await admin.query('select count(*)::int as count from erasures')).rows).toEqual([
      { count: 1 },
    ])

    await admin.query(
      'begin; set local session_replication_role = replica; delete from erasures; commit;',
    )
    await revertMigration(admin, '0129_erasures')

    expect(await tableNames(admin)).not.toContain('erasures')
    expect(await tableNames(admin)).not.toContain('erasure_automations')
  })
})

/**
 * The rollback of 0130 (#845): a request for deletion and a customer deleted
 * are what the protocol keeps, and the rollback deletes neither; while there
 * is one, it stops. Without them it closes the locks again and takes the kind
 * `customer` out of its type, a lead deleted before staying in the protocol.
 */
describe('the rollback of deleting customers', () => {
  it('deletes no request and no line of a customer, and stops while there is one', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const customer = newId<'customer'>()

    await admin.query(
      "insert into customers (id, tenant_id, kind, name) values ($1, $2, 'private', 'Familie Weber')",
      [customer, tenant.id],
    )
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, answer_due_on, created_by)
       values ('${tenant.id}', '${customer}', '2026-11-02', 'email', '2026-12-02', 'lena');
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${tenant.id}', 'prospect', '${newId<'prospect'>()}',
               'Lead aus einem Anruf, letzter Kontakt 02.10.2025', false, 9, 'lena');
       commit;`,
    )

    await expect(revertMigration(admin, '0130_customer_erasure')).rejects.toThrow(
      'Die Rücknahme von 0130 löscht sie nicht',
    )

    await admin.query(
      'begin; set local session_replication_role = replica; delete from erasure_requests; commit;',
    )
    await revertMigration(admin, '0130_customer_erasure')

    expect(await tableNames(admin)).not.toContain('erasure_requests')
    expect((await admin.query('select kind::text as kind from erasures')).rows).toEqual([
      { kind: 'prospect' },
    ])
    expect(
      (
        await admin.query(
          "select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'erasure_kind' and e.enumlabel = 'customer'",
        )
      ).rowCount,
    ).toBe(0)
  })

  it('deletes no line of the staff, and stops while there is one (0131)', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${tenant.id}', 'sickness', '${newId<'absence'>()}', 'Krankheit, letzter Tag 14.10.2025', false, 20, 'lena');
       commit;`,
    )

    await expect(revertMigration(admin, '0131_staff_erasure')).rejects.toThrow(
      'Die Rücknahme von 0131 löscht sie nicht',
    )

    await admin.query(
      'begin; set local session_replication_role = replica; delete from erasures; commit;',
    )
    // A later migration that hangs on 0131 goes back first, as in a rollback in
    // order: 0139 locks the earlier certificates with its `goes_with_the_file`.
    await revertMigration(admin, '0139_replaced_certificates')
    await revertMigration(admin, '0131_staff_erasure')

    const labels = await admin.query(
      "select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'erasure_kind' order by e.enumsortorder",
    )

    expect(labels.rows.map((row: { enumlabel: string }) => row.enumlabel)).toEqual([
      'prospect',
      'customer',
    ])
    expect(
      (await admin.query("select 1 from pg_proc where proname = 'staff_year_key'")).rowCount,
    ).toBe(0)
  })

  it('takes no certificate and no earlier one away, and stops while there is one (0138, 0139)', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const person = newId<'person'>()
    const first = 'c'.repeat(64)
    const second = 'd'.repeat(64)

    // A certificate replaced once (opengewerk#802): the one of now and the one of before.
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into people (id, tenant_id, name) values ('${person}', '${tenant.id}', 'Anna Weber');
       insert into files (tenant_id, sha256, size_bytes, media_type)
         values ('${tenant.id}', '${first}', 3, 'application/pdf'), ('${tenant.id}', '${second}', 3, 'application/pdf');
       insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
         values ('${tenant.id}', '${person}', 'core.driving_licence', '${first}', 'erster.pdf');
       update qualifications set certificate_sha256 = '${second}', certificate_name = 'zweiter.pdf'
        where person_id = '${person}';
       commit;`,
    )

    await expect(revertMigration(admin, '0139_replaced_certificates')).rejects.toThrow(
      'Die Rücknahme von 0139 ließe ihre Dateien ohne Halt im Speicher',
    )
    await admin.query(
      'begin; set local session_replication_role = replica; delete from replaced_certificates; commit;',
    )
    await revertMigration(admin, '0139_replaced_certificates')
    await expect(revertMigration(admin, '0138_qualification_certificate_name')).rejects.toThrow(
      'Die Rücknahme von 0138 nähme ihnen den Namen',
    )
    expect(
      (
        await admin.query<{ certificate_name: string }>(
          'select certificate_name from qualifications',
        )
      ).rows,
    ).toEqual([{ certificate_name: 'zweiter.pdf' }])

    await admin.query(
      `begin; set local session_replication_role = replica;
       update qualifications set certificate_sha256 = null, certificate_name = null; commit;`,
    )
    await revertMigration(admin, '0138_qualification_certificate_name')

    expect(
      (
        await admin.query(
          "select 1 from information_schema.columns where table_name = 'qualifications' and column_name = 'certificate_name'",
        )
      ).rowCount,
    ).toBe(0)
  })

  it('deletes no line of a site, and stops while there is one (0132)', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${tenant.id}', 'site', '${newId<'site'>()}', 'Objekt, letztes Protokoll 20.04.2015', false, 40, 'lena');
       commit;`,
    )

    await expect(revertMigration(admin, '0132_site_erasure')).rejects.toThrow(
      'Die Rücknahme von 0132 löscht sie nicht',
    )

    await admin.query(
      'begin; set local session_replication_role = replica; delete from erasures; commit;',
    )
    await revertMigration(admin, '0132_site_erasure')

    const labels = await admin.query(
      "select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'erasure_kind' order by e.enumsortorder",
    )

    expect(labels.rows.map((row: { enumlabel: string }) => row.enumlabel)).toEqual([
      'prospect',
      'customer',
      'sickness',
      'staff_year',
      'person',
    ])
    expect(
      (await admin.query("select 1 from pg_proc where proname = 'site_erasing'")).rowCount,
    ).toBe(0)
  })
})

/**
 * The day of a statement read before 0213 (#1331): 0.12.0 did not keep it, so
 * the years it is kept count from the day it was read, in Germany. Under
 * FORCE, as an installation migrates, and without a line in the change log.
 */
describe('the bank statements from before 0213', () => {
  it('count as made on the day they were read, and the change log says nothing of it (#1331)', async () => {
    const at = readMigrationIndex().findIndex(
      (entry) => entry.tag === '0213_bank_statement_erasure',
    )
    const sha256 = 'cd'.repeat(32)

    expect(at).toBeGreaterThan(0)
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(at))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      "insert into files (tenant_id, sha256, size_bytes, media_type) values ($1, $2, 3, 'application/xml')",
      [tenant.id, sha256],
    )
    // Read at half past midnight in Germany, which is still the day before in UTC.
    await admin.query(
      `insert into bank_statements (tenant_id, file_sha256, file_name, created_at)
       values ($1, $2, 'auszug.xml', '2027-01-01 00:30:00+01')`,
      [tenant.id, sha256],
    )

    // Around the turn of the year: a booking of the next one counts, more than a month ahead does not.
    for (const [name, sha, days] of [
      ['mit-folgetag.xml', 'da', ['2026-12-30', '2027-01-02']],
      ['einen-monat.xml', 'db', ['2027-01-31']],
      ['zu-weit.xml', 'dc', ['2027-02-01', '2072-01-02']],
    ] as const) {
      const statement = newId<'bank-statement'>()

      await admin.query(
        `begin;
         insert into files (tenant_id, sha256, size_bytes, media_type)
           values ('${tenant.id}', '${sha.repeat(32)}', 3, 'application/xml');
         insert into bank_accounts (tenant_id, iban, name)
           values ('${tenant.id}', 'DE02120300000000202051', 'Girokonto') on conflict do nothing;
         insert into bank_statements (id, tenant_id, file_sha256, file_name, created_at)
           values ('${statement}', '${tenant.id}', '${sha.repeat(32)}', '${name}', '2026-12-31 18:00:00+01');
         ${days
           .map(
             (
               day,
             ) => `insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, purpose)
               select '${tenant.id}', id, '${statement}', '${name} ${day}', '${day}', 100, '' from bank_accounts;`,
           )
           .join('\n')}
         commit;`,
      )
    }

    const before = await chain()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ file_name: string; made_on: string }>(
      'select file_name, made_on::text as made_on from bank_statements order by file_name',
    )

    expect(rows).toEqual([
      { file_name: 'auszug.xml', made_on: '2027-01-01' },
      { file_name: 'einen-monat.xml', made_on: '2027-01-31' },
      { file_name: 'mit-folgetag.xml', made_on: '2027-01-02' },
      { file_name: 'zu-weit.xml', made_on: '2026-12-31' },
    ])
    expect(
      (
        await admin.query(
          `select 1 from pg_class where relname in ('bank_statements', 'bank_transactions') and relforcerowsecurity
           union all
           select 1 from pg_trigger where tgrelid = 'public.bank_statements'::regclass and tgname = 'audit_changes' and tgenabled = 'O'`,
        )
      ).rowCount,
    ).toBe(3)
    expect(await chain()).toEqual(before)

    // 0.12.0 runs on until the update has ended, and reads one in without the day. Of these two
    // zones one is at any moment on another day than Germany.
    for (const [zone, sha] of [
      ['Etc/GMT+12', 'ce'],
      ['Etc/GMT-14', 'cf'],
    ] as const) {
      const [, , , inserted] = (await admin.query(
        `begin; set local time zone '${zone}';
         insert into files (tenant_id, sha256, size_bytes, media_type)
           values ('${tenant.id}', '${sha.repeat(32)}', 3, 'application/xml');
         insert into bank_statements (tenant_id, file_sha256, file_name)
           values ('${tenant.id}', '${sha.repeat(32)}', 'neu.xml')
           returning made_on = (now() at time zone 'Europe/Berlin')::date as today;
         commit;`,
      )) as unknown as readonly { readonly rows: readonly unknown[] }[]

      expect(inserted?.rows, zone).toEqual([{ today: true }])
    }
  })
})

/** The rollback of 0213 (#1331): the protocol of what was deleted stays. */
describe('the rollback of the bank statements in the deletion concept', () => {
  it('deletes no line of a statement, and stops while there is one (0213)', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ('${tenant.id}', 'bank_statement', '${newId<'bank-statement'>()}', 'Kontoauszug vom 30.12.2017', false, 4, 'lena');
       commit;`,
    )
    await expect(revertMigration(admin, '0213_bank_statement_erasure')).rejects.toThrow(
      'Die Rücknahme von 0213 löscht sie nicht',
    )
    await admin.query(
      'begin; set local session_replication_role = replica; delete from erasures; commit;',
    )
    await revertMigration(admin, '0213_bank_statement_erasure')

    const labels = await admin.query(
      "select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'erasure_kind' and e.enumlabel = 'bank_statement'",
    )

    expect(labels.rowCount).toBe(0)
    expect(
      (await admin.query("select 1 from pg_proc where proname = 'bank_statement_erasing'"))
        .rowCount,
    ).toBe(0)
  })
})

/**
 * The rollback of 0133 (#318): a request for access is a record that
 * somebody asked and was answered. The rollback deletes none; while there is
 * one, it stops and changes nothing. Taken out by hand, it goes through and
 * takes the right `privacy.access` from every role.
 */
describe('the rollback of the requests for access', () => {
  it('deletes no request, and stops while there is one (0133)', async () => {
    const customer = newId<'customer'>()

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor)
         values ($1, 'owner', 'Inhaber', '{customer.read,privacy.access}', true, false)`,
      [tenant.id],
    )
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into customers (id, tenant_id, kind, name) values ('${customer}', '${tenant.id}', 'private', 'Familie Weber');
       insert into access_requests (tenant_id, subject, customer_id, received_on, channel, answer_due_on, created_by)
       values ('${tenant.id}', 'customer', '${customer}', '2026-11-02', 'email', '2026-12-02', 'lena');
       commit;`,
    )

    await expect(revertMigration(admin, '0133_access_requests')).rejects.toThrow(
      'Die Rücknahme von 0133 löscht sie nicht',
    )
    expect((await admin.query('select 1 from access_requests')).rowCount).toBe(1)

    await admin.query(
      'begin; set local session_replication_role = replica; delete from access_requests; commit;',
    )
    await revertMigration(admin, '0133_access_requests')

    expect(await tableNames(admin)).not.toContain('access_requests')
    expect(
      (await admin.query<{ rights: string[] }>('select rights from tenant_roles')).rows,
    ).toEqual([{ rights: ['customer.read'] }])
    expect(
      (
        await admin.query(
          "select 1 from pg_type where typname in ('personal_subject', 'access_request_status')",
        )
      ).rowCount,
    ).toBe(0)
  })
})

/**
 * The rollback of 0134 (#319): what whoever leads wrote for the record of the
 * processing goes with its two tables, rows and all.
 */
describe('the rollback of the record of the processing', () => {
  it('takes both tables with what was written (0134)', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), migrationsFolder)
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into processing_record_settings (tenant_id, controller) values ($1, 'Elektro Kohm GmbH')`,
      [tenant.id],
    )
    await admin.query(
      `insert into processing_record_activities (tenant_id, activity, recipients) values ($1, 'mail', 'Mailo GmbH')`,
      [tenant.id],
    )

    await revertMigration(admin, '0134_processing_record')

    expect(await tableNames(admin)).not.toContain('processing_record_settings')
    expect(await tableNames(admin)).not.toContain('processing_record_activities')
  })
})

/**
 * A cluster upgraded from before PostgreSQL 15 lets every role create in
 * public, and what the application put there first would be found by the
 * functions that run as the owner of the tables; every trigger function of the
 * foundation that runs as the owner was open to every role as well (#975).
 * 0150 takes both back. Its rollback opens the functions again and leaves the
 * schema closed.
 */
describe('an instance whose cluster lets every role create in public', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0150_definer_triggers_closed')

  async function open(): Promise<{ creates: boolean; executes: boolean } | undefined> {
    const { rows } = await admin.query<{ creates: boolean; executes: boolean }>(
      `select has_schema_privilege('opengewerk_app', 'public', 'CREATE') as creates,
              has_function_privilege('opengewerk_app', 'public.record_change()', 'EXECUTE') as executes`,
    )

    return rows[0]
  }

  it('takes the right to create there and to execute the trigger functions from every role', async () => {
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('grant create on schema public to public')

    expect(await open()).toEqual({ creates: true, executes: true })

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    expect(await open()).toEqual({ creates: false, executes: false })

    // And every function, the application's own among them, sets a search
    // path and searches the temporary schema last, where a type of another
    // role would otherwise stand in for one it declares; the functions of
    // extensions keep their own.
    const { rows: paths } = await admin.query<{ signature: string; path: string | null }>(
      `select p.oid::regprocedure::text as signature,
              (select s from unnest(p.proconfig) s where s like 'search_path=%') as path
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and not exists (select 1 from pg_depend d
                           where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`,
    )

    expect(paths.length).toBeGreaterThan(90)
    expect(paths.filter((row) => !row.path?.endsWith('pg_temp'))).toEqual([])

    const { rows: unset } = await admin.query<{ signature: string }>(
      `select p.oid::regprocedure::text as signature
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef
          and not exists (select 1 from unnest(p.proconfig) s where s like 'search_path=%')`,
    )

    expect(unset).toEqual([])

    await revertMigration(admin, '0150_definer_triggers_closed')

    expect(await open()).toEqual({ creates: false, executes: true })
  })
})

/**
 * When the files from before 0208 were stored last (opengewerk#1388): nobody
 * wrote it down, so their thirty days begin with the update. Under FORCE, as
 * an installation migrates.
 */
describe('the uploads from before 0208', () => {
  it('count as stored with the update, so that the first run takes none of them (#1388)', async () => {
    const at = readMigrationIndex().findIndex((entry) => entry.tag === '0208_unfiled_files')
    const sha256 = 'ab'.repeat(32)

    expect(at).toBeGreaterThan(0)
    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(at))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await admin.query(
      `insert into files (tenant_id, sha256, size_bytes, media_type, created_at)
       values ($1, $2, 3, 'image/png', now() - interval '90 days')`,
      [tenant.id, sha256],
    )
    await admin.query(
      `insert into file_uploads (tenant_id, sha256, user_id, created_at, updated_at)
       values ($1, $2, 'kurt', now() - interval '90 days', now() - interval '90 days')`,
      [tenant.id, sha256],
    )

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ fresh: boolean; forced: boolean }>(
      `select u.updated_at > now() - interval '1 hour' as fresh, c.relforcerowsecurity as forced
         from file_uploads u, pg_class c where c.oid = 'public.file_uploads'::regclass`,
    )

    expect(rows).toEqual([{ fresh: true, forced: true }])

    // Under FORCE the owner reads the conflicts only through a policy: one that
    // is open keeps the photo it names, and a file nothing names goes (#1520).
    const wanted = 'cd'.repeat(32)
    const unnamed = 'ef'.repeat(32)

    await admin.query(
      `insert into files (tenant_id, sha256, size_bytes, media_type, created_at)
       select $1, hash, 3, 'image/png', now() - interval '90 days' from unnest($2::text[]) as hash`,
      [tenant.id, [wanted, unnamed]],
    )
    await admin.query(
      `insert into sync_conflicts
         (tenant_id, operation_id, entity, record_id, reason, fields, wanted, seen, found, device_id, recorded_at)
       values ($1, gen_random_uuid(), 'attachment_versions', gen_random_uuid(), 'record_missing',
               array['attachmentId'], jsonb_build_object('sha256', $2::text), '{}', '{}', 'tablet-a', now())`,
      [tenant.id, wanted],
    )

    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query("select set_config('app.tenant_id', $1, true)", [tenant.id])
      await client.query('select take_unfiled_files($1, $2)', [
        tenant.id,
        [sha256, wanted, unnamed],
      ])
      await client.query('commit')
    } finally {
      client.release()
    }

    const { rows: left } = await admin.query<{ sha256: string }>(
      'select sha256 from files order by sha256',
    )

    expect(left.map((row) => row.sha256)).toEqual([sha256, wanted])
  })
})

/**
 * The year of the chains of time from before 0161 (opengewerk#1044): every
 * entry gets the year of the first of its chain, past a hundred links too,
 * and keeps the moment it was written, without a line in the log. Under
 * FORCE, as an installation migrates.
 */
describe('the records of time from before 0161', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0161_time_entry_chain_year')

  it('take the year their chain began in, past a hundred links, and keep when they were written (#1044)', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    // An entry on New Year's Eve 2019, a correction that moves it past New
    // Year and a hundred corrections of that one, as an earlier version let
    // them come; all written on 1 January 2020.
    await admin.query(
      `begin; set local app.user_id = 'kurt';
       do $$
       begin
         for i in 0..101 loop
           insert into time_entries (id, tenant_id, user_id, kind, started_at, ended_at, note, corrects_entry_id)
           values (md5('kette' || i)::uuid, '${tenant.id}', 'kurt', 'work',
                   case when i = 0 then '2019-12-31 22:00+01' else '2020-01-01 00:10+01' end::timestamptz,
                   case when i = 0 then '2019-12-31 23:30+01' else '2020-01-01 01:00+01' end::timestamptz,
                   'Kette', case when i = 0 then null else md5('kette' || (i - 1))::uuid end);
         end loop;
       end
       $$;
       set local session_replication_role = replica;
       -- Each written at a moment of its own, to the microsecond.
       update time_entries t
          set updated_at = '2020-01-01 01:00:00.123456+01'::timestamptz + n.i * interval '1.000001 second'
         from (select id, row_number() over (order by started_at, id) as i from time_entries) n
        where t.id = n.id;
       commit;`,
    )

    const written = async () =>
      (
        await admin.query<{ id: string; written: string }>(
          `select id, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as written
             from time_entries order by id`,
        )
      ).rows
    const stamped = await written()
    const logged = await chain()

    await runMigrations(ownerDatabaseUrl(), migrationsFolder)

    const { rows } = await admin.query<{ chain_year: number; n: number }>(
      'select chain_year, count(*)::int as n from time_entries group by 1',
    )

    expect(rows).toEqual([{ chain_year: 2019, n: 102 }])
    expect(new Set(stamped.map((row) => row.written)).size).toBe(102)
    expect(await written()).toEqual(stamped)
    expect(await chain()).toEqual(logged)
  })
})

/**
 * 0222 empties the conflicts of earlier deletions about records that never
 * came to be (GHSA-9fqg-2836-72wm): one that names a record a deletion
 * emptied, and after it the version of a photo that names only the photo.
 * Under FORCE, as an installation migrates.
 */
describe('the conflicts about records that never came to be, from before 0222', () => {
  const before = () =>
    readMigrationIndex().findIndex((entry) => entry.tag === '0222_conflicts_naming_erased_records')

  it('keep no value of what a deletion emptied, and every other one keeps its own', async () => {
    expect(before()).toBeGreaterThan(0)

    await resetSchema(admin)
    await runMigrations(ownerDatabaseUrl(), releaseFolder(before()))
    await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])

    const job = newId()
    const otherJob = newId()
    const site = newId()
    const photo = newId()
    const version = newId()
    const note = newId()
    const atSite = newId()
    const other = newId()
    const time = newId()
    const protocol = newId()
    const protocolOfGone = newId()
    const goneSite = newId()
    const jobOfGone = newId()
    const takenBack = newId()
    const itsVersion = newId()
    const customerReason =
      'Gelöscht nach dem Löschkonzept: ein Kunde, mit dem nichts mehr läuft, oder einer, der um das Löschen gebeten hat.'
    const siteReason =
      'Gelöscht nach dem Löschkonzept: ein Objekt eines gelöschten Kunden mit seinen Anlagen, dreißig Jahre nach dem letzten Protokoll oder Auftrag dort.'

    // What a deletion left in the log: the job and the site blacked out with
    // the customer, another site with its own deletion, another job by hand.
    for (const [index, [table, record, reason]] of (
      [
        ['jobs', job, customerReason],
        ['sites', site, customerReason],
        ['sites', goneSite, siteReason],
        ['jobs', otherJob, 'Auskunft der Person'],
      ] as const
    ).entries()) {
      const entry = newId()

      await admin.query(
        `begin;
         set local session_replication_role = replica;
         insert into audit_entries (id, tenant_id, change_id, table_name, record_id, operation, field,
                                    new_value, sequence, hash, database_role)
           values ('${entry}', '${tenant.id}', gen_random_uuid(), '${table}', '${record}', 'insert',
                   'notes', '"Alt"', ${String(1000 + index)}, 'hash', 'opengewerk_app');
         insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
           values ('${tenant.id}', '${entry}', 'new', '${reason}', 'lena');
         commit;`,
      )
    }

    await admin.query(
      `begin;
       set local session_replication_role = replica;
       insert into jobs (id, tenant_id, customer_id, site_id, kind, status, designation)
         values ('${jobOfGone}', '${tenant.id}', gen_random_uuid(), '${goneSite}', 'project', 'completed', 'Gelöschter Auftrag');
       commit;`,
    )

    // The version first, as its key may come before that of its photo.
    const conflicts = [
      ['attachment_versions', version, { attachmentId: photo, fileName: 'vossberg.jpg' }],
      ['attachments', photo, { jobId: job, title: 'Vossberg' }],
      ['job_notes', note, { jobId: job, text: 'Vossberg' }],
      // Its second change, which names nothing by itself.
      ['job_notes', note, { text: 'Dann Vossberg' }],
      ['attachments', atSite, { siteId: site, title: 'Dach' }],
      ['job_notes', other, { jobId: otherJob, text: 'Nachbar' }],
      // The time stays with the staff, a protocol until the site of its job goes.
      ['time_entries', time, { jobId: job, note: 'Keller' }],
      ['form_records', protocol, { jobId: job }],
      ['form_records', protocolOfGone, { jobId: jobOfGone }],
      // Taken back on the device before it was sent.
      ['attachments', takenBack, { jobId: otherJob, title: 'Nachbar' }],
      ['attachment_versions', itsVersion, { attachmentId: takenBack, fileName: 'nachbar.jpg' }],
    ] as const

    const seen = { note: 'Vossberg, vorher' }
    const server = { note: 'Vossberg, am Server' }

    for (const [entity, record, wanted] of conflicts) {
      await admin.query(
        `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                     wanted, seen, found, device_id, recorded_at)
           values ($1, gen_random_uuid(), $2, $3, 'record_missing', '{name}', $4, $5, $6, 'tablet-a', now())`,
        [
          tenant.id,
          entity,
          record,
          JSON.stringify(wanted),
          JSON.stringify(seen),
          JSON.stringify(server),
        ],
      )
    }

    // A refused deletion as 0.11.0 wrote it, which says nothing of a deletion under the concept.
    await admin.query(
      `insert into sync_conflicts (tenant_id, operation_id, entity, record_id, reason, fields,
                                   wanted, seen, found, device_id, recorded_at)
         values ($1, gen_random_uuid(), 'attachments', $2, 'record_missing', '{}', '{}', '{}', '{}',
                 'tablet-a', '2026-12-01T08:30:00.5+01:00')`,
      [tenant.id, takenBack],
    )

    await runMigrations(ownerDatabaseUrl())

    const deletions = await admin.query(
      `delete from sync_conflicts where wanted ? 'deletedAt' returning record_id, fields, wanted, seen, found`,
    )

    expect(deletions.rows).toEqual([
      {
        record_id: takenBack,
        fields: [],
        wanted: { deletedAt: '2026-12-01T07:30:00.500Z' },
        seen: {},
        found: {},
      },
    ])

    const { rows } = await admin.query<{ record_id: string }>(
      'select record_id, fields, wanted, seen, found from sync_conflicts',
    )
    const inOrder = <Row extends { readonly record_id: string }>(list: readonly Row[]) =>
      list.toSorted((one, two) => one.record_id.localeCompare(two.record_id))
    const stay: readonly string[] = [atSite, other, time, protocol, takenBack, itsVersion]

    expect(inOrder(rows)).toEqual(
      inOrder(
        conflicts.map(([, record, wanted]) => ({
          record_id: record,
          fields: stay.includes(record) ? ['name'] : [],
          wanted: stay.includes(record) ? wanted : {},
          seen: stay.includes(record) ? seen : {},
          found: stay.includes(record) ? server : {},
        })),
      ),
    )
  })
})
