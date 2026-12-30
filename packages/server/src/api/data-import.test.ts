import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  importKinds,
  type ImportKind,
  importKindWords,
  type RoleKey,
  suggestedMapping,
  tableBodyType,
  tableColumns,
  type TableFile,
  type TableSheet,
  type TenantId,
} from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { binary } from './test-binary.js'
import { holdQuery, waitingForProcess } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * Master data from a table and into one (#349), through HTTP: a file of a
 * German spreadsheet is read as it is, a double is told and left out, all
 * rows are written or none, and what went out comes back in.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const office = as(north, 'office')

let admin: Pool
let database: Database
let app: INestApplication

const http = () => request(app.getHttpServer())
const read = async (bytes: Uint8Array, name: string, status = 200, who = office) =>
  (
    await http()
      .post('/data-import/file')
      .set('x-test-identity', who)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent(name))
      .send(Buffer.from(bytes))
      .expect(status)
  ).body as TableFile
const send = (path: string, body: object, who = office) =>
  http()
    .post(path)
    .set('x-test-identity', who)
    .set('Content-Type', tableBodyType)
    .send(JSON.stringify(body))
const withColumns = (kind: ImportKind, sheet: TableSheet) => ({
  kind,
  sheet,
  mapping: suggestedMapping(tableColumns(sheet), importKindWords[kind].fields),
})
const sheetOf = (rows: string[][]): TableSheet => ({ name: '', rows })
const take = async (kind: ImportKind, rows: string[][], still: number[] = []) =>
  (await send('/data-import', { ...withColumns(kind, sheetOf(rows)), still }).expect(201)).body as {
    taken: number
    left: number
  }
const out = (kind: string, format = 'csv', who = office) =>
  http()
    .get(`/data-export/${kind}?format=${format}`)
    .set('x-test-identity', who)
    .buffer(true)
    .parse(binary)
const rowsOf = async <Row extends object>(statement: string): Promise<Row[]> =>
  (await admin.query(statement)).rows as Row[]

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
  ])

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from article_prices; delete from article_markups; delete from articles; delete from installations; delete from sites;
     delete from contacts; delete from erasure_requests; delete from customers;
     commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a file of a spreadsheet', () => {
  const text = 'Kunde;Straße;PLZ;Ort\r\nMüller & Söhne GmbH;Größenweg 5;20457;Hamburg\r\n'
  const windows = Uint8Array.from([...text].map((letter) => letter.charCodeAt(0)))
  const utf8 = new TextEncoder().encode(text)

  it.each([
    ['Windows-1252', windows],
    ['UTF-8', utf8],
    ['UTF-8 with its mark', Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8])],
  ])('keeps its umlauts, saved in %s', async (_charset, bytes) => {
    const { sheets } = await read(bytes, 'kunden.csv')
    const [sheet] = sheets

    await send('/data-import', withColumns('customers', sheet as TableSheet)).expect(201)
    expect(await rowsOf('select name, street, house_number from customers')).toEqual([
      { name: 'Müller & Söhne GmbH', street: 'Größenweg', house_number: '5' },
    ])
  })

  it('that is none is refused with what to do', async () => {
    expect(await read(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0]), 'x.pdf', 422)).toMatchObject({
      message: expect.stringContaining('.xlsx'),
    })
  })
})

