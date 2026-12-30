import { type Identity, permissionsOfRoles, type RoleKey, type TenantId } from '@opengewerk/domain'
import { Pool } from 'pg'

import {
  allowApplicationLogin,
  applyMigrations,
  resetSchema,
  shipRoles,
} from '../database/test-database.js'
import { previewSessionId } from './preview-identity.js'

/**
 * A start of the preview that was refused, with the sentence why. Its own
 * class so that the entry point prints the sentence and not a stack trace
 * above it.
 */
export class PreviewRefused extends Error {}

/**
 * Where the preview keeps its data unless told otherwise: a database of its
 * own in the container the tests use, next to their database and never in it.
 * Start it with `docker compose -f docker/compose.test.yaml up -d`.
 */
export const defaultPreviewDatabaseUrl =
  'postgres://opengewerk:opengewerk@127.0.0.1:5433/opengewerk_preview'

const localHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * The database the preview may use.
 *
 * It empties that database on every start, so the rules are the ones the
 * tests follow, and one more. The name has to end in `_preview`, so that no
 * development database or installation is lost to a stray variable. The
 * database has to be on this machine. And it is read from a variable of its
 * own, `PREVIEW_DATABASE_URL`, and never from `DATABASE_URL`: that one points
 * at a real database in an `.env` more often than not.
 */
export function previewDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const url = new URL(environment['PREVIEW_DATABASE_URL'] ?? defaultPreviewDatabaseUrl)
  const name = url.pathname.replace(/^\//, '')

  if (!localHosts.has(url.hostname)) {
    throw new PreviewRefused(
      `Die Vorschau läuft nur gegen eine Datenbank auf diesem Rechner, nicht gegen "${url.hostname}".`,
    )
  }

  // Letters, digits and underscores only, because the name ends up inside a
  // CREATE DATABASE, where a parameter cannot stand.
  if (!/^[a-z0-9_]+_preview$/.test(name)) {
    throw new PreviewRefused(
      `Die Vorschau leert ihre Datenbank bei jedem Start. Deshalb muss ihr Name aus ` +
        `Kleinbuchstaben, Ziffern und Unterstrichen bestehen und auf "_preview" enden, ` +
        `"${name}" tut das nicht.`,
    )
  }

  return url.toString()
}

/** The preview lets everything through, so it does not start where that would matter. */
export function refuseProduction(environment: NodeJS.ProcessEnv = process.env): void {
  if (environment['NODE_ENV'] === 'production') {
    throw new PreviewRefused(
      'Die Vorschau lässt jede Anfrage ohne Anmeldung durch und startet deshalb nicht mit ' +
        'NODE_ENV=production.',
    )
  }
}

/** The port, 23700 unless `PREVIEW_PORT` says otherwise: where vite's proxy looks. */
export function previewPort(environment: NodeJS.ProcessEnv = process.env): number {
  const port = Number(environment['PREVIEW_PORT'] ?? 23700)

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new PreviewRefused(`PREVIEW_PORT muss eine Portnummer sein, nicht "${String(port)}".`)
  }

  return port
}

/** The version the preview says it runs, from `PREVIEW_VERSION`, or none. */
export function previewVersion(environment: NodeJS.ProcessEnv = process.env): string | null {
  return environment['PREVIEW_VERSION']?.trim() || null
}

/**
 * Makes sure the database exists, then empties and migrates it the way the
 * tests do, and hands back a superuser pool on it.
 *
 * Emptied on every start rather than kept. The interface keeps a local copy
 * per business, and a database that was reset under a copy that was not would
 * leave the copy ahead of the server, with records the server never had. A new
 * business on every start gets a new copy instead.
 */
