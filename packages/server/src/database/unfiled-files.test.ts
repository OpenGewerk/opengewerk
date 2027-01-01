import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { unfiledFileDays } from '@opengewerk/domain'
import {
  Database,
  fileRowFor,
  FileStore,
  newId,
  noFileStorage,
  type SeesEveryRow,
  StoredFileMissingError,
  sweepFiles,
  takeUnfiledFiles,
} from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { waitingFor } from '../api/test-hold.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from './test-database.js'

// A file is stored first and named by a record after that, and it goes once
// nobody has stored it for thirty days and nothing names it (opengewerk#1388).
// What names one is a key onto `files` or a value `file_named_by_a_value`
// finds; `file-values.test.ts` places the values, this one the keys.

type TenantId = ReturnType<typeof newId<'tenant'>>

let admin: Pool
let database: Database
let tenant: TenantId

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

/** A file of the tenant, its row so many days old, stored by the people named, each as long ago. */
async function stored(
  text: string,
  days: number,
  by: Readonly<Record<string, number>> = {},
  of: TenantId = tenant,
): Promise<string> {
  const sha256 = hashOf(text)

  await admin.query(
    `insert into files (tenant_id, sha256, size_bytes, media_type, created_at)
     values ($1, $2, 3, 'image/png', now() - $3 * interval '1 day')`,
    [of, sha256, days],
  )

  for (const [person, ago] of Object.entries(by)) {
    await admin.query(
      `insert into file_uploads (tenant_id, sha256, user_id, created_at, updated_at)
       values ($1, $2, $3, now() - $4 * interval '1 day', now() - $5 * interval '1 day')`,
      [of, sha256, person, days, ago],
    )
  }

  return sha256
}

/** The files the tenant still has. */
async function kept(of: TenantId = tenant): Promise<readonly string[]> {
  const { rows } = await admin.query<{ sha256: string }>(
    'select sha256 from files where tenant_id = $1',
    [of],
  )

  return rows.map((row) => row.sha256)
}

async function newTenant(name: string): Promise<TenantId> {
  const id = newId<'tenant'>()

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])

  return id
}

/** Asks the function for these files, past the run that finds them. */
async function take(client: Pool | PoolClient, of: TenantId, hashes: readonly string[]) {
  const { rows } = await client.query<{ gone: number }>(
    'select take_unfiled_files($1, $2) as gone',
    [of, hashes],
  )

  return rows[0]?.gone
}

/** Runs in a transaction of the tenant, as the run does. */
async function inTenant<Result>(
  of: TenantId,
  work: (client: PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query("select set_config('app.tenant_id', $1, true)", [of])

    const result = await work(client)

    await client.query('commit')

    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())
})

