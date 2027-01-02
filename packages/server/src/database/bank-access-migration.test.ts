import { newId } from '@opengewerk/platform-server'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { readMigrationIndex, runMigrations } from './migrations.js'
import { connect, ownerDatabaseUrl, resetSchema, rollbackTo } from './test-database.js'

/** 0223 (#1461) and its rollback, with an access, its PIN and what was fetched already. */

const rollback = rollbackTo('0223_bank_access.sql')
const tenant = newId<'tenant'>()

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  // As an installation does it: the migrations as the owner of the tables, a rollback as the superuser.
  await runMigrations(ownerDatabaseUrl())
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Elektro Nord GmbH'])
})

afterAll(async () => {
  await admin.end()
})

/** Runs in a transaction that is thrown away. */
async function trying(work: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await work(client)
  } finally {
    await client.query('rollback')
    client.release()
  }
}

const listed = async (client: PoolClient, question: string): Promise<string[]> =>
  (await client.query<{ name: string }>(question)).rows.map((row) => row.name)

const purposes = `select unnest(enum_range(null::secret_purpose))::text as name`
const bankTables = `select tablename as name from pg_tables
  where schemaname = 'public' and tablename like 'bank\\_%' order by 1`

const access = `insert into bank_accesses (tenant_id, bank_name, iban, url, bank_code, login, start_day)
  values ($1, 'Übungsbank', 'DE02120300000000202051', 'https://fints.bank.example/', '12030000', 'probe', '2026-12-15')`

describe('the rollback of the access to the bank', () => {
  it('takes the access and its PIN, and leaves the other secrets and what was fetched', async () => {
    await trying(async (client) => {
      await client.query(access, [tenant])

      for (const purpose of ['smtp_password', 'site_access', 'imap_password', 'bank_pin']) {
        await client.query(
          'insert into secrets (tenant_id, purpose, sealed) values ($1, $2::secret_purpose, $3)',
          [tenant, purpose, `sealed ${purpose}`],
        )
      }

      await client.query(
        `with file as (insert into files (tenant_id, sha256, size_bytes, media_type)
                         values ($1, repeat('a', 64), 1, 'application/xml') returning sha256)
         insert into bank_statements (tenant_id, file_sha256, file_name) select $1, sha256, 'Abruf.xml' from file`,
        [tenant],
      )
      await client.query(rollback)

      expect(await listed(client, bankTables)).toEqual([
        'bank_accounts',
        'bank_links',
        'bank_rules',
        'bank_statements',
        'bank_transactions',
      ])
      expect(await listed(client, purposes)).toEqual([
        'smtp_password',
        'site_access',
        'imap_password',
      ])
      expect(await listed(client, 'select purpose::text as name from secrets order by 1')).toEqual([
        'imap_password',
        'site_access',
        'smtp_password',
      ])
      expect(await listed(client, 'select file_name as name from bank_statements')).toEqual([
        'Abruf.xml',
      ])
    })
  })

  it('can be followed by the next update, which runs as the owner of the tables', async () => {
    const first = readMigrationIndex().find(({ tag }) => tag === '0223_bank_access')

    // As docs/entwicklung.md says it: what was done and that it was, both or neither.
    await admin.query(
      `begin; ${rollback};
       delete from drizzle.__drizzle_migrations where created_at >= ${String(first?.when)};
       commit;`,
    )
    await runMigrations(ownerDatabaseUrl())

    await trying(async (client) => {
      expect(await listed(client, purposes)).toEqual([
        'smtp_password',
        'site_access',
        'imap_password',
        'bank_pin',
      ])
      expect(await listed(client, bankTables)).toContain('bank_accesses')
      expect(
        await listed(
          client,
          `select relname as name from pg_class where relname = 'bank_accesses' and relrowsecurity and relforcerowsecurity`,
        ),
      ).toEqual(['bank_accesses'])
    })
  })
})

describe('the access to the bank', () => {
  it('is one for each business', async () => {
    await trying(async (client) => {
      await client.query(access, [tenant])
      await expect(client.query(access, [tenant])).rejects.toThrow(/bank_accesses_one_per_business/)
    })
  })

  it('keeps no other word about a failure than those it knows', async () => {
    await trying(async (client) => {
      await client.query(access, [tenant])
      await expect(
        client.query("update bank_accesses set last_failure = 'PIN 4711 falsch'"),
      ).rejects.toThrow(/bank_accesses_failure_known/)
    })
  })

  it('knows both ends of the days that are missing or none, and in their order', async () => {
    for (const [from, until] of [
      ['2026-01-01', null],
      [null, '2026-01-01'],
      ['2026-01-02', '2026-01-01'],
    ]) {
      await trying(async (client) => {
        await client.query(access, [tenant])
        await expect(
          client.query('update bank_accesses set missing_from = $1, missing_until = $2', [
            from,
            until,
          ]),
        ).rejects.toThrow(/bank_accesses_missing_days/)
      })
    }
  })

  it('counts no more unclear tries than two, and none to begin with', async () => {
    await trying(async (client) => {
      await client.query(access, [tenant])
      expect((await client.query('select unclear_tries as tries from bank_accesses')).rows).toEqual(
        [{ tries: 0 }],
      )
      await client.query('update bank_accesses set unclear_tries = 2')
      await client.query('savepoint two')

      for (const tries of [-1, 3]) {
        await expect(
          client.query(`update bank_accesses set unclear_tries = ${String(tries)}`),
        ).rejects.toThrow(/bank_accesses_tries_counted/)
        await client.query('rollback to savepoint two')
      }
    })
  })

  it('may be written by the application and not deleted', async () => {
    expect(
      await admin
        .query<{ name: string }>(
          `select privilege_type as name from information_schema.role_table_grants
            where table_name = 'bank_accesses' and grantee = 'opengewerk_app' order by 1`,
        )
        .then(({ rows }) => rows.map((row) => row.name)),
    ).toEqual(['INSERT', 'SELECT', 'UPDATE'])
  })
})
