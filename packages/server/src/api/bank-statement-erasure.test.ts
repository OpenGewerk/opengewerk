import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { type AuditPage, berlinClock, type IsoDate, type TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { inTheMorningOf } from '../deadlines/test-clock.js'
import { dueStatements } from '../privacy/bank-statement-erasure.js'
import { leadersOnly } from '../privacy/erasure.js'
import { ApiModule } from './api.module.js'
import { testIdentities as identities } from './test-identity.js'

/**
 * The bank statements under the deletion concept (#1331): proposed eight
 * years after the end of the year the bank made them in, and gone with
 * their file, their transactions and every value of them in the change log.
 * What was booked stays in the books.
 */

const north = newId<'tenant'>() as TenantId
const person = (userId: string, ...roles: string[]) =>
  JSON.stringify({ userId, tenantId: north, roles })
const owner = person('lena', 'owner')
const office = person('bruno', 'office')
/** Reads the journal and the settings, and leads nothing. */
const bookkeeping = person('bruno', 'bookkeeping')
const today = berlinClock(new Date()).day
/** The last year whose papers may go today, and the one after it. */
const oldYear = String(Number(today.slice(0, 4)) - 9)
const nextYear = String(Number(today.slice(0, 4)) - 8)

let admin: Pool
let database: Database
let app: INestApplication

const http = () => request(app.getHttpServer())
const erase = (ids: readonly string[], who = owner) =>
  http().post('/privacy/erasures').set('x-test-identity', who).send({ kind: 'bank_statement', ids })
const pass = () => runDeadlinesOf({ database }, north, inTheMorningOf(today))
const count = async (query: string, values: readonly unknown[] = []) =>
  (await admin.query(query, [...values])).rowCount ?? 0

async function proposed(who = owner) {
  const { body } = await http().get('/privacy').set('x-test-identity', who).expect(200)

  return (
    (body as { due: { kind: string; recordId: string; detail: string; dueOn: string }[] | null })
      .due ?? []
  )
    .filter((each) => each.kind === 'bank_statement')
    .map(({ recordId, detail, dueOn }) => ({ recordId, detail, dueOn }))
}

/** A statement with a transaction on each of the days, the first of them booked by hand. */
async function statement(account: string, days: readonly string[], madeOn = days.at(-1) ?? today) {
  const [id, entry] = [newId<'bank-statement'>(), newId<'journal-entry'>()]
  const file = id.replaceAll('-', '').padEnd(64, 'a')
  const transactions = days.map(() => newId<'bank-transaction'>())

  await admin.query(
    `begin; set local app.user_id = 'lena'; set local session_replication_role = replica;
     insert into journal_entries (id, tenant_id, year, number, kind, booked_on, document_date, text, chart, created_by, posted_at)
       values ('${entry}', '${north}', ${(days[0] ?? today).slice(0, 4)}, (select coalesce(max(number), 0) + 1 from journal_entries), 'manual', '${days[0] ?? today}', '${days[0] ?? today}', 'Miete', 'skr03', 'lena', now());
     insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
       values ('${north}', '${entry}', 1, '4210', 'debit', 50000), ('${north}', '${entry}', 2, '1200', 'credit', 50000);
     commit;
     begin; set local app.user_id = 'lena';
     insert into files (tenant_id, sha256, size_bytes, media_type) values ('${north}', '${file}', 10, 'application/xml');
     insert into bank_statements (id, tenant_id, file_sha256, file_name, made_on) values ('${id}', '${north}', '${file}', 'auszug-${id}.xml', '${madeOn}');
     ${transactions
       .map(
         (transaction, index) =>
           `insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, partner_iban, purpose)
              values ('${transaction}', '${north}', '${account}', '${id}', '${transaction}', '${days[index] ?? ''}', -50000, 'Vera Vermieterin', 'DE89370400440532013000', 'Miete ${days[index] ?? ''}');`,
       )
       .join('\n')}
     insert into bank_links (tenant_id, transaction_id, amount_cents, made, journal_entry_id)
       values ('${north}', '${transactions[0] ?? ''}', -50000, true, '${entry}');
     commit;`,
  )

  return { id, file, entry, transactions }
}