beforeEach(async () => {
  tenant = await newTenant('Elektro Nord GmbH')
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

describe('a file nobody filed (#1388)', () => {
  it('goes after thirty days, and not before', async () => {
    const old = await stored('alt', unfiledFileDays + 1, { anna: unfiledFileDays + 1 })
    const young = await stored('jung', unfiledFileDays - 1, { anna: unfiledFileDays - 1 })

    // Who stored a file does not name it, also for whoever sees those rows.
    const { rows: found } = await admin.query<{ sha256: string }>(
      "select unfiled_files(now(), '', 1000) as sha256",
    )

    expect(found.map((row) => row.sha256)).toEqual(expect.arrayContaining([old, young]))

    expect(await takeUnfiledFiles(database)).toBe(1)
    expect(await kept()).toEqual([young])

    // The function holds the time by itself, whoever asks it.
    expect(await inTenant(tenant, (client) => take(client, tenant, [old, young]))).toBe(0)
    expect(await kept()).toEqual([young])

    // Who stored it went with it, and the log says that it went and why.
    const { rows: uploads } = await admin.query(
      'select 1 from file_uploads where tenant_id = $1 and sha256 = $2',
      [tenant, old],
    )
    const { rows: entries } = await admin.query(
      `select distinct user_id, reason from audit_entries
        where tenant_id = $1 and table_name = 'files' and operation = 'delete'`,
      [tenant],
    )

    expect(uploads).toEqual([])
    expect(entries).toEqual([{ user_id: null, reason: 'unfiled' }])
  })

  it('goes also when nobody is written down for it, one sent from outside', async () => {
    await stored('von außen', unfiledFileDays + 1)

    expect(await takeUnfiledFiles(database)).toBe(1)
    expect(await kept()).toEqual([])
  })

  it('stays when another person stored the same bytes later', async () => {
    const file = await stored('zweimal', unfiledFileDays * 2, {
      anna: unfiledFileDays * 2,
      ben: unfiledFileDays - 1,
    })

    expect(await takeUnfiledFiles(database)).toBe(0)
    expect(await kept()).toEqual([file])
  })

  it('stays when the same person stores it again, and nothing else of the row changes', async () => {
    const file = await stored('noch einmal', unfiledFileDays * 2, { anna: unfiledFileDays * 2 })

    await database.forTenant({ tenantId: tenant, userId: 'anna' }, (tx) =>
      fileRowFor(tx, tenant, { sha256: file, sizeBytes: 3 }, 'image/png'),
    )

    expect(await takeUnfiledFiles(database)).toBe(0)

    const { rows } = await admin.query(
      `select user_id, created_at < now() - interval '1 day' as first_kept,
              updated_at > now() - interval '1 hour' as last_moved
         from file_uploads where tenant_id = $1`,
      [tenant],
    )

    expect(rows).toEqual([{ user_id: 'anna', first_kept: true, last_moved: true }])
  })

  it('has the time it was stored from the database, and from nobody else', async () => {
    const old = await stored('alt', unfiledFileDays + 1, { anna: unfiledFileDays - 1 })
    const other = await stored('daneben', 1)
    const asAnna = (statement: ReturnType<typeof sql>) =>
      database
        .forTenant({ tenantId: tenant, userId: 'anna' }, (tx) => tx.execute(statement))
        .then(
          () => 'done',
          (error: unknown) => String((error as { cause?: unknown }).cause ?? error),
        )

    for (const time of [sql`now() - interval '31 days'`, sql`now() + interval '1 year'`]) {
      expect(await asAnna(sql`update file_uploads set updated_at = ${time}`)).toMatch(
        /row-level security/,
      )
      expect(
        await asAnna(sql`insert into file_uploads (tenant_id, sha256, user_id, updated_at)
          values (${tenant}, ${other}, 'anna', ${time})`),
      ).toMatch(/row-level security/)
    }

    expect(await takeUnfiledFiles(database)).toBe(0)
    expect([...(await kept())].sort()).toEqual([old, other].sort())
    expect(await asAnna(sql`update file_uploads set updated_at = now()`)).toBe('done')
  })

  it('stays when a value names it', async () => {
    const file = await stored('preisliste', unfiledFileDays + 1)
    const { rows } = await admin.query<{ id: string }>(
      "insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id",
      [tenant],
    )

    await admin.query(
      `insert into article_imports (tenant_id, supplier_id, files, valid_from)
       values ($1, $2, $3, '2026-10-01')`,
      [tenant, rows[0]?.id, JSON.stringify([{ name: 'preise.001', sha256: file, bytes: 3 }])],
    )

    expect(await takeUnfiledFiles(database)).toBe(0)
    expect(await kept()).toEqual([file])
  })

  it('stays as long as a conflict of the sync that names it is open, its preview as well (#1520)', async () => {
    const photo = await stored('foto', 40, { anna: 40 })
    const preview = await stored('vorschau', 40, { anna: 40 })
    const written = await stored('im text', 40, { anna: 40 })
    const decided = await stored('entschieden', 40, { anna: 40 })
    const elsewhere = await stored('anderer betrieb', 40, { anna: 40 })

    await conflictAbout({ sha256: photo, previewSha256: preview })
    // A value of JSON travels as its text.
    await conflictAbout({ values: JSON.stringify({ photo: { sha256: written } }) })
    await conflictAbout({ sha256: decided, previewSha256: null }, { resolved: true })
    await conflictAbout({ sha256: elsewhere }, { of: await newTenant('Elektro West GmbH') })

    expect(await takeUnfiledFiles(database)).toBe(2)
    expect((await kept()).toSorted()).toEqual([photo, preview, written].toSorted())

    await admin.query('update sync_conflicts set resolved_at = now() where tenant_id = $1', [
      tenant,
    ])
    expect(await takeUnfiledFiles(database)).toBe(3)
    expect(await kept()).toEqual([])
  })

  // Only the same person at the same device can decide it: with a lost phone
  // nobody ever does.
  it('goes half a year after the conflict came, by the clock of the server, also undecided (#1520)', async () => {
    const waiting = await stored('wartet', 200, { anna: 200 })
    const forgotten = await stored('vergessen', 200, { anna: 200 })

    await conflictAbout({ sha256: waiting }, { days: 179 })
    await conflictAbout({ sha256: forgotten }, { days: 181 })

    expect(await takeUnfiledFiles(database)).toBe(1)
    expect(await kept()).toEqual([waiting])
  })

  it('is not even looked at where the application first opens the rows its own policies close (#1521)', async () => {
    const filed = await stored('abgelegt', 40, { anna: 40 })

    await naming(filed)
    // Like the areas of an application: closed to whoever does not say which.
    await admin.query(
      `create policy "probe_within" on bank_statements as restrictive for select to opengewerk_app
         using (current_setting('app.probe_within', true) = 'on')`,
    )

    const lookedAt = async (seesEveryRow?: SeesEveryRow) => {
      const asked = vi.spyOn(database, 'forTenant')

      try {
        await sweepFiles(database, noFileStorage, seesEveryRow)

        const answers = (await Promise.all(
          asked.mock.results.map((result) => result.value as unknown),
        )) as readonly { readonly hashes: readonly string[] }[]

        // The tests before this one left files of other businesses there.
        return answers.flatMap((answer) => answer.hashes).filter((hash) => hash === filed)
      } finally {
        asked.mockRestore()
      }
    }

    try {
      expect(await lookedAt()).toEqual([filed])
      expect(
        await lookedAt((tx) => tx.execute(sql`select set_config('app.probe_within', 'on', true)`)),
      ).toEqual([])
    } finally {
      await admin.query('drop policy "probe_within" on bank_statements')
    }

    expect(await kept()).toEqual([filed])
  })

  it('stays when a key names it, by its hash or by its id, and is not even looked at', async () => {
    const statement = await stored('auszug', unfiledFileDays + 1)
    const logo = await stored('logo', unfiledFileDays + 1)

    await admin.query(
      `insert into letterheads (tenant_id, company_name, logo_file_id)
       select tenant_id, 'Elektro Nord GmbH', id from files where tenant_id = $1 and sha256 = $2`,
      [tenant, logo],
    )
    await naming(statement)

    expect(await takeUnfiledFiles(database)).toBe(0)
    expect((await kept()).toSorted()).toEqual([statement, logo].toSorted())

    const found = await database.forTenant({ tenantId: tenant }, (tx) =>
      tx.execute("select unfiled_files(now(), '', 10)"),
    )

    expect(found.rows).toEqual([])

    // And the key refuses it to whoever asks without having looked.
    expect(await inTenant(tenant, (client) => take(client, tenant, [statement, logo]))).toBe(0)
    expect(await kept()).toHaveLength(2)
  })

  it('stays with another business that filed the same bytes', async () => {
    const other = await newTenant('Elektro Süd GmbH')
    const file = await stored('gleich', unfiledFileDays + 1)

    await stored('gleich', unfiledFileDays + 1, {}, other)
    await naming(file, other)

    expect(await takeUnfiledFiles(database)).toBe(1)
    expect(await kept()).toEqual([])
    expect(await kept(other)).toEqual([file])
  })

  it('is taken only by a transaction of its own business', async () => {
    const other = await newTenant('Elektro Süd GmbH')
    const file = await stored('fremd', unfiledFileDays + 1)

    await expect(inTenant(other, (client) => take(client, tenant, [file]))).rejects.toThrow(
      'Gesperrt wird nur für den Mandanten der Transaktion.',
    )
    expect(await kept()).toEqual([file])
  })

  it('is found behind files that stay, part by part', async () => {
    for (let number = 0; number < 7; number += 1) {
      await stored(`teil ${String(number)}`, unfiledFileDays * 2, {
        anna: number % 2 === 0 ? unfiledFileDays * 2 : 1,
      })
    }

    await takeUnfiledFiles(database, new Date(), 2)

    expect((await kept()).toSorted()).toEqual(['teil 1', 'teil 3', 'teil 5'].map(hashOf).toSorted())
  })

  it('goes in the other businesses when the run fails in one, and the failure is said', async () => {
    const other = await newTenant('Elektro Süd GmbH')

    await stored('hier', unfiledFileDays + 1)
    await stored('dort', unfiledFileDays + 1, {}, other)

    for (const failing of [tenant, other]) {
      const broken = {
        forInstance: database.forInstance.bind(database),
        forTenant: (actor: { tenantId: string }, work: never) =>
          actor.tenantId === failing
            ? Promise.reject(new Error('Der Betrieb antwortet nicht.'))
            : database.forTenant(actor as never, work),
      } as unknown as Database

      await expect(takeUnfiledFiles(broken)).rejects.toThrow('Der Betrieb antwortet nicht.')
      expect(await kept(failing === tenant ? other : tenant)).toEqual([])
    }
  })

  it('stays when somebody stores it again just before it would go', async () => {
    const file = await stored('gerade noch', unfiledFileDays + 1, { anna: unfiledFileDays + 1 })
    const storing = await admin.connect()
    const taking = await admin.connect()

    try {
      // Somebody is storing it on the way every route takes, and is not done yet.
      await storing.query('begin')
      await storing.query(
        "select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'anna', true)",
        [tenant],
      )
      await fileRowFor(drizzle(storing), tenant, { sha256: file, sizeBytes: 3 }, 'image/png')

      await taking.query('begin')
      await taking.query("select set_config('app.tenant_id', $1, true)", [tenant])

      const asking = take(taking, tenant, [file])

      await waitingFor(admin, storing, asking)
      await storing.query('commit')

      expect(await asking).toBe(0)
      await taking.query('commit')
      expect(await kept()).toEqual([file])
    } finally {
      await storing.query('rollback').catch(() => undefined)
      await taking.query('rollback').catch(() => undefined)
      storing.release()
      taking.release()
    }
  })

  it('has a row again for whoever stores it while it goes', async () => {
    const file = await stored('gerade weg', unfiledFileDays + 1, { anna: unfiledFileDays + 1 })
    const taking = await admin.connect()

    try {
      await taking.query('begin')
      await taking.query("select set_config('app.tenant_id', $1, true)", [tenant])
      expect(await take(taking, tenant, [file])).toBe(1)

      const storing = database.forTenant({ tenantId: tenant, userId: 'anna' }, (tx) =>
        fileRowFor(tx, tenant, { sha256: file, sizeBytes: 3 }, 'image/png'),
      )

      await waitingFor(admin, taking, storing)
      await taking.query('commit')
      await storing

      const { rows } = await admin.query('select user_id from file_uploads where tenant_id = $1', [
        tenant,
      ])

      expect(await kept()).toEqual([file])
      expect(rows).toEqual([{ user_id: 'anna' }])
    } finally {
      await taking.query('rollback').catch(() => undefined)
      taking.release()
    }
  })

  it('leaves the store with its row, in the same pass', async () => {
    const root = mkdtempSync(join(tmpdir(), 'unfiled-files-'))

    try {
      const store = new FileStore(root)
      const { sha256 } = await store.put(new TextEncoder().encode('Foto ohne Auftrag'))
      const then = new Date(Date.now() - (unfiledFileDays + 1) * 24 * 60 * 60 * 1000)

      utimesSync(join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256), then, then)
      await stored('Foto ohne Auftrag', unfiledFileDays + 1)
      await sweepFiles(database, store)

      await expect(store.get(sha256)).rejects.toThrow(StoredFileMissingError)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the run over rows and bytes', () => {
  it('goes through the bytes after the rows failed, and says what failed in both', async () => {
    // Whatever is asked of this database fails, and so does the store.
    const broken = new Proxy({} as Database, {
      get: () => () => Promise.reject(new Error('the rows')),
    })
    const store = { sweep: () => Promise.reject(new Error('the bytes')) } as unknown as FileStore
    const failed = await sweepFiles(broken, store).then(
      () => null,
      (error: unknown) => error,
    )

    expect((failed as AggregateError).errors.map(String)).toEqual([
      'Error: the rows',
      'Error: the bytes',
    ])
  })
})

describe('the columns that name a file', () => {
  it('each hold it by a key that refuses its deletion, who stored it aside', async () => {
    const { rows } = await admin.query<{ name: string; refuses: boolean }>(
      `select conrelid::regclass::text || '.' || conname as name,
              confdeltype in ('a', 'r') as refuses
         from pg_constraint where contype = 'f' and confrelid = 'public.files'::regclass
        order by 1`,
    )

    expect(rows.filter((row) => !row.refuses).map((row) => row.name)).toEqual([
      'file_uploads.file_uploads_file_in_tenant',
    ])
  })

  // A hash or an id of a file in a column of its own, with no key onto
  // `files`, would name a file the run takes. A new one stops this test.
  it('have a key onto the files, every one of them', async () => {
    const { rows } = await admin.query<{ name: string }>(
      `select c.table_name || '.' || c.column_name as name
         from information_schema.columns c
         join information_schema.tables t using (table_schema, table_name)
        where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.table_name <> 'files'
          and c.column_name ~ '(sha256|sha256s|file_id|file_ids|files)$' and c.data_type <> 'jsonb'
          and not exists (
            select 1 from pg_constraint k
              join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
             where k.contype = 'f' and k.confrelid = 'public.files'::regclass
               and k.conrelid = format('public.%I', c.table_name)::regclass
               and a.attname = c.column_name)
        order by 1`,
    )

    expect(rows).toEqual([])
  })
})

/** A version of a file a device wanted to write, and the server handed back. */
async function conflictAbout(
  wanted: Readonly<Record<string, string | null>>,
  {
    of = tenant,
    resolved = false,
    days = 0,
  }: { readonly of?: TenantId; readonly resolved?: boolean; readonly days?: number } = {},
): Promise<void> {
  await admin.query(
    `insert into sync_conflicts
       (tenant_id, operation_id, entity, record_id, reason, fields, wanted, seen, found, device_id,
        recorded_at, resolved_at, created_at)
     values ($1, $2, 'attachment_versions', $3, 'record_missing', array['attachmentId'], $4, '{}', '{}',
             'tablet-a', now(), $5, now() - make_interval(days => $6))`,
    [of, newId(), newId(), JSON.stringify(wanted), resolved ? new Date() : null, days],
  )
}

/** A bank statement that came from the file, the shortest record that names one by its hash. */
async function naming(sha256: string, of: TenantId = tenant): Promise<void> {
  await admin.query(
    "insert into bank_statements (tenant_id, file_sha256, file_name, made_on) values ($1, $2, 'auszug.xml', current_date)",
    [of, sha256],
  )
}