describe('a list that is taken over', () => {
  const customers = [
    ['Name', 'E-Mail', 'Vorname', 'Nachname'],
    ['Familie Berg', 'anna@berg.example', 'Anna', 'Berg'],
    ['Krause KG', '', '', ''],
    ['', 'ohne@name.example', '', ''],
  ]

  it('is told row by row before anything is written', async () => {
    await take('customers', customers)

    const before = await rowsOf('select id from customers')
    const { body } = await send(
      '/data-import/plan',
      withColumns('customers', sheetOf([...customers, ['Neu', '', '', '']])),
    ).expect(200)

    expect(body).toEqual([
      {
        line: 2,
        name: 'Familie Berg',
        state: 'double',
        reason: 'Gibt es wohl schon: Familie Berg.',
        mayStill: true,
      },
      // It has no address, so the name is all there is to tell it by.
      {
        line: 3,
        name: 'Krause KG',
        state: 'double',
        reason: 'Gibt es wohl schon: Krause KG.',
        mayStill: true,
      },
      { line: 4, name: '', state: 'refused', reason: '„Name“ fehlt.', mayStill: false },
      { line: 5, name: 'Neu', state: 'new', reason: null, mayStill: false },
    ])
    expect(await rowsOf('select id from customers')).toEqual(before)
  })

  it('leaves a double out unless somebody wants it, and a refused row always', async () => {
    expect(await take('customers', customers)).toEqual({ taken: 2, left: 1 })
    expect(await rowsOf('select given_name, family_name from contacts')).toEqual([
      { given_name: 'Anna', family_name: 'Berg' },
    ])
    expect(await take('customers', customers.slice(0, 2))).toEqual({ taken: 0, left: 1 })
    expect(await take('customers', customers.slice(0, 2), [2])).toEqual({ taken: 1, left: 0 })
    // Asked for by its line or not, a row without a name is none.
    expect(await take('customers', [customers[0] ?? [], customers[3] ?? []], [2])).toEqual({
      taken: 0,
      left: 1,
    })
  })

  it('is written as a whole or not at all', async () => {
    // Refused by the database in the second piece, long after the first one was written.
    await admin.query(
      `create function refuse_one() returns trigger language plpgsql as $$
       begin if new.name = 'Kunde 700' then raise exception 'nein'; end if; return new; end $$;
       create trigger refuse_one before insert on customers for each row execute function refuse_one()`,
    )

    try {
      await send(
        '/data-import',
        withColumns(
          'customers',
          sheetOf([['Name'], ...Array.from({ length: 800 }, (_, at) => [`Kunde ${String(at)}`])]),
        ),
      ).expect(500)
      expect(await rowsOf('select id from customers')).toEqual([])
    } finally {
      await admin.query('drop trigger refuse_one on customers; drop function refuse_one()')
    }
  })

  it('compares with what another import wrote meanwhile', async () => {
    const body = withColumns('customers', sheetOf(customers.slice(0, 2)))
    const writing = holdQuery((text) => text.startsWith('insert into "customers"'))
    const first = send('/data-import', body).then((answer) => answer.body as object)

    await writing.reached

    const second = send('/data-import', body).then((answer) => answer.body as object)

    await waitingForProcess(admin, writing.holder(), second)
    writing.release()
    expect([await first, await second]).toEqual([
      { taken: 1, left: 0 },
      { taken: 0, left: 1 },
    ])
  })

  it('brings a price for an article from today on', async () => {
    expect(
      await take('articles', [
        ['Nummer', 'Bezeichnung', 'Einheit', 'Verkaufspreis netto'],
        ['A-1', 'NYM-J 3x1,5', 'm', '1,25'],
        ['A-2', 'Dose', 'Stück', ''],
      ]),
    ).toEqual({ taken: 2, left: 0 })
    expect(
      await rowsOf(
        `select a.number, a.unit, p.unit_price_cents as cents, p.valid_from = current_date as today
           from articles a left join article_prices p on p.article_id = a.id order by a.number`,
      ),
    ).toEqual([
      { number: 'A-1', unit: 'metre', cents: 125, today: true },
      { number: 'A-2', unit: 'piece', cents: null, today: null },
    ])
  })
})

describe('a list that goes out', () => {
  const lists: Readonly<Record<ImportKind, string[][]>> = {
    customers: [
      ['Name', 'Art', 'E-Mail', 'Straße', 'Hausnummer', 'PLZ', 'Ort', 'Notizen'],
      [
        'Müller; "Söhne" GmbH',
        'Hausverwaltung',
        'info@mueller.example',
        'Am Deich',
        '4a',
        '21129',
        'Hamburg',
        '=1+1',
      ],
    ],
    contacts: [
      ['Kunde', 'Vorname', 'Nachname', 'Telefon'],
      ['Müller; "Söhne" GmbH', 'Ute', 'Müller', '+49 40 123456'],
    ],
    sites: [
      ['Kunde', 'Bezeichnung', 'Straße', 'Hausnummer', 'Land'],
      ['Müller; "Söhne" GmbH', 'Lager Süd', 'Kai', '7', 'AT'],
    ],
    installations: [
      ['Kunde', 'Objekt', 'Art', 'Bezeichnung', 'Seriennummer', 'Inbetriebnahme'],
      ['Müller; "Söhne" GmbH', 'Lager Süd', 'PV-Anlage', 'Dach', 'SN-1', '02.10.2024'],
    ],
    articles: [
      ['Nummer', 'Bezeichnung', 'Einheit', 'Verkaufspreis netto', 'Preiseinheit', 'Warengruppe'],
      ['A-1', 'NYM-J 3x1,5', 'Meter', '1234,55', '1000', 'Kabel'],
    ],
  }
  const columns: Readonly<Record<ImportKind, string>> = {
    customers:
      'select name, kind, email, street, house_number, postal_code, city, country, notes from customers',
    contacts: 'select given_name, family_name, phone from contacts',
    sites: 'select designation, street, house_number, country from sites',
    installations:
      'select kind, designation, serial_number, commissioned_on::text from installations',
    articles: `select number, designation, unit, group_of_goods, (select unit_price_cents || ' je ' || price_base from article_prices p where p.article_id = a.id) as price from articles a`,
  }

  it.each(['csv', 'xlsx'])('comes back in as it was, as %s', async (format) => {
    const before = new Map<ImportKind, object[]>()
    const files = new Map<ImportKind, Buffer>()

    for (const kind of importKinds) {
      expect([kind, await take(kind, lists[kind])]).toEqual([kind, { taken: 1, left: 0 }])
    }

    for (const kind of importKinds) {
      before.set(kind, await rowsOf(columns[kind]))
      files.set(kind, (await out(kind, format).expect(200)).body as Buffer)
    }

    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from article_prices; delete from article_markups; delete from articles; delete from installations;
       delete from sites; delete from contacts; delete from customers; commit;`,
    )

    for (const kind of importKinds) {
      const { sheets } = await read(files.get(kind) ?? new Uint8Array(), `liste.${format}`)

      await send('/data-import', withColumns(kind, sheets[0] as TableSheet)).expect(201)
      expect([kind, await rowsOf(columns[kind])]).toEqual([kind, before.get(kind)])
    }
  })

  it('names no customer that is restricted on a request for deletion, nor what hangs on it', async () => {
    for (const kind of ['customers', 'contacts', 'sites', 'installations'] as const) {
      await take(kind, lists[kind])
    }

    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         select tenant_id, id, current_date, 'letter', 'restricted', now(), current_date, 'jonas' from customers;
       commit;`,
    )

    for (const kind of ['customers', 'contacts', 'sites', 'installations']) {
      const text = ((await out(kind).expect(200)).body as Buffer).toString('utf8')

      expect([kind, text.includes('Müller'), text.trim().split('\r\n').length]).toEqual([
        kind,
        false,
        1,
      ])
    }
  })
})

