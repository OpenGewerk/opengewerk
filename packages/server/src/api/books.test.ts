import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type INestApplication, Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { type RoleKey, type TenantId } from '@opengewerk/domain'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { waitingFor } from './test-hold.js'
import { testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The tax adviser (#326), through HTTP: reads the documents of the books and
 * nothing else of the business, asks about one and gets an answer, and every
 * answer of the server to them is written down for the owner.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }
const somebody = (userId: string, tenantId: TenantId, ...roles: RoleKey[]) =>
  JSON.stringify({ userId, tenantId, roles })
const adviser = somebody('kanzlei', north.id, 'tax_adviser')
const colleague = somebody('kurt', north.id, 'tax_adviser')
const office = somebody('britta', north.id, 'office')
const owner = somebody('moritz', north.id, 'owner')
const technician = somebody('jonas', north.id, 'technician')
const elsewhere = somebody('moritz', south.id, 'owner')

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let invoice: { id: string; number: string; issuedOn: string }
let draft = ''
let customer = ''

const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

type Body = Record<string, unknown>

async function call(
  method: 'get' | 'post' | 'put',
  path: string,
  status: number,
  who: string,
  body: Body = {},
): Promise<Body> {
  const answer = await request(app.getHttpServer())
    [method](path)
    .set('x-test-identity', who)
    .send(method === 'get' ? undefined : body)

  expect([answer.status, path, answer.body]).toEqual([status, path, expect.anything()])

  return answer.body as Body
}

const list = async (path: string, who: string) =>
  (await call('get', path, 200, who)) as unknown as Body[]

interface Entry {
  readonly who: string
  readonly method: string
  readonly path: string
  readonly statusCode: number
  readonly resourceType: string
  readonly resourceId: string | null
}

const log = async () =>
  ((await call('get', '/access-log', 200, owner)) as unknown as { entries: Entry[] }).entries

/** A final invoice of a thousand euros net, as a draft. */
async function written(customerId: string): Promise<string> {
  const { id } = await call('post', '/documents', 201, office, {
    customerId,
    kind: 'final_invoice',
    documentDate: '2026-11-03',
    serviceFrom: '2026-10-01',
    serviceUntil: '2026-10-30',
  })

  await call('post', `/documents/${String(id)}/lines`, 201, office, {
    designation: 'Zählerschrank setzen',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: 100_000,
  })

  return String(id)
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'books-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
      }),
    ],
  }).compile()

  app = built.createNestApplication({ rawBody: true })
  await app.init()
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('kanzlei', 'Karla Kanzlei', 'karla@kanzlei.example'), ('kurt', 'Kurt Kanzlei', 'kurt@kanzlei.example'), ('britta', 'Britta Büro', 'britta@nord.example.de'),
       ('moritz', 'Moritz Meister', 'moritz@nord.example.de'), ('jonas', 'Jonas Monteur', 'jonas@nord.example.de')`,
  )

  for (const each of [north, south]) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [each.id, each.name])
    await readyToInvoice(admin, each.id)
  }

  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values
       ($1, 'kanzlei', '{tax_adviser}'), ($1, 'kurt', '{tax_adviser}'), ($1, 'britta', '{office}'), ($1, 'moritz', '{owner}'),
       ($1, 'jonas', '{technician}'), ($2, 'moritz', '{owner}')`,
    [north.id, south.id],
  )

  customer = String(
    (
      await call('post', '/customers', 201, office, {
        kind: 'private',
        name: 'Familie Berg',
        ...invoiceable,
      })
    )['id'],
  )
  const id = await written(customer)
  const { number } = await call('post', `/documents/${id}/issue`, 201, office)

  // An invoice carries the day it was issued on, whatever day it is read.
  const { rows: issued } = await admin.query<{ on: string }>(
    'select document_date::text as "on" from documents where id = $1',
    [id],
  )

  invoice = { id, number: String(number), issuedOn: issued[0]?.on ?? '' }
  draft = await written(customer)
})