let account: string

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north, 'Elektro Nord GmbH'])
  await admin.query(
    `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor) values
       ($1, 'owner', 'Inhaber', '{}', true, false), ($1, 'office', 'Büro', '{}', false, false)`,
    [north],
  )
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('lena', 'Lena Leitung', 'lena@example.de'), ('bruno', 'Bruno Büro', 'bruno@example.de')`,
  )
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, 'lena', '{owner}'), ($1, 'bruno', '{office}')",
    [north],
  )
})

beforeEach(async () => {
  account = newId<'bank-account'>()
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from bank_links; delete from bank_transactions; delete from bank_statements; delete from bank_accounts;
     delete from deadlines; delete from erasures; delete from erasure_automations; delete from files;
     commit;`,
  )
  await admin.query(
    "insert into bank_accounts (id, tenant_id, iban, name) values ($1, $2, 'DE02120300000000202051', 'Girokonto')",
    [account, north],
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a bank statement', () => {
  it('is proposed once the years after the year the bank made it in are over', async () => {
    const old = await statement(account, [`${oldYear}-11-02`, `${oldYear}-12-30`])

    // Over December and made in January: a voucher of the later year.
    await statement(account, [`${oldYear}-12-30`], `${nextYear}-01-02`)
    await pass()
    expect(await proposed()).toEqual([
      {
        recordId: old.id,
        detail: `Kontoauszug vom 30.12.${oldYear}`,
        dueOn: `${today.slice(0, 4)}-01-01`,
      },
    ])
    // Wages stand on it: not for an office that does not read the journal.
    expect(await proposed(office)).toEqual([])
  })

  it('may go on the first of January and not the day before', async () => {
    const old = await statement(account, ['2017-12-29'], '2017-12-30')
    const dueOn = (day: string) =>
      database.forTenant({ tenantId: north, userId: 'lena' }, async (tx) =>
        (await dueStatements(tx, day as IsoDate)).map((each) => each.statementId),
      )

    expect(await dueOn('2025-12-31')).toEqual([])
    expect(await dueOn('2026-01-01')).toEqual([old.id])
  })

  it('goes with its file, its transactions and what the log holds of them, and not from the books', async () => {
    const old = await statement(account, [`${oldYear}-11-02`, `${oldYear}-12-30`])
    const young = await statement(account, [`${nextYear}-03-01`])

    const links = (
      await admin.query<{ id: string }>(
        'select id from bank_links where transaction_id = any($1::uuid[])',
        [old.transactions],
      )
    ).rows.map((row) => row.id)

    const booked = async () =>
      (
        await admin.query(
          `select to_jsonb(e) as entry, (select jsonb_agg(to_jsonb(l) order by l.position) from journal_lines l where l.entry_id = e.id) as lines
             from journal_entries e where e.id = $1`,
          [old.entry],
        )
      ).rows
    const before = await booked()

    expect(before).toMatchObject([{ lines: [{ account: '4210' }, { account: '1200' }] }])
    await pass()
    await erase([old.id]).expect(201)
    expect(await count('select 1 from bank_statements')).toBe(1)
    expect(await count('select 1 from bank_transactions')).toBe(1)
    expect(await count('select 1 from bank_links')).toBe(1)
    expect(
      (await admin.query<{ sha256: string }>('select sha256 from files')).rows.map(
        (row) => row.sha256,
      ),
    ).toEqual([young.file])
    expect(await booked()).toEqual(before)

    // No value of the statement is left, and its transactions never had an entry of their own.
    // What it was booked as keeps amount and keys, as the books do, and says once that it came.
    const { rows } = await admin.query<{
      table_name: string
      entries: number
      open: number
      gone: number
    }>(
      `select a.table_name, count(*)::int as entries,
              count(*) filter (where a.old_value is not null or a.new_value is not null)::int as open,
              count(*) filter (where a.operation = 'delete')::int as gone
         from audit_entries a
        where a.record_id = any($1::uuid[])
        group by a.table_name order by a.table_name`,
      [[old.id, ...old.transactions, ...links]],
    )

    expect(
      rows.map((row) => [row.table_name, row.entries > 0, row.open > 0, row.gone > 0]),
    ).toEqual([
      ['bank_links', true, true, false],
      ['bank_statements', true, false, true],
    ])
    expect(
      (await admin.query<{ label: string }>('select label from erasures')).rows.map(
        (row) => row.label,
      ),
    ).toEqual([`Kontoauszug vom 30.12.${oldYear}`])
  })

  it('takes the values of a transaction the log knows by itself, as those from before 0213', async () => {
    const old = await statement(account, [`${oldYear}-11-02`])

    // Written into a statement that is there already: an entry for each value.
    const later = newId<'bank-transaction'>()

    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into bank_transactions (id, tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, purpose)
         values ('${later}', '${north}', '${account}', '${old.id}', 'later', '${oldYear}-11-03', 100, 'Vera Vermieterin', 'Miete');
       update bank_transactions set ignored = true where id = '${old.transactions[0] ?? ''}';
       commit;`,
    )

    const open = () =>
      count(
        `select 1 from audit_entries where record_id = any('{${[later, ...old.transactions].join(',')}}'::uuid[])
          and (old_value is not null or new_value is not null)`,
      )

    expect(await open()).toBeGreaterThan(5)
    await pass()
    await erase([old.id]).expect(201)
    expect(await open()).toBe(0)
  })

  it('says in the change log which transaction somebody left without a booking', async () => {
    const old = await statement(account, [`${oldYear}-11-02`])
    const [transaction = ''] = old.transactions
    const titles = async () => {
      const { body } = await http()
        .get('/audit/changes?table=bank_transactions')
        .set('x-test-identity', owner)
        .expect(200)

      return (body as AuditPage).titles[transaction]
    }

    await admin.query(
      `begin; set local app.user_id = 'lena'; select set_config('app.tenant_id', '${north}', true);
       update bank_transactions set ignored = true where id = '${transaction}'; commit;`,
    )
    // Its own entry says only that, and the name comes from the row.
    expect(await titles()).toMatchObject({ field: 'booked_on', title: `${oldYear}-11-02` })

    await pass()
    await erase([old.id]).expect(201)
    expect((await titles())?.title ?? null).toBeNull()
  })

  it('keeps an entry of a link somebody loosens by hand', async () => {
    const young = await statement(account, [`${nextYear}-03-01`])
    const loosened = () =>
      count("select 1 from audit_entries where table_name = 'bank_links' and operation = 'delete'")
    const before = await loosened()

    await database.forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
      tx.execute(
        sql`delete from bank_links where transaction_id = ${young.transactions[0] ?? ''}::uuid`,
      ),
    )
    expect((await loosened()) - before).toBeGreaterThan(2)
  })

  it('goes once when two confirm it at the same moment, and the later one is told', async () => {
    const old = await statement(account, [`${oldYear}-11-02`])

    await pass()

    const answers = await Promise.all([erase([old.id]), erase([old.id])])
    const refused = answers.find((answer) => answer.status !== 201)

    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409])
    expect((refused?.body as { message?: string }).message).toMatch(
      /gerade schon gelöscht worden|nicht mehr da/,
    )
    expect(await count('select 1 from erasures')).toBe(1)
  })

  it('holds the business up no longer for a year of transactions than for a few', async () => {
    const old = await statement(account, [`${oldYear}-11-02`])

    await admin.query(
      `begin; set local app.user_id = 'lena'; set local session_replication_role = replica;
       insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, partner_name, purpose)
         select '${north}', '${account}', '${old.id}', 'n' || n, '${oldYear}-11-02', n, 'Vera Vermieterin', 'Miete ' || n
           from generate_series(1, 7500) n;
       commit;`,
    )
    await pass()

    const before = await count('select 1 from audit_entries')

    await erase([old.id]).expect(201)
    expect(await count('select 1 from bank_transactions')).toBe(0)
    // One value after the other of each, this were 90,000 entries.
    expect((await count('select 1 from audit_entries')) - before).toBeLessThan(1_000)
  })

  it('stays where it is not due, and where somebody does not lead the business', async () => {
    const [old, young] = [
      await statement(account, [`${oldYear}-11-02`]),
      await statement(account, [`${nextYear}-03-01`]),
    ]

    await pass()
    await erase([old.id, young.id]).expect(409)
    await erase([old.id], office).expect(403)
    // Bookkeeping may see it, so that only who leads the business stands in the way.
    const { body } = await erase([old.id], bookkeeping).expect(403)
    expect(body).toMatchObject({ message: leadersOnly })
    expect(await count('select 1 from bank_statements')).toBe(2)
  })

  it('goes by itself where the business set it to', async () => {
    await statement(account, [`${oldYear}-11-02`])
    await admin.query(
      `begin; set local app.user_id = 'lena';
       insert into erasure_automations (tenant_id, kind, created_by) values ('${north}', 'bank_statement', 'lena');
       commit;`,
    )
    await pass()

    for (const table of ['bank_links', 'bank_transactions', 'bank_statements', 'files']) {
      expect([table, await count(`select 1 from ${table}`)]).toEqual([table, 0])
    }

    expect(await count('select 1 from erasures where automatic')).toBe(1)
  })

  it('is deleted no other way', async () => {
    const old = await statement(account, [`${oldYear}-11-02`])

    for (const table of ['bank_statements', 'bank_transactions']) {
      const attempt = database
        .forTenant({ tenantId: north, userId: 'lena' }, (tx) =>
          tx.execute(sql.raw(`delete from ${table}`)),
        )
        .then(
          () => 'went through',
          (error: unknown) => String((error as { cause?: { message?: string } }).cause?.message),
        )

      expect(await attempt).toContain('gehen nur nach dem Löschkonzept')
    }

    expect(await count('select 1 from bank_statements where id = $1', [old.id])).toBe(1)
  })
})
