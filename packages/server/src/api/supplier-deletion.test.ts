import type { Server } from 'node:http'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, newId } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { holdQuery, waitingFor, waitingForProcess } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * What goes with a deleted supplier, and what the log says about it (#1443):
 * one entry for what an import wrote, however large the catalogue, and an
 * entry of its own for everything somebody entered or changed by hand.
 */

const north = newId<'tenant'>()
const office = as(north, 'office')

let admin: Pool
let database: Database
let app: INestApplication

/** The two suppliers, new for each test, and three articles of the first. */
let going = ''
let staying = ''
let articles: string[] = []
/** The last entry of the log before the deletion. */
let before = 0

function http() {
  return request(app.getHttpServer())
}

async function post(path: string, body: Record<string, unknown>) {
  const answer = await http().post(path).set('x-test-identity', office).send(body).expect(201)

  return answer.body as { id: string }
}

/** Writes as an import does: past the log, which gets the import as one entry. */
async function asImported(query: string, values: unknown[]): Promise<void> {
  const client = await admin.connect()

  try {
    await client.query('begin')
    await client.query('set local session_replication_role = replica')
    await client.query(query, values)
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

async function linkOf(article: string, supplier: string) {
  const { rows } = await admin.query<{ id: string; main: boolean }>(
    'select id, main from supplier_articles where article_id = $1 and supplier_id = $2',
    [article, supplier],
  )

  return rows[0]
}

/** Every change the log took since `before`, one line for each field. */
async function logged() {
  const { rows } = await admin.query<{ line: string }>(
    `select table_name || ' ' || operation || ' ' || field || ' ' || coalesce(new_value, '-') as line
       from audit_entries where tenant_id = $1 and sequence > $2 order by sequence`,
    [north, before],
  )

  return rows.map((row) => row.line)
}

async function remember(): Promise<void> {
  const { rows } = await admin.query<{ last: string }>(
    'select max(sequence) as last from audit_entries where tenant_id = $1',
    [north],
  )

  before = Number(rows[0]?.last)
}

async function remove(supplier: string): Promise<void> {
  await remember()
  await http().delete(`/suppliers/${supplier}`).set('x-test-identity', office).expect(200)
}

/** Takes the server to a port, for a test with several requests at once. */
async function listening(): Promise<void> {
  const server = app.getHttpServer() as Server

  if (!server.listening) {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
  }
}

/**
 * Somebody at an imported list price of `going`: its deletion locks every link
 * and then waits there, in the middle of the catalogue. The route itself holds
 * the links only, and has gone on to the deletion by then.
 */
async function atAnImportedPrice() {
  const client = await admin.connect()

  await client.query('begin')
  await client.query(
    `select 1 from list_prices
      where supplier_article_id in (select id from supplier_articles where supplier_id = $1)
      limit 1 for update`,
    [going],
  )
  onTestFinished(async () => {
    await client.query('rollback')
    client.release()
  })

  return { client, leave: () => client.query('commit') }
}

function removing(supplier: string) {
  return http()
    .delete(`/suppliers/${supplier}`)
    .set('x-test-identity', office)
    .expect(200)
    .then(() => undefined)
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north, 'Elektro Kohm GmbH'])
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

beforeEach(async () => {
  going = (await post('/suppliers', { name: 'Schließt bald' })).id
  staying = (await post('/suppliers', { name: 'Bleibt' })).id
  articles = []

  for (const _ of [1, 2, 3]) {
    const number = `A-${newId().slice(-12)}`

    articles.push((await post('/articles', { number, designation: 'Leitung', unit: 'metre' })).id)
  }

  await asImported(
    `insert into supplier_articles (tenant_id, article_id, supplier_id, supplier_number, main)
     select $1, a, $2, 'W-' || a, true from unnest($3::uuid[]) as a`,
    [north, going, articles],
  )

  for (const table of ['purchase_prices', 'list_prices']) {
    await asImported(
      `insert into ${table} (tenant_id, supplier_article_id, valid_from, unit_price_cents)
       select tenant_id, id, '2026-01-01', 900 from supplier_articles where supplier_id = $1`,
      [going],
    )
  }

  await asImported(
    `insert into supplier_article_metals (tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand)
     select tenant_id, id, 'copper', 150, 43200 from supplier_articles where supplier_id = $1`,
    [going],
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('deleting a supplier (#1443)', () => {
  it('logs a catalogue as one entry, with what went', async () => {
    await asImported(
      `insert into supplier_articles (tenant_id, article_id, supplier_id, main)
       values ($1, $2, $3, false)`,
      [north, articles[0], staying],
    )

    const links = await Promise.all(articles.map((article) => linkOf(article, going)))

    expect(links.every((link) => link !== undefined)).toBe(true)
    await remove(going)

    expect(await logged()).toEqual([
      expect.stringMatching(/^suppliers update deleted_at /),
      'suppliers update passed_on_articles 1',
      'suppliers update removed_articles 3',
      'suppliers update removed_prices 6',
    ])

    for (const [table, column] of [
      ['supplier_articles', 'id'],
      ['purchase_prices', 'supplier_article_id'],
      ['list_prices', 'supplier_article_id'],
      ['supplier_article_metals', 'supplier_article_id'],
    ] as const) {
      const { rows } = await admin.query(`select id from ${table} where ${column} = any($1)`, [
        links.map((link) => link?.id),
      ])

      expect(rows, table).toEqual([])
    }

    // The other supplier of the article is its main one now.
    expect(await linkOf(articles[0] as string, staying)).toMatchObject({ main: true })
  })

  it('logs by itself what somebody entered by hand', async () => {
    const link = await linkOf(articles[0] as string, going)

    // A price and a second supplier through their routes.
    await post(`/articles/${String(articles[0])}/suppliers/${String(link?.id)}/prices`, {
      unitPriceCents: 777,
      validFrom: '2026-02-01',
    })
    await post(`/articles/${String(articles[1])}/suppliers`, { supplierId: staying })
    await remove(going)

    const lines = await logged()

    expect(lines.filter((line) => line.startsWith('suppliers '))).toEqual([
      expect.stringMatching(/^suppliers update deleted_at /),
      'suppliers update passed_on_articles 1',
      'suppliers update removed_articles 3',
      'suppliers update removed_prices 7',
    ])
    expect(lines.filter((line) => line.includes('unit_price_cents'))).toEqual([
      'purchase_prices delete unit_price_cents -',
    ])
    expect(lines).toContain('supplier_articles update main true')
    expect(lines.filter((line) => line.startsWith('supplier_articles delete'))).toEqual([])
    expect(await linkOf(articles[1] as string, staying)).toMatchObject({ main: true })
  })

  it('logs by itself an imported article whose number somebody changed', async () => {
    const link = await linkOf(articles[2] as string, going)

    await http()
      .patch(`/articles/${String(articles[2])}/suppliers/${String(link?.id)}`)
      .set('x-test-identity', office)
      .send({ supplierNumber: 'VON-HAND' })
      .expect(200)
    await remove(going)

    const { rows } = await admin.query(
      `select old_value from audit_entries
        where tenant_id = $1 and sequence > $2 and table_name = 'supplier_articles' and field = 'supplier_number'`,
      [north, before],
    )

    expect(rows).toEqual([{ old_value: 'VON-HAND' }])
    expect(await linkOf(articles[2] as string, going)).toBeUndefined()
  })

  it('keeps the counts from everybody else', async () => {
    await database.forTenant({ tenantId: north }, (tx) =>
      tx.execute(sql`update suppliers set removed_articles = 5 where id = ${going}`),
    )

    const { rows: standing } = await admin.query(
      'select removed_articles, removed_prices from suppliers where id = $1',
      [going],
    )

    expect(standing).toEqual([{ removed_articles: null, removed_prices: null }])
    await remove(going)
    await database.forTenant({ tenantId: north }, (tx) =>
      tx.execute(
        sql`update suppliers set removed_articles = 5, removed_prices = null where id = ${going}`,
      ),
    )

    const { rows } = await admin.query(
      'select id, removed_articles, removed_prices from suppliers where id = any($1) order by name',
      [[going, staying]],
    )

    expect(rows).toEqual([
      { id: staying, removed_articles: null, removed_prices: null },
      { id: going, removed_articles: 3, removed_prices: 6 },
    ])
  })

  it('logs a change of a route that only says it deletes a supplier', async () => {
    await remember()
    await database.forTenant({ tenantId: north }, async (tx) => {
      await tx.execute(sql`select set_config('app.supplier_deletion', ${going}, true)`)
      await tx.execute(sql`
        update supplier_articles set supplier_number = 'NEU'
         where supplier_id = ${going} and article_id = ${articles[0]}`)
    })

    expect(await logged()).toEqual(['supplier_articles update supplier_number NEU'])
  })

  it.each([
    ['a link', 'delete from supplier_articles where article_id'],
    ['an article', 'update articles set deleted_at = now() where id'],
  ])('logs what goes with %s under the name of a deletion that is none', async (_, statement) => {
    const link = await linkOf(articles[0] as string, going)

    await post(`/articles/${String(articles[0])}/suppliers/${String(link?.id)}/prices`, {
      unitPriceCents: 777,
      validFrom: '2026-02-01',
    })
    await remember()
    await database.forTenant({ tenantId: north }, async (tx) => {
      await tx.execute(sql`select set_config('app.supplier_deletion', ${going}, true)`)
      await tx.execute(sql`${sql.raw(statement)} = ${articles[0]}`)
    })

    const lines = await logged()

    // Two prices, the imported one and the one entered by hand.
    expect(
      lines.filter((line) => line === 'purchase_prices delete unit_price_cents -'),
    ).toHaveLength(2)
    expect(lines).toContain('supplier_articles delete main -')
  })

  it('finds the next main supplier for each of several deleted at once', async () => {
    const other = (await post('/suppliers', { name: 'Schließt mit' })).id

    await admin.query('update supplier_articles set supplier_id = $1 where article_id = $2', [
      other,
      articles[1],
    ])

    for (const article of articles) {
      await post(`/articles/${article}/suppliers`, { supplierId: staying })
    }

    await database.forTenant({ tenantId: north }, (tx) =>
      tx.execute(sql`update suppliers set deleted_at = now() where id in (${going}, ${other})`),
    )

    for (const article of articles) {
      expect(await linkOf(article, staying)).toMatchObject({ main: true })
    }

    const { rows } = await admin.query(
      'select removed_articles, removed_prices, passed_on_articles from suppliers where id = any($1) order by name',
      [[going, other]],
    )

    expect(rows).toEqual([
      { removed_articles: 2, removed_prices: 4, passed_on_articles: 2 },
      { removed_articles: 1, removed_prices: 2, passed_on_articles: 1 },
    ])
  })

  it('gives nobody but the deletion itself the right to say that one is under way', async () => {
    await expect(
      database.forTenant({ tenantId: north }, (tx) =>
        tx.execute(
          sql`insert into supplier_deletions (tenant_id, supplier_id) values (${north}, ${going})`,
        ),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } })
    await remove(going)

    expect((await admin.query('select * from supplier_deletions')).rows).toEqual([])
  })

  it('lets everybody else go on saving while a catalogue goes', async () => {
    await listening()

    const { client, leave } = await atAnImportedPrice()
    const deletion = removing(going)

    await waitingFor(admin, client, deletion)

    // A change of its own that takes the counter of the sync and the chain of the log.
    const saved = post('/suppliers', { name: 'Kommt dazu' }).then(() => 'saved')
    const first = await Promise.race([
      saved,
      new Promise<string>((resolve) => {
        setTimeout(resolve, 3000, 'still waiting')
      }),
    ])

    await leave()
    await Promise.all([deletion, saved])

    expect(first).toBe('saved')

    expect(await linkOf(articles[0] as string, going)).toBeUndefined()
  })

  it('logs by itself a price somebody enters while the catalogue goes', async () => {
    await listening()

    const link = await linkOf(articles[0] as string, going)
    const written = holdQuery((text) => text.toLowerCase() === 'commit')
    const price = post(`/articles/${String(articles[0])}/suppliers/${String(link?.id)}/prices`, {
      unitPriceCents: 777,
      validFrom: '2026-02-01',
    })

    await written.reached
    await remember()

    // Without the route, which holds the links itself: as a device deletes one.
    const deletion = database.forTenant({ tenantId: north }, (tx) =>
      tx.execute(sql`update suppliers set deleted_at = now() where id = ${going}`),
    )

    await waitingForProcess(admin, written.holder(), deletion)
    written.release()
    await Promise.all([price, deletion])

    const lines = await logged()

    expect(lines).toContain('suppliers update removed_prices 7')
    expect(lines).toContain('purchase_prices delete unit_price_cents -')
  })

  it('deletes an article of the catalogue at the same time', async () => {
    await listening()

    const { client, leave } = await atAnImportedPrice()
    const deletion = removing(going)

    await waitingFor(admin, client, deletion)

    const { rows } = await admin.query<{ pid: number }>(
      'select pid from pg_stat_activity where cardinality(pg_blocking_pids(pid)) > 0',
    )
    // Held up by its link, which the deletion of the supplier has locked.
    const article = http()
      .delete(`/articles/${String(articles[0])}`)
      .set('x-test-identity', office)
      .expect(200)
      .then(() => undefined)

    await waitingForProcess(admin, rows[0]?.pid ?? 0, article)
    await leave()
    await Promise.all([deletion, article])

    const { rows: gone } = await admin.query(
      'select id from articles where id = $1 and deleted_at is not null',
      [articles[0]],
    )

    expect(gone).toHaveLength(1)
    expect(await linkOf(articles[0] as string, going)).toBeUndefined()
  })

  it('finds a second supplier that came after the catalogue was gone (#1446)', async () => {
    await listening()

    const written = holdQuery((text) => text.toLowerCase() === 'commit')
    const adding = post(`/articles/${String(articles[0])}/suppliers`, { supplierId: staying })

    // It has seen the main supplier, and holds the counter of the sync.
    await written.reached
    await remember()

    const deletion = removing(going)

    await waitingForProcess(admin, written.holder(), deletion)
    written.release()
    await Promise.all([adding, deletion])

    expect(await logged()).toContain('suppliers update passed_on_articles 1')
    expect(await linkOf(articles[0] as string, staying)).toMatchObject({ main: true })
  })

  it('makes a supplier the main one that comes while the main one goes (#1446)', async () => {
    const deleting = await admin.connect()

    try {
      await deleting.query('begin')
      await deleting.query(`select set_config('app.tenant_id', $1, true)`, [north])
      await deleting.query('update suppliers set deleted_at = now() where id = $1', [going])

      // It still sees the main supplier, and the deletion did not see it.
      const adding = post(`/articles/${String(articles[0])}/suppliers`, { supplierId: staying })

      await waitingFor(admin, deleting, adding)
      await deleting.query('commit')
      expect(await adding).toMatchObject({ main: true })
    } finally {
      await deleting.query('rollback')
      deleting.release()
    }

    expect(await linkOf(articles[0] as string, staying)).toMatchObject({ main: true })
  })

  it('takes two first suppliers of an article one after the other (#1446)', async () => {
    const number = `A-${newId().slice(-12)}`
    const { id } = await post('/articles', { number, designation: 'Leitung', unit: 'metre' })
    const path = `/articles/${id}/suppliers`

    await listening()

    const written = holdQuery((text) => text.toLowerCase() === 'commit')
    const first = post(path, { supplierId: staying })

    await written.reached

    const second = post(path, { supplierId: going })

    await waitingForProcess(admin, written.holder(), second)
    written.release()
    await Promise.all([first, second])

    expect(await linkOf(id, staying)).toMatchObject({ main: true })
    expect(await linkOf(id, going)).toMatchObject({ main: false })
  })

  it('gives no article to a supplier that is deleted meanwhile', async () => {
    const adding = holdQuery((text) => text.startsWith('insert into "supplier_articles"'))
    const deleted = adding.reached.then(async () => {
      await admin.query(`select set_config('app.tenant_id', $1, false)`, [north])
      await admin.query('update suppliers set deleted_at = now() where id = $1', [staying])
      adding.release()
    })

    await http()
      .post(`/articles/${String(articles[0])}/suppliers`)
      .set('x-test-identity', office)
      .send({ supplierId: staying })
      .expect(422)
    await deleted

    expect(await linkOf(articles[0] as string, staying)).toBeUndefined()
  })
})