export async function preparePreviewDatabase(url: string): Promise<Pool> {
  const maintenance = new URL(url)
  maintenance.pathname = '/postgres'

  const name = new URL(url).pathname.replace(/^\//, '')
  const server = new Pool({ connectionString: maintenance.toString(), max: 1 })

  try {
    const { rowCount } = await server.query('select 1 from pg_database where datname = $1', [name])

    if (rowCount === 0) {
      await server.query(`create database "${name}"`)
    }
  } catch (cause) {
    throw new PreviewRefused(
      'Keine Datenbank erreichbar. Gestartet wird sie mit ' +
        '"docker compose -f docker/compose.test.yaml up -d".',
      { cause },
    )
  } finally {
    await server.end()
  }

  const admin = new Pool({ connectionString: url, max: 2 })

  await resetSchema(admin, url)
  await applyMigrations(url)
  await allowApplicationLogin(admin)

  return admin
}

/** The person every request of the preview counts as. */
export const previewUser = {
  id: 'preview',
  name: 'Vorschau',
  email: 'vorschau@opengewerk.invalid',
} as const

/**
 * The colleagues of the preview's person (#290), so that the planning board
 * has more than one row and an appointment can have two people on it. Like
 * the person, they carry no credential of any kind, and nobody can sign in
 * as one of them; they exist because an appointment and a job are given to
 * somebody with an access.
 */
export const previewColleagues = [
  { id: 'preview-britta', name: 'Britta Kohm', role: 'office' },
  { id: 'preview-jonas', name: 'Jonas Brandt', role: 'technician' },
  { id: 'preview-lena', name: 'Lena Hoffmann', role: 'technician' },
  { id: 'preview-max', name: 'Max Becker', role: 'technician' },
  { id: 'preview-moritz', name: 'Moritz Kohm', role: 'owner' },
  // From the firm that keeps the books (#326).
  { id: 'preview-karla', name: 'Karla Reiß', role: 'tax_adviser' },
] as const

/** Owner, so that every screen is reachable, the ones only an owner sees included. */
export const previewRoles: readonly RoleKey[] = ['owner']

/**
 * That person at work in a business, with what the role may do. The rights
 * are what the rows `admitPreviewUser` writes add up to: the shipped roles as
 * the code defines them.
 */
export function previewIdentity(tenantId: TenantId): Identity {
  return {
    userId: previewUser.id,
    tenantId,
    roles: previewRoles,
    rights: [...permissionsOfRoles(previewRoles)],
  }
}

/**
 * Dates the days of leave of the years before this one back to their own
 * year, once the sample data went in (opengewerk#1033): a year of a person
 * counts its eight years from the last time one of its records was written,
 * and through the routes every row is written today, so the year the boards
 * "Datenschutz" draw as due would never be. Past the triggers, so that the
 * moment stays as given and the log of the business shows no change nobody
 * made; nothing else is touched.
 */
export async function dateSampleYears(admin: Pool, tenantId: TenantId): Promise<void> {
  const client = await admin.connect()
  let broken = false

  try {
    await client.query('begin')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `update leave_entitlements
          set updated_at = make_timestamptz(year, 1, 2, 9, 0, 0, 'Europe/Berlin')
        where tenant_id = $1
          and year < extract(year from (now() at time zone 'Europe/Berlin'))::int`,
      [tenantId],
    )
    await client.query('commit')
  } catch (error) {
    // The error of the update is the one to tell; a client whose rollback
    // failed too goes, rather than back to the pool.
    await client.query('rollback').catch(() => {
      broken = true
    })

    throw error
  } finally {
    client.release(broken)
  }
}

/**
 * The business and the person, straight into the tables, the way the tests
 * set up theirs.
 *
 * The user row carries no credential of any kind: no password, no passkey, no
 * second factor behind the flag. Nobody can sign in as it, and the preview
 * mounts no sign in anyway. It exists because a membership has to point at a
 * user, and the membership is what the route that lists the businesses of the
 * person asking reads.
 *
 * It is also the operator of the instance (#188), as the account of a real
 * first run is, so that the area of the instance can be looked at. All of it
 * in one transaction under the reason of a first run, which is what the logs
 * of the business and of the instance then say.
 */
