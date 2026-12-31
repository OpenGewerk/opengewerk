import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  importKinds,
  type ImportKind,
  importKindWords,
  lineUnitLabel,
  lineUnits,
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

import { exportOf } from '../data-import/data-import.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { binary } from './test-binary.js'
import { holdQuery, waitingFor, waitingForProcess } from './test-hold.js'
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
    // Each person beside the customer of the same row, behind one without a person.
    await take('customers', [
      customers[0] ?? [],
      ['Thal KG', '', '', ''],
      ['Uhl', '', 'Uwe', 'Uhl'],
    ])
    expect(
      await rowsOf(
        'select c.name, p.family_name from contacts p join customers c on c.id = p.customer_id order by 1',
      ),
    ).toEqual([
      { name: 'Familie Berg', family_name: 'Berg' },
      { name: 'Uhl', family_name: 'Uhl' },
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

  it('compares with nobody who was deleted, and with nobody restricted on a request', async () => {
    const list = customers.slice(0, 2)

    await take('customers', list)
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
         select tenant_id, id, current_date, 'letter', 'restricted', now(), current_date, 'jonas' from customers;
       commit;`,
    )

    const planned = async () =>
      (await send('/data-import/plan', withColumns('customers', sheetOf(list))).expect(200))
        .body as unknown

    expect(await planned()).toMatchObject([{ state: 'new', reason: null }])
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from erasure_requests; update customers set deleted_at = now(); commit;`,
    )
    expect(await planned()).toMatchObject([{ state: 'new', reason: null }])
    await admin.query('update customers set deleted_at = null')
    expect(await planned()).toMatchObject([{ state: 'double' }])
  })

  it.each([
    ['customers', ['Kunde', 'Nachname'], ['Anna Berg', 'Jensen']],
    ['customers', ['Kunde', 'Objekt', 'Nachname'], ['Anna Berg', 'Lager', 'Jensen']],
    ['sites', ['Kunde', 'Objekt', 'Nachname'], ['Anna Berg', 'Lager', 'Jensen']],
  ])('hangs nobody on one of the %s deleted meanwhile', async (parents, head, row) => {
    await take('customers', [['Kunde'], ['Anna Berg']])
    await take('sites', [
      ['Kunde', 'Objekt'],
      ['Anna Berg', 'Lager'],
    ])

    const list = withColumns('contacts', sheetOf([head, row]))
    const holding = holdQuery(
      (text) => text.includes(`from "${parents}"`) && text.endsWith('for share'),
    )
    const taking = send('/data-import', list).then((answer) => answer)

    await holding.reached
    await admin.query(`update ${parents} set deleted_at = now()`)
    holding.release()

    const { status, body } = await taking

    expect([status, (body as { message: string }).message]).toEqual([
      409,
      expect.stringContaining('Übernommen wurde nichts. Beim nächsten Versuch bleibt'),
    ])
    expect(await rowsOf('select id from contacts')).toEqual([])
    // As the sentence says: the next attempt leaves the row out.
    expect((await send('/data-import', list).expect(201)).body).toEqual({ taken: 0, left: 1 })
  })

  it.each([
    [
      ['Kunde', 'Nachname'],
      ['Anna Berg', 'Jensen'],
    ],
    [
      ['Kunde', 'Objekt', 'Nachname'],
      ['Anna Berg', 'Lager', 'Jensen'],
    ],
  ])(
    'hangs nobody on a customer restricted while the import waited for it: %s',
    async (...rows) => {
      await take('customers', [['Kunde'], ['Anna Berg']])
      await take('sites', [
        ['Kunde', 'Objekt'],
        ['Anna Berg', 'Lager'],
      ])

      const list = withColumns('contacts', sheetOf(rows))
      const office = await admin.connect()

      try {
        await office.query('begin; set local session_replication_role = replica')
        await office.query('select id from customers for no key update')
        await office.query(
          `insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, restricted_at, answer_due_on, created_by)
           select tenant_id, id, current_date, 'letter', 'restricted', now(), current_date, 'jonas' from customers`,
        )

        const taking = send('/data-import', list).then((answer) => answer.status)

        await waitingFor(admin, office, taking)
        await office.query('commit')
        expect(await taking).toBe(409)
        expect(await rowsOf('select id from contacts')).toEqual([])
      } finally {
        await office.query('rollback')
        office.release()
      }
    },
  )

  it('hangs nobody on a site that went to another customer meanwhile', async () => {
    await take('customers', [['Kunde'], ['Anna Berg'], ['Bert Thal']])
    await take('sites', [
      ['Kunde', 'Objekt'],
      ['Anna Berg', 'Lager'],
    ])

    const holding = holdQuery(
      (text) => text.includes('from "customers"') && text.endsWith('for share'),
    )
    const taking = send(
      '/data-import',
      withColumns(
        'contacts',
        sheetOf([
          ['Kunde', 'Objekt', 'Nachname'],
          ['Anna Berg', 'Lager', 'Jensen'],
          // Held as well, and still not the one the row named.
          ['Bert Thal', '', 'Jensen'],
        ]),
      ),
    ).then((answer) => answer.status)

    await holding.reached
    await admin.query(
      "update sites set customer_id = (select id from customers where name = 'Bert Thal')",
    )
    holding.release()
    expect(await taking).toBe(409)
    expect(await rowsOf('select id from contacts')).toEqual([])
  })

  it('goes with a customer somebody deletes while the row is written', async () => {
    await take('customers', [['Kunde'], ['Anna Berg']])

    const writing = holdQuery((text) => text.startsWith('insert into "contacts"'))
    const taking = take('contacts', [
      ['Kunde', 'Nachname'],
      ['Anna Berg', 'Jensen'],
    ])

    await writing.reached

    const deleting = admin.query('update customers set deleted_at = now()')

    await waitingForProcess(admin, writing.holder(), deleting)
    writing.release()
    expect(await taking).toEqual({ taken: 1, left: 0 })
    await deleting
    expect(await rowsOf('select id from contacts where deleted_at is null')).toEqual([])
    expect(await rowsOf('select family_name from contacts')).toEqual([{ family_name: 'Jensen' }])
  })

  it('takes a number again whose article was deleted', async () => {
    const list = [
      ['Nummer', 'Bezeichnung', 'Einheit'],
      ['A-1', 'Dose', 'Stück'],
    ]

    await take('articles', list)
    expect(await take('articles', list)).toEqual({ taken: 0, left: 1 })
    await admin.query('update articles set deleted_at = now()')
    expect(await take('articles', list)).toEqual({ taken: 1, left: 0 })
  })

  it('says so when somebody gave one of the numbers away meanwhile', async () => {
    const list = withColumns(
      'articles',
      sheetOf([
        ['Nummer', 'Bezeichnung', 'Einheit'],
        ['A-1', 'Dose', 'Stück'],
      ]),
    )
    const writing = holdQuery((text) => text.startsWith('insert into "articles"'))
    const taking = send('/data-import', list).then((answer) => answer)

    await writing.reached
    await admin.query(
      "insert into articles (tenant_id, number, designation, unit) values ($1, 'a-1', 'Andere', 'piece')",
      [north],
    )
    writing.release()

    const { status, body } = await taking

    expect([status, (body as { message: string }).message]).toEqual([
      409,
      expect.stringContaining('Beim nächsten Versuch bleibt die Zeile außen vor'),
    ])
    // As the sentence says: the next attempt leaves the row out.
    expect((await send('/data-import', list).expect(201)).body).toEqual({ taken: 0, left: 1 })
    expect(await rowsOf('select designation from articles')).toEqual([{ designation: 'Andere' }])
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
        `select a.number, a.unit, p.unit_price_cents as cents, p.valid_from::text as today
           from articles a left join article_prices p on p.article_id = a.id order by a.number`,
      ),
    ).toEqual([
      { number: 'A-1', unit: 'metre', cents: 125, today: todayInGermany() },
      { number: 'A-2', unit: 'piece', cents: null, today: null },
    ])
    // Typed by somebody: no markup moves it.
    expect(
      await rowsOf(
        'select a.number, m.fixed from article_markups m join articles a on a.id = m.article_id',
      ),
    ).toEqual([{ number: 'A-1', fixed: true }])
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
      ['Kunde', 'Objekt', 'Vorname', 'Nachname', 'Funktion', 'Telefon', 'Mobil'],
      ['Müller; "Söhne" GmbH', '', 'Ute', 'Müller', 'Einkauf', '+49 40 123456', '0170 1'],
      ['Müller; "Söhne" GmbH', 'Lager Süd', 'Ole', 'Jensen', 'Hausmeister', '', '0170 2'],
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
    contacts:
      'select c.given_name, c.family_name, c.role, c.phone, c.mobile, c.customer_id is null as at_site, s.designation from contacts c left join sites s on s.id = c.site_id order by c.given_name',
    sites: 'select designation, street, house_number, country from sites',
    installations:
      'select kind, designation, serial_number, commissioned_on::text from installations',
    articles: `select number, designation, unit, group_of_goods, (select unit_price_cents || ' je ' || price_base from article_prices p where p.article_id = a.id) as price from articles a`,
  }

  it.each(['csv', 'xlsx'])('comes back in as it was, as %s', async (format) => {
    const before = new Map<ImportKind, object[]>()
    const files = new Map<ImportKind, Buffer>()

    for (const kind of importKinds) {
      expect([kind, await take(kind, lists[kind])]).toEqual([
        kind,
        { taken: lists[kind].length - 1, left: 0 },
      ])
    }

    for (const kind of importKinds) {
      before.set(kind, await rowsOf(columns[kind]))
      files.set(kind, (await out(kind, format).expect(200)).body as Buffer)
    }

    // As the lists above say it, so that nothing is lost the same way twice.
    expect(before.get('articles')).toMatchObject([{ number: 'A-1', price: '123455 je 1000' }])
    expect(before.get('contacts')).toEqual([
      {
        given_name: 'Ole',
        family_name: 'Jensen',
        role: 'Hausmeister',
        phone: null,
        mobile: '0170 2',
        at_site: true,
        designation: 'Lager Süd',
      },
      {
        given_name: 'Ute',
        family_name: 'Müller',
        role: 'Einkauf',
        phone: '+49 40 123456',
        mobile: '0170 1',
        at_site: false,
        designation: null,
      },
    ])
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

  it('comes back in with two customers of one name, and what hangs on each', async () => {
    const list: Partial<Record<ImportKind, string[][]>> = {
      customers: [
        ['Name', 'Straße', 'PLZ', 'Ort'],
        ['Anna Berg', 'Hafenstraße 12', '20457', 'Hamburg'],
        ['Anna Berg', 'Am Deich 4a', '21129', 'Hamburg'],
      ],
      sites: [
        ['Kunde', 'Anschrift des Kunden', 'Bezeichnung', 'Straße', 'Ort'],
        ['Anna Berg', 'Hafenstraße 12, 20457 Hamburg', 'Haus', 'Kai 1', 'Hamburg'],
        ['Anna Berg', 'Am Deich 4a, 21129 Hamburg', 'Haus', 'Kai 2', 'Hamburg'],
        // No street, and still told by its town.
        ['Anna Berg', 'Am Deich 4a, 21129 Hamburg', 'Haus', '', 'Bremen'],
      ],
      contacts: [
        ['Kunde', 'Anschrift des Kunden', 'Objekt', 'Anschrift des Objekts', 'Nachname'],
        ['Anna Berg', 'Am Deich 4a, 21129 Hamburg', 'Haus', 'Bremen', 'Jensen'],
        ['Anna Berg', 'Hafenstraße 12, 20457 Hamburg', '', '', 'Thal'],
      ],
      installations: [
        ['Kunde', 'Anschrift des Kunden', 'Objekt', 'Anschrift des Objekts', 'Art', 'Bezeichnung'],
        ['Anna Berg', 'Am Deich 4a, 21129 Hamburg', 'Haus', 'Kai 2, Hamburg', 'Wallbox', 'Box'],
      ],
    }
    const kinds = ['customers', 'sites', 'contacts', 'installations'] as const
    const tree = () =>
      rowsOf(
        `select c.street as customer, s.street as site, s.house_number as at, p.family_name as person, i.designation as box
           from customers c
           left join sites s on s.customer_id = c.id
           left join contacts p on p.customer_id = c.id or p.site_id = s.id
           left join installations i on i.site_id = s.id
          order by 1, 2, 3, 4`,
      )

    for (const kind of kinds) {
      expect([kind, (await take(kind, list[kind] ?? [])).left]).toEqual([
        kind,
        // Two sites of one name at one customer are told, and wanted below.
        kind === 'sites' ? 1 : 0,
      ])

      if (kind === 'sites') {
        const [head = [], , , third = []] = list.sites ?? []

        expect(await take('sites', [head, third], [2])).toEqual({ taken: 1, left: 0 })
      }
    }

    const before = await tree()
    const files = new Map<ImportKind, Buffer>()

    for (const kind of kinds) {
      files.set(kind, (await out(kind).expect(200)).body as Buffer)
    }

    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from installations; delete from sites; delete from contacts; delete from customers; commit;`,
    )

    for (const kind of kinds) {
      const { sheets } = await read(files.get(kind) ?? new Uint8Array(), 'liste.csv')
      const body = withColumns(kind, sheets[0] as TableSheet)

      await send('/data-import', { ...body, still: [2, 3, 4] }).expect(201)
    }

    expect(await tree()).toEqual(before)
    expect(before.map((row) => Object.values(row))).toEqual([
      ['Am Deich', 'Kai', '2', null, 'Box'],
      ['Am Deich', null, null, 'Jensen', null],
      ['Hafenstraße', 'Kai', '1', 'Thal', null],
    ])
  })

  it('names no customer that is restricted on a request for deletion, nor what hangs on it', async () => {
    for (const kind of ['customers', 'sites', 'contacts', 'installations'] as const) {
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

describe('what a list that goes out holds', () => {
  const lines = async (kind: ImportKind) =>
    ((await out(kind).expect(200)).body as Buffer).toString('utf8').trim().split('\r\n').slice(1)

  it('is nothing that was deleted, beside what was not', async () => {
    const two: Readonly<Record<ImportKind, string[][]>> = {
      customers: [['Name'], ['Bleibt'], ['Geht']],
      sites: [
        ['Kunde', 'Bezeichnung'],
        ['Bleibt', 'Haus bleibt'],
        ['Bleibt', 'Haus geht'],
      ],
      contacts: [
        ['Kunde', 'Objekt', 'Nachname'],
        ['Bleibt', '', 'Bleibt'],
        ['Bleibt', '', 'Geht'],
        ['Bleibt', 'Haus geht', 'Mit dem Haus'],
        ['Bleibt', 'Haus bleibt', 'Geht vom Haus'],
      ],
      installations: [
        ['Kunde', 'Objekt', 'Art', 'Bezeichnung'],
        ['Bleibt', 'Haus bleibt', 'Wallbox', 'Box bleibt'],
        ['Bleibt', 'Haus bleibt', 'Wallbox', 'Box geht'],
        ['Bleibt', 'Haus geht', 'Wallbox', 'Mit dem Haus'],
      ],
      articles: [
        ['Nummer', 'Bezeichnung', 'Einheit'],
        ['A-1', 'Bleibt', 'Stück'],
        ['A-2', 'Geht', 'Stück'],
      ],
    }

    for (const kind of importKinds) {
      await take(kind, two[kind])
    }

    await admin.query(
      `begin; set local session_replication_role = replica;
       update customers set deleted_at = now() where name = 'Geht';
       update sites set deleted_at = now() where designation = 'Haus geht';
       update contacts set deleted_at = now() where family_name like 'Geht%';
       update installations set deleted_at = now() where designation = 'Box geht';
       update articles set deleted_at = now() where designation = 'Geht';
       commit;`,
    )

    for (const kind of importKinds) {
      const text = await lines(kind)

      expect([kind, text]).toEqual([kind, [expect.stringMatching(/bleibt/i)]])
      expect([kind, text.join()]).toEqual([kind, expect.not.stringMatching(/geht|mit dem haus/i)])
    }
  })

  it('is the price of today, as the list of articles shows it', async () => {
    await take('articles', [
      ['Nummer', 'Bezeichnung', 'Einheit', 'Preis'],
      ['A-1', 'Dose', 'Stück', '1,00'],
    ])
    await admin.query(`update article_prices set valid_from = current_date - 10`)
    // One entered by mistake and taken out again, and one from next month on.
    await admin.query(
      `insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents, price_base, deleted_at)
         select tenant_id, id, current_date - 5, 99900, 1, now() from articles
         union all select tenant_id, id, current_date + 30, 77700, 1, null from articles`,
    )
    expect(await lines('articles')).toEqual([expect.stringMatching(/^A-1;Dose;Stück;1;1;/)])
  })

  it('is the word for a unit the office reads, and it is read again', async () => {
    const list = lineUnits.map((unit, at) => [`A-${String(at)}`, 'x', lineUnitLabel[unit]])

    await take('articles', [['Nummer', 'Bezeichnung', 'Einheit'], ...list])

    const stored = await rowsOf('select number, unit from articles order by number')

    expect((await lines('articles')).map((line) => line.split(';')[2])).toEqual(
      lineUnits.map((unit) => lineUnitLabel[unit]),
    )

    const { sheets } = await read((await out('articles')).body as Buffer, 'artikel.csv')

    await admin.query(
      `begin; set local session_replication_role = replica; delete from articles; commit;`,
    )
    await send('/data-import', withColumns('articles', sheets[0] as TableSheet)).expect(201)
    expect(await rowsOf('select number, unit from articles order by number')).toEqual(stored)
  })

  it.each(importKinds)(
    'is asked for with a limit, so that no list is read as a whole: %s',
    async (kind) => {
      const asked: string[] = []

      holdQuery((text, values) => {
        asked.push(`${text} -- ${JSON.stringify(values)}`)

        return false
      })
      await database.readingTenant({ tenantId: north, userId: 'lena' } as never, (tx) =>
        exportOf(tx, kind, 'csv', '2026-12-31' as never, true, 4_710),
      )
      expect(asked.filter((text) => / limit \$\d+ -- .*\b4711\]$/.test(text))).toHaveLength(
        // Those of customers and those of sites are asked for one after the other.
        kind === 'contacts' ? 2 : 1,
      )
    },
  )

  it('is refused when it is more than fits', async () => {
    await take('customers', [['Name'], ['Anna'], ['Berta'], ['Clara']])

    const reading = (most: number) =>
      database.readingTenant({ tenantId: north, userId: 'lena' } as never, (tx) =>
        exportOf(tx, 'customers', 'csv', '2026-12-31' as never, true, most),
      )

    expect((await reading(3)).rows).toHaveLength(3)
    await expect(reading(2)).rejects.toThrow('mehr als 2 Zeilen')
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

  it('are told of a site only with the right to read sites, also beside its people', async () => {
    await take('customers', [['Name'], ['Familie Berg']])
    await take('sites', [
      ['Kunde', 'Bezeichnung', 'Straße', 'Ort'],
      ['Familie Berg', 'Ferienhaus', 'Geheimweg 7', 'Hamburg'],
    ])
    await take('contacts', [
      ['Kunde', 'Objekt', 'Nachname'],
      ['Familie Berg', '', 'Berg'],
      ['Familie Berg', 'Ferienhaus', 'Hauswart'],
    ])

    const given = async (role: RoleKey) =>
      ((await out('contacts', 'csv', as(north, role)).expect(200)).body as Buffer).toString('utf8')

    expect(await given('office')).toMatch(/Ferienhaus;"?Geheimweg 7, Hamburg"?;.*Hauswart/)

    const bookkeeping = await given('bookkeeping')

    expect(bookkeeping).toContain('Berg')
    expect(bookkeeping).not.toMatch(/Ferienhaus|Geheimweg|Hauswart/)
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
          (await send('/data-import', named, who)).status,
          (await out(kind, 'csv', who)).status,
          (await out(kind, 'xlsx', who)).status,
        ],
        role,
      ).toEqual([
        kind,
        may ? 200 : 403,
        may ? 201 : 403,
        given.includes(kind) ? 200 : 403,
        given.includes(kind) ? 200 : 403,
      ])
    }
  })

  // Rights as no role of the business has them: two kinds with their rights
  // exchanged look the same to everybody who has both. The preview names what
  // is there already, so taking a list over asks for the reading as well.
  it.each<[ImportKind, string[], string]>([
    ['customers', ['customer.create', 'customer.read'], 'customer.read'],
    ['sites', ['site.write', 'site.read', 'customer.read'], 'site.read'],
    ['contacts', ['customer.write', 'customer.read', 'site.read'], 'customer.read'],
    [
      'installations',
      ['installation.write', 'installation.read', 'site.read', 'customer.read'],
      'installation.read',
    ],
    ['articles', ['article.write', 'article.read'], 'article.read'],
  ])('asks for the rights of the kind and for no other: %s', async (kind, write, read) => {
    const every = [
      ...new Set(
        importKinds.flatMap((each) => [...importKindWords[each].write, importKindWords[each].read]),
      ),
    ]
    const holding = (rights: readonly string[]) =>
      JSON.stringify({
        userId: 'test',
        tenantId: north,
        roles: [],
        rights: ['settings.read', ...rights],
      })
    const empty = withColumns(
      kind,
      sheetOf([importKindWords[kind].fields.map((field) => field.label)]),
    )
    const answers = async (who: string) => [
      (await send('/data-import/plan', empty, who)).status,
      (await send('/data-import', empty, who)).status,
      (await out(kind, 'csv', who)).status,
    ]

    expect(every).toEqual(expect.arrayContaining([...write, read]))
    expect(await answers(holding(write))).toEqual([200, 201, 200])
    expect(await answers(holding([read]))).toEqual([403, 403, 200])
    expect((await answers(holding(every.filter((right) => right !== read)))).at(-1)).toBe(403)

    for (const missing of write) {
      expect([
        missing,
        ...(await answers(holding(every.filter((right) => right !== missing)))).slice(0, 2),
      ]).toEqual([missing, 403, 403])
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