beforeEach(async () => {
  await admin.query('truncate access_log, inquiry_answers, inquiries')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the tax adviser', () => {
  it('reads the issued invoices and their pictures, and no draft', async () => {
    const { documents, more } = await call('get', '/books/documents', 200, adviser)

    expect([documents, more]).toEqual([
      [
        {
          id: invoice.id,
          kind: 'final_invoice',
          number: invoice.number,
          documentDate: invoice.issuedOn,
          recipient: 'Familie Berg',
          grossCents: 119_000,
          restricted: false,
          inquiries: 0,
        },
      ],
      false,
    ])

    const pictureFor = (who: string, path: string) =>
      request(app.getHttpServer())
        .get(`${path}/${invoice.id}/pdf`)
        .set('x-test-identity', who)
        .responseType('blob')
        .expect(200)
    const picture = await pictureFor(adviser, '/books/documents')
    const kept = (await pictureFor(office, '/documents')).body as Buffer

    // The very bytes the business has.
    expect(kept.byteLength).toBeGreaterThan(0)
    expect(kept.equals(picture.body as Buffer)).toBe(true)
    expect(picture.headers['content-type']).toBe('application/pdf')
    expect(picture.headers['cache-control']).toBe('no-store')
    expect(await call('get', `/books/documents/${invoice.id}`, 200, adviser)).toMatchObject({
      number: invoice.number,
      grossCents: 119_000,
    })
    await call('get', `/books/documents/${draft}`, 404, adviser)
    await call('get', `/books/documents/${draft}/pdf`, 404, adviser)
    await call('get', '/books/documents/keiner/pdf', 404, adviser)
  })

  it('has no other way into the business, and changes nothing of the books', async () => {
    for (const path of ['/documents', `/documents/${invoice.id}/pdf`, '/customers', '/jobs']) {
      await call('get', path, 403, adviser)
    }

    await call('get', '/sync?since=0', 403, adviser)
    await call('post', '/journal/manual', 403, adviser)
    await call('post', '/payments', 403, adviser)
    await call('get', '/payments/open-items', 200, adviser)
  })

  // Their page asks every few seconds: written down, that would bury what they were shown (#1460).
  it('hears that something changed without a line in the log, and is shown nothing by it', async () => {
    const lines = async () => (await log()).filter((entry) => entry.path.startsWith('/sync'))
    const before = await lines()

    expect(await call('get', '/sync/mark', 200, adviser)).toEqual({
      mark: expect.stringMatching(/^\d+\.\d+$/) as string,
    })
    expect(await lines()).toEqual(before)
  })

  it('asks about an invoice, and the office answers at it', async () => {
    const { id } = await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: ' Wofür war das? ',
    })

    expect(await list('/inquiries', office)).toMatchObject([
      {
        id,
        subject: 'document',
        subjectId: invoice.id,
        about: invoice.number,
        body: 'Wofür war das?',
        state: 'open',
        askedBy: 'Karla Kanzlei',
        mine: false,
        answers: [],
      },
    ])
    expect((await call('get', '/books/documents', 200, adviser))['documents']).toMatchObject([
      { inquiries: 1 },
    ])
    await call('post', `/inquiries/${String(id)}/answers`, 204, office, {
      body: 'Ein Zählerschrank.',
    })
    expect(await list(`/inquiries?about=${invoice.id}`, adviser)).toMatchObject([
      {
        state: 'answered',
        mine: true,
        answers: [{ body: 'Ein Zählerschrank.', writtenBy: 'Britta Büro' }],
      },
    ])
    // Another word of the one who asked opens it again, and only they close it.
    await call('post', `/inquiries/${String(id)}/answers`, 204, adviser, { body: 'Für wen?' })
    expect(await list('/inquiries', adviser)).toMatchObject([{ state: 'open' }])
    await call('put', `/inquiries/${String(id)}/closed`, 422, office)
    await call('put', `/inquiries/${String(id)}/closed`, 204, adviser)
    expect(await list('/inquiries', adviser)).toEqual([])
    expect(await list('/inquiries?show=all', adviser)).toMatchObject([{ state: 'closed' }])
    await call('post', `/inquiries/${String(id)}/answers`, 422, office, { body: 'Zu spät.' })
  })

  it('sees every open question, and of all there ever were the newest', async () => {
    await admin.query(
      `begin; set local app.user_id = 'kanzlei';
       insert into inquiries (tenant_id, document_id, body, created_by, created_at)
         select '${north.id}', '${invoice.id}', 'Frage ' || n, 'kanzlei', now() - (201 - n) * interval '1 minute'
           from generate_series(1, 201) as n;
       commit;`,
    )

    const newest = Array.from({ length: 201 }, (_, at) => `Frage ${String(201 - at)}`)
    const bodies = async (path: string) => (await list(path, adviser)).map(({ body }) => body)

    expect(await bodies('/inquiries')).toEqual(newest)
    expect(await bodies(`/inquiries?about=${invoice.id}`)).toEqual(newest)
    expect(await bodies('/inquiries?show=all')).toEqual(newest.slice(0, 200))
  })

  it('is one side of a question with everybody of the firm', async () => {
    const { id } = await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: 'Wofür?',
    })

    await call('post', `/inquiries/${String(id)}/answers`, 204, office, { body: 'Dafür.' })
    await call('post', `/inquiries/${String(id)}/answers`, 204, colleague, { body: 'Und wann?' })
    expect(await list('/inquiries', colleague)).toMatchObject([{ state: 'open', mine: true }])
    expect(await list('/inquiries', office)).toMatchObject([{ state: 'open', mine: false }])
    await call('put', `/inquiries/${String(id)}/closed`, 204, colleague)
  })

  it('and the business each close what their side asked, whoever of it did', async () => {
    const asks = async (who: string) =>
      String(
        (
          await call('post', '/inquiries', 201, who, {
            subject: 'document',
            id: invoice.id,
            body: '?',
          })
        )['id'],
      )
    const seen = async (id: string, who: string) =>
      (await list('/inquiries', who)).find((each) => each['id'] === id)
    const works = (roles: string) =>
      admin.query(`update memberships set roles = $1 where tenant_id = $2 and user_id = 'kurt'`, [
        roles,
        north.id,
      ])

    // Of the business: an answer of a colleague is one, and still the colleague closes it.
    const ours = await asks(office)

    expect(await seen(ours, owner)).toMatchObject({ mine: false, closable: true })
    expect(await seen(ours, adviser)).toMatchObject({ mine: false, closable: false })
    await call('put', `/inquiries/${ours}/closed`, 422, adviser)
    await call('put', `/inquiries/${ours}/closed`, 204, owner)

    // Of the firm, and whoever asked works for the business by now: its question went with them.
    const theirs = await asks(colleague)

    try {
      await works('{bookkeeping}')
      expect(await seen(theirs, adviser)).toMatchObject({ mine: false, closable: false })
      expect(await seen(theirs, office)).toMatchObject({ mine: false, closable: true })
      await call('put', `/inquiries/${theirs}/closed`, 204, office)
    } finally {
      await works('{tax_adviser}')
    }
  })

  it('sees the whole of a final invoice, also where progress invoices are taken off', async () => {
    const billed = (cents: number) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update document_snapshots set content = jsonb_set(content, '{billed,grossCents}', '${String(cents)}')
          where document_id = '${invoice.id}'; commit;`,
      )

    await billed(19_000)

    try {
      expect(await call('get', `/books/documents/${invoice.id}`, 200, adviser)).toMatchObject({
        grossCents: 119_000,
      })
    } finally {
      await billed(119_000)
    }
  })

  it('is not told whose an invoice is once its customer is restricted, and not shown it', async () => {
    const { id } = await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: 'Zahlt Familie Berg?',
    })

    await admin.query(
      `begin; set local app.user_id = 'moritz';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, answer_due_on, restricted_at)
         values ('${north.id}', '${customer}', current_date, 'email', 'restricted', current_date + 30, now());
       commit;`,
    )

    try {
      expect((await call('get', '/books/documents', 200, adviser))['documents']).toMatchObject([
        { number: invoice.number, recipient: '', restricted: true, inquiries: 0 },
      ])

      for (const kind of ['pdf', 'xrechnung']) {
        await call('get', `/books/documents/${invoice.id}/${kind}`, 422, adviser)
      }

      expect(await list('/inquiries?show=all', office)).toEqual([])
      await call('post', '/inquiries', 422, adviser, {
        subject: 'document',
        id: invoice.id,
        body: 'Und jetzt?',
      })
      // Nor is one asked before answered or closed, from a page that still shows it.
      await call('post', `/inquiries/${String(id)}/answers`, 422, office, { body: 'Ja.' })
      await call('put', `/inquiries/${String(id)}/closed`, 422, adviser)
    } finally {
      await admin.query('delete from erasure_requests')
    }
  })

  it('is not told the name of a restricted customer beside what is owed, whoever pays it back is', async () => {
    const { id } = await call('post', '/customers', 201, office, {
      kind: 'private',
      name: 'Familie Guthaben',
      ...invoiceable,
    })
    const paid = (amountCents: number) =>
      call('post', '/payments', 201, office, {
        customerId: id,
        amountCents,
        receivedOn: invoice.issuedOn,
        shares: [],
        key: newId(),
      })

    await paid(5_000)
    await paid(3_000)
    const back = String(
      (await list(`/payments?customerId=${String(id)}`, office)).find(
        (payment) => payment['paymentCents'] === 3_000,
      )?.['paymentId'],
    )

    await call('post', `/payments/${back}/refunds`, 201, office, {
      amountCents: 3_000,
      on: invoice.issuedOn,
      key: newId(),
    })
    // Reversed in the cash book since, which leaves a claim on the customer.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update payments set reversed_at = now(), reversed_on = received_on, refunds_kept = true where id = '${back}';
       commit;`,
    )

    const names = async (who: string) => {
      const { credits, claims } = (await call('get', '/payments/open-items', 200, who)) as {
        credits: Body[]
        claims: Body[]
      }

      return [credits, claims, await list(`/payments?customerId=${String(id)}`, who)].map(
        (rows) => [...new Set(rows.map((row) => row['customerName']))],
      )
    }

    // While nobody asked for a deletion, the books say who it is.
    expect(await names(adviser)).toEqual([
      ['Familie Guthaben'],
      ['Familie Guthaben'],
      ['Familie Guthaben'],
    ])
    await admin.query(
      `begin; set local app.user_id = 'moritz';
       insert into erasure_requests (tenant_id, customer_id, received_on, channel, status, answer_due_on, restricted_at)
         values ('${north.id}', '${String(id)}', current_date, 'email', 'restricted', current_date + 30, now());
       commit;`,
    )

    try {
      expect(await names(adviser)).toEqual([[''], [''], ['']])
      expect(await names(office)).toEqual([
        ['Familie Guthaben'],
        ['Familie Guthaben'],
        ['Familie Guthaben'],
      ])
    } finally {
      await admin.query('delete from erasure_requests')
    }
  })

  it('asks while a payment on the same invoice is being booked, and stands in nobody’s way', async () => {
    const client = await admin.connect()

    try {
      // As a payment does it: the invoice first, the counter of the business after.
      await client.query("begin; set local app.user_id = 'britta'")
      await client.query('select id from documents where id = $1 for update', [invoice.id])

      const asked = request(app.getHttpServer())
        .post('/inquiries')
        .set('x-test-identity', adviser)
        .send({ subject: 'document', id: invoice.id, body: 'Wofür?' })
        .then((answer) => answer)

      await waitingFor(admin, client, asked)
      await client.query(
        `insert into customers (tenant_id, kind, name) values ('${north.id}', 'private', 'Familie Lang'); commit;`,
      )
      expect((await asked).status).toBe(201)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('asks about nothing that is not in the books, and says something', async () => {
    await request(app.getHttpServer())
      .post('/inquiries')
      .set('x-test-identity', adviser)
      .expect(422)

    for (const [subject, id, body] of [
      ['document', draft, 'Wann kommt die?'],
      ['document', newId<'document'>(), 'Wo ist die?'],
      ['incoming_invoice', invoice.id, 'Von wem?'],
      ['job', invoice.id, 'Was ist das?'],
      ['document', invoice.id, '  '],
    ]) {
      await call('post', '/inquiries', 422, adviser, { subject, id, body })
    }

    expect(await list('/inquiries?show=all', adviser)).toEqual([])
  })
})

describe('what somebody from outside was shown', () => {
  it('is written down with the document, a refusal as well, and the owner reads it', async () => {
    await request(app.getHttpServer())
      .get(`/books/documents/${invoice.id}/pdf`)
      .set('x-test-identity', adviser)
      .expect(200)
    await call('get', `/books/documents/${draft}/pdf`, 404, adviser)
    await call('get', '/payments/open-items', 200, adviser)
    await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: 'Wer war vor Ort?',
    })
    expect(
      (await log()).map(({ who, method, path, statusCode, resourceType, resourceId }) => [
        who,
        method,
        path,
        statusCode,
        resourceType,
        resourceId,
      ]),
    ).toEqual([
      ['Karla Kanzlei', 'POST', '/inquiries', 201, 'inquiries', null],
      ['Karla Kanzlei', 'GET', '/payments/open-items', 200, 'payments', null],
      ['Karla Kanzlei', 'GET', `/books/documents/${draft}/pdf`, 404, 'books', draft],
      ['Karla Kanzlei', 'GET', `/books/documents/${invoice.id}/pdf`, 200, 'books', invoice.id],
    ])
  })

  it('is nothing of those who work here, also where they have that role as well', async () => {
    await call('get', '/books/documents', 200, owner)
    await call(
      'get',
      '/books/documents',
      200,
      somebody('britta', north.id, 'office', 'tax_adviser'),
    )
    expect(await log()).toEqual([])
  })

  it('is not shown where it cannot be written down', async () => {
    await admin.query('revoke insert on access_log from opengewerk_app')

    try {
      const answer = await request(app.getHttpServer())
        .get('/books/documents')
        .set('x-test-identity', adviser)

      expect(answer.status).toBeGreaterThanOrEqual(400)
      expect(JSON.stringify(answer.body)).not.toContain('Familie Berg')

      const head = await request(app.getHttpServer())
        .head('/books/documents')
        .set('x-test-identity', adviser)

      expect(head.status).toBeGreaterThanOrEqual(400)
    } finally {
      await admin.query('grant insert on access_log to opengewerk_app')
    }
  })

  it('says of what somebody wrote how it went, also where that cannot be written down', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    await admin.query('revoke insert on access_log from opengewerk_app')

    try {
      const question = { subject: 'document', id: invoice.id, body: 'Wer war vor Ort?' }
      const { id } = await call('post', '/inquiries', 201, adviser, question)

      await call('post', '/inquiries', 422, adviser, { ...question, body: '  ' })
      // There once, so nobody asks it a second time.
      expect(await list('/inquiries?show=all', office)).toMatchObject([{ id }])
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('permission denied'))
    } finally {
      logged.mockRestore()
      await admin.query('grant insert on access_log to opengewerk_app')
    }
  })
})