export async function admitPreviewUser(
  admin: Pool,
  tenant: { readonly id: TenantId; readonly name: string },
): Promise<void> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query("select set_config('app.reason', 'instance.setup', true)")
    await client.query('insert into tenants (id, name) values ($1, $2)', [tenant.id, tenant.name])
    await client.query(
      `insert into auth_users (id, name, email, email_verified, two_factor_enabled)
       values ($1, $2, $3, true, true)`,
      [previewUser.id, previewUser.name, previewUser.email],
    )
    // The roles a business starts with, as a first run writes them.
    await shipRoles(client, tenant.id)
    await client.query('insert into memberships (tenant_id, user_id, roles) values ($1, $2, $3)', [
      tenant.id,
      previewUser.id,
      previewRoles,
    ])
    await client.query('insert into instance_operators (user_id) values ($1)', [previewUser.id])
    // The session every request of the preview carries, with the second
    // factor the area of the instance asks of it (#1100). Without the row the
    // area turned the preview away, and none of its screens could be looked
    // at there.
    await client.query(
      `insert into auth_sessions (id, token, user_id, expires_at, second_factor)
       values ($1, $2, $3, now() + interval '10 years', true)`,
      [previewSessionId, `${previewSessionId}-token`, previewUser.id],
    )

    for (const colleague of previewColleagues) {
      await client.query(
        `insert into auth_users (id, name, email, email_verified, two_factor_enabled)
         values ($1, $2, $3, true, false)`,
        [colleague.id, colleague.name, `${colleague.id}@opengewerk.invalid`],
      )
      await client.query(
        'insert into memberships (tenant_id, user_id, roles) values ($1, $2, $3)',
        [tenant.id, colleague.id, [colleague.role]],
      )
    }

    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

/** What the firm looked at and asked (#326): the sample data speaks for nobody but the owner. */
export async function plantInquiry(admin: Pool, tenantId: TenantId): Promise<void> {
  await admin.query(
    `with asking as (select set_config('app.user_id', 'preview-karla', false)),
          about as (select d.id from documents d, asking
                     where d.tenant_id = $1 and d.number is not null and d.kind = 'final_invoice'
                     order by d.document_date desc, d.number desc limit 1),
          seen as (insert into access_log (tenant_id, user_id, method, path, status_code, resource_type, resource_id)
                     select $1, 'preview-karla', 'GET', '/books/documents/' || id || '/pdf', 200, 'books', id from about)
     insert into inquiries (tenant_id, document_id, body)
       select $1, id, 'Gehört die Anfahrt zur Lohnleistung oder zum Material?' from about`,
    [tenantId],
  )
}

/**
 * Puts the invoices of the Mahnwesen of the sample data (#328) back by 34 days,
 * dated and due as if issued a month ago, so that the proposals of the
 * Mahnwesen show them as the boards do. Issued documents never change, so
 * this goes past their triggers, as `dateSampleYears` does; nothing but the
 * preview ever does it.
 */
export async function dateDunningSamples(
  admin: Pool,
  tenantId: TenantId,
  subject: string,
): Promise<void> {
  const client = await admin.connect()
  let broken = false

  try {
    await client.query('begin')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `update documents set document_date = document_date - 34
        where tenant_id = $1 and subject = $2 and status = 'issued'`,
      [tenantId, subject],
    )
    await client.query(
      `update document_snapshots s
          set content = jsonb_set(
                jsonb_set(s.content, '{documentDate}', to_jsonb(d.document_date::text)),
                '{paymentTerm,dueOn}', to_jsonb((d.document_date + 14)::text))
         from documents d
        where d.tenant_id = $1 and d.subject = $2 and d.status = 'issued'
          and s.tenant_id = d.tenant_id and s.document_id = d.id`,
      [tenantId, subject],
    )
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => {
      broken = true
    })

    throw error
  } finally {
    client.release(broken)
  }
}