describe('who may', () => {
  const one = withColumns('customers', sheetOf([['Name'], ['Anna']]))

  it('take lists over and away: the office, and nobody on site', async () => {
    const technician = as(north, 'technician')

    await send('/data-import/plan', one, technician).expect(403)
    await send('/data-import', one, technician).expect(403)
    await out('customers', 'csv', technician).expect(403)
    // The bookkeeping reads customers and creates none.
    await out('customers', 'csv', as(north, 'bookkeeping')).expect(200)
    await send('/data-import', one, as(north, 'bookkeeping')).expect(403)
    await out('installations', 'csv', as(north, 'bookkeeping')).expect(403)
  })

  // Written out and not read from the rights, so that a kind with the wrong
  // right behind it is seen.
  it.each<[RoleKey, readonly ImportKind[], readonly ImportKind[]]>([
    ['owner', [...importKinds], [...importKinds]],
    ['office', [...importKinds], [...importKinds]],
    ['bookkeeping', [], ['customers', 'contacts']],
    ['technician', [], []],
    ['tax_adviser', [], []],
    ['tax_auditor', [], []],
  ])('gives each kind of list only with its right: %s', async (role, taken, given) => {
    const who = as(north, role)

    for (const kind of importKinds) {
      const named = withColumns(kind, {
        name: '',
        rows: [
          importKindWords[kind].fields.map((field) => field.label),
          importKindWords[kind].fields.map(() => ''),
        ],
      })
      const may = taken.includes(kind)

      expect(
        [
          kind,
          (await send('/data-import/plan', named, who)).status,
          (await send('/data-import', named, who)).status === 403,
          (await out(kind, 'csv', who)).status,
          (await out(kind, 'xlsx', who)).status,
        ],
        role,
      ).toEqual([
        kind,
        may ? 200 : 403,
        !may,
        given.includes(kind) ? 200 : 403,
        given.includes(kind) ? 200 : 403,
      ])
    }
  })

  it('reads no file for somebody on site or an auditor', async () => {
    const file = new TextEncoder().encode('Name\r\nAnna\r\n')

    await read(file, 'kunden.csv')

    for (const role of ['technician', 'tax_auditor'] as const) {
      await read(file, 'kunden.csv', 403, as(north, role))
    }
  })

  it('sees and writes only the own business', async () => {
    await take('customers', one.sheet.rows as string[][])

    const { body } = await send('/data-import/plan', one, as(south, 'office')).expect(200)

    expect(body).toMatchObject([{ state: 'new' }])
    expect(
      ((await out('customers', 'csv', as(south, 'office')).expect(200)).body as Buffer).toString(),
    ).not.toContain('Anna')
    await send('/data-import', one, as(south, 'office')).expect(201)
    expect(
      await rowsOf('select tenant_id, count(*)::int as own from customers group by 1 order by 1'),
    ).toEqual(
      [north, south].sort().map((tenant) => ({
        tenant_id: tenant,
        own: 1,
      })),
    )
  })

  it('is told what is wrong with a request that makes no sense', async () => {
    await send('/data-import', { ...one, kind: 'invoices' }).expect(400)
    await send('/data-import', { ...one, mapping: {} }).expect(400)
    await send('/data-import', { ...one, sheet: 'x' }).expect(400)
    await out('invoices').expect(404)
    await out('customers', 'pdf').expect(400)
  })
})