describe('who may', () => {
  it('ask: everybody who works with the books, no technician; read the log: the owner', async () => {
    const { id } = await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: 'Wofür?',
    })

    await call('get', '/inquiries', 403, technician)
    await call('post', '/inquiries', 403, technician, {
      subject: 'document',
      id: invoice.id,
      body: 'Wofür?',
    })
    await call('post', `/inquiries/${String(id)}/answers`, 403, technician, { body: 'Dafür.' })
    await call('put', `/inquiries/${String(id)}/closed`, 403, technician)
    expect(await list('/inquiries', office)).toMatchObject([{ id, state: 'open', answers: [] }])
    await call('get', '/books/documents', 403, technician)
    await call('get', '/books/documents', 403, office)
    await call('get', '/access-log', 403, office)
    await call('get', '/access-log', 403, adviser)
  })

  it('sees nothing of another business, and asks nothing there', async () => {
    await call('post', '/inquiries', 201, adviser, {
      subject: 'document',
      id: invoice.id,
      body: 'Wofür?',
    })
    expect(await call('get', '/books/documents', 200, elsewhere)).toEqual({
      documents: [],
      more: false,
    })
    expect(await list('/inquiries?show=all', elsewhere)).toEqual([])
    await call('get', `/books/documents/${invoice.id}`, 404, elsewhere)
    await call('get', `/books/documents/${invoice.id}/pdf`, 404, elsewhere)
    await call('post', '/inquiries', 422, elsewhere, {
      subject: 'document',
      id: invoice.id,
      body: 'Wofür?',
    })
  })
})
