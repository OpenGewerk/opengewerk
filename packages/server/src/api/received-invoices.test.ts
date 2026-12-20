import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PDFDocument } from '@cantoo/pdf-lib'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, type FileScanner, FileStore, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ciiInvoice } from '../documents/cii.js'
import { finalInvoice } from '../documents/test-samples.js'
import { zugferdPdf } from '../documents/zugferd.js'
import { ublCreditNote, ublInvoice } from '../purchase/test-received.js'
import { ApiModule } from './api.module.js'
import { receivedFileName } from './received-invoices.controller.js'
import { binary } from './test-binary.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The e-invoices a business received (#337), through HTTP: what is taken in
 * and kept as it came, what is refused, and who may do it.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string

/** A scanner that finds something in every file that speaks of it. */
const scanner: FileScanner = {
  available: () => Promise.resolve(true),
  switchedOn: true,
  scan: (bytes) =>
    Promise.resolve(
      Buffer.from(bytes).includes('EICAR')
        ? { state: 'infected', signature: 'Eicar-Test' }
        : { state: 'clean' },
    ),
}

const office = () => as(north.id, 'office')

function send(file: string | Uint8Array, name: string, identity = office()) {
  return request(app.getHttpServer())
    .post('/received-invoices')
    .set('x-test-identity', identity)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .send(Buffer.from(file))
}

function get(path: string, identity = office()) {
  return request(app.getHttpServer()).get(path).set('x-test-identity', identity)
}

/** How many files lie in the store. */
const storedFiles = () =>
  readdirSync(storageRoot, { recursive: true, withFileTypes: true }).filter((each) => each.isFile())
    .length

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-received-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, { files: new FileStore(storageRoot), scanner }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('an e-invoice taken in', () => {
  it('is kept byte for byte, and read from its original', async () => {
    const answer = await send(ublInvoice, 'Rechnung Müller.xml').expect(201)
    const { id } = answer.body as { id: string }

    expect(answer.body).toEqual({ id, already: false })

    const { body } = await get(`/received-invoices/${id}`).expect(200)

    expect(body).toMatchObject({
      id,
      fileName: 'Rechnung Müller.xml',
      fileSha256: createHash('sha256').update(ublInvoice).digest('hex'),
      container: 'xml',
      syntax: 'ubl',
      type: '380',
      number: 'RG-88123',
      sellerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
      issuedOn: '2026-12-01',
      dueOn: '2026-12-31',
      currency: 'EUR',
      grossCents: 15_245,
      payableCents: 10_245,
      findingCount: 0,
      findings: [],
      createdBy: 'test',
      sameNumber: [],
      invoice: { orderReference: 'B-17', lines: [{ netCents: 10_000 }, { netCents: 2_570 }] },
    })

    const original = await get(`/received-invoices/${id}/original`).parse(binary).expect(200)

    expect(original.body).toEqual(Buffer.from(ublInvoice))
    // Never in place: an XML may name a stylesheet that runs a script.
    expect(original.headers['content-disposition']).toMatch(/^attachment; /)
    expect(original.headers['content-type']).toBe('application/octet-stream')
  })

  it('is the PDF it came in, with the invoice read out of it', async () => {
    const empty = await PDFDocument.create()

    empty.addPage()

    const pdf = await zugferdPdf(
      await empty.save(),
      ciiInvoice(finalInvoice, 'en16931'),
      new Date('2026-12-19T12:00:00Z'),
    )
    const { id } = (await send(pdf, 'RE-3.pdf').expect(201)).body as { id: string }

    expect((await get(`/received-invoices/${id}`).expect(200)).body).toMatchObject({
      container: 'pdf',
      syntax: 'cii',
      number: finalInvoice.number,
      invoice: { seller: { name: 'Elektro Nord GmbH' } },
    })

    const original = await get(`/received-invoices/${id}/original`).parse(binary).expect(200)

    expect(original.body).toEqual(Buffer.from(pdf))
    expect(original.headers['content-type']).toBe('application/pdf')
  })

  it('is the one there was when the same file comes again, also twice at once', async () => {
    const file = ublInvoice.replace('RG-88123', 'RG-90001')
    const answers = await Promise.all([
      send(file, 'a.xml'),
      send(file, 'b.xml'),
      send(file, 'c.xml'),
    ])
    const bodies = answers.map((each) => each.body as { id: string; already: boolean })

    expect(new Set(bodies.map((each) => each.id)).size).toBe(1)
    expect(bodies.filter((each) => !each.already)).toHaveLength(1)
  })

  it('finds another file with the same number of the same seller', async () => {
    const first = (await send(ublInvoice.replace('RG-88123', 'RG-70 1'), 'per Mail.xml')).body as {
      id: string
    }
    const again = ublInvoice
      .replace('RG-88123', 'rg-701')
      .replace('DE123456789', 'DE 123 456 789')
      .replace('2026-12-01', '2026-12-02')
    const second = (await send(again, 'hochgeladen.xml')).body as { id: string; already: boolean }
    const other = (
      await send(
        ublInvoice.replace('RG-88123', 'RG-701').replace('DE123456789', 'DE111111111'),
        'x.xml',
      )
    ).body as { id: string }

    expect(second.already).toBe(false)
    expect((await get(`/received-invoices/${second.id}`)).body).toMatchObject({
      sameNumber: [{ id: first.id, issuedOn: '2026-12-01', grossCents: 15_245, currency: 'EUR' }],
    })
    expect((await get(`/received-invoices/${other.id}`)).body).toMatchObject({ sameNumber: [] })
  })

  it('is kept with what breaks a rule, named by its number', async () => {
    const wrong = ublCreditNote.replace(
      '>119.00</cbc:PayableAmount>',
      '>109.00</cbc:PayableAmount>',
    )
    const { id } = (await send(wrong, 'GS-210.xml').expect(201)).body as { id: string }
    const { body } = await get('/received-invoices').expect(200)
    const listed = (body as { invoices: { id: string }[] }).invoices.find((each) => each.id === id)

    expect(listed).toMatchObject({ type: '381', findingCount: 1 })
    expect((await get(`/received-invoices/${id}`).expect(200)).body).toMatchObject({
      findings: [
        {
          rule: 'BR-CO-16',
          text: 'Der Zahlbetrag ist mit 109,00 Euro angegeben, rechnerisch sind es 119,00 Euro.',
        },
      ],
    })
  })

  it('is held against the schema where it is CII, and kept all the same', async () => {
    const written = ciiInvoice(finalInvoice, 'xrechnung')
    const misplaced = written.replace(
      /(<ram:ID>RE-2026-0003<\/ram:ID>)(<ram:TypeCode>877<\/ram:TypeCode>)/,
      '$2$1',
    )

    expect(misplaced).not.toBe(written)

    const { id } = (await send(misplaced, 'verdreht.xml').expect(201)).body as { id: string }
    const { body } = await get(`/received-invoices/${id}`).expect(200)

    expect(body).toMatchObject({
      number: 'RE-2026-0003',
      findings: [
        {
          rule: 'Schema',
          text: expect.stringMatching(
            /^Die Datei hält das Schema von UN\/CEFACT CII nicht ein\. Zeile \d+: Element 'TypeCode'/,
          ) as string,
        },
      ],
    })
  })

  it('hands out a paper that came inside it, as what its bytes are', async () => {
    const { id } = (
      await send(
        ublInvoice
          .replace('RG-88123', 'RG-5512')
          // What the file says its paper is, is not what it is.
          .replace('mimeCode="application/pdf" filename="', 'mimeCode="text/csv" filename="../'),
        'x.xml',
      )
    ).body as { id: string }
    const paper = await get(`/received-invoices/${id}/attachments/0`).parse(binary).expect(200)

    expect(paper.body).toEqual(Buffer.from('%PDF-1.7\n'))
    expect(paper.headers['content-type']).toBe('application/pdf')
    expect(paper.headers['content-disposition']).toContain('lieferschein-5512.pdf')
    expect(paper.headers['content-disposition']).not.toContain('..')
    await get(`/received-invoices/${id}/attachments/1`).expect(404)
    await get(`/received-invoices/${id}/attachments/-1`).expect(404)
  })

  it('is listed with how much was found, and not with every sentence of it', async () => {
    const { invoices, scanned } = (await get('/received-invoices').expect(200)).body as {
      invoices: Record<string, unknown>[]
      scanned: boolean
    }

    expect(invoices.length).toBeGreaterThan(1)
    expect(invoices.every((each) => typeof each['findingCount'] === 'number')).toBe(true)
    expect(invoices.some((each) => Number(each['findingCount']) > 0)).toBe(true)
    expect(invoices.some((each) => 'findings' in each)).toBe(false)
    expect(scanned).toBe(true)
  })

  it('counts every finding, also those it does not keep', async () => {
    const many = ublCreditNote
      .replace('>GS-210<', '>GS-211<')
      .replace('<cac:TaxTotal>', `${'<cac:PaymentMeans></cac:PaymentMeans>'.repeat(102)}$&`)
    const { id } = (await send(many, 'GS-211.xml').expect(201)).body as { id: string }
    const { findingCount, findings } = (await get(`/received-invoices/${id}`).expect(200)).body as {
      findingCount: number
      findings: { rule: string; text: string }[]
    }

    expect(findingCount).toBe(102)
    expect(findings).toHaveLength(101)
    expect(findings[0]?.rule).toBe('BR-49')
    expect(findings.at(-1)?.text).toBe('Dazu 2 weitere.')
  })

  it('leaves neither the database nor whoever owns the table', async () => {
    await expect(
      admin.query(`update received_invoices set number = 'RG-1' where tenant_id = $1`, [north.id]),
    ).rejects.toThrow(/bleibt, wie sie angekommen ist/)
    await expect(
      admin.query('delete from received_invoices where tenant_id = $1', [north.id]),
    ).rejects.toThrow(/bleibt, wie sie angekommen ist/)
  })
})

describe('a file that is refused', () => {
  it('says why, and leaves nothing behind', async () => {
    const before = storedFiles()
    const listed = (await get('/received-invoices')).body as { invoices: unknown[] }

    expect((await send('<Bestellung/>', 'x.xml').expect(422)).body).toMatchObject({
      message: 'Die Datei ist XML, aber keine Rechnung in UBL oder CII.',
    })
    expect((await send('', 'leer.xml').expect(400)).body).toMatchObject({
      message: 'Die Datei ist leer.',
    })
    expect((await send(`${ublInvoice}<!-- EICAR -->`, 'x.xml').expect(422)).body).toMatchObject({
      message: expect.stringContaining('Eicar-Test') as string,
    })
    // The scanner sees a paper inside the invoice as text; it is scanned as the
    // file somebody will open.
    const infected = Buffer.from('EICAR').toString('base64')

    expect(
      (
        await send(
          ublInvoice.replace(/(<cbc:EmbeddedDocumentBinaryObject[^>]*>)[^<]*/, `$1${infected}`),
          'x.xml',
        ).expect(422)
      ).body,
    ).toMatchObject({ message: expect.stringContaining('Eicar-Test') as string })
    expect(storedFiles()).toBe(before)
    expect(
      ((await get('/received-invoices')).body as { invoices: unknown[] }).invoices,
    ).toHaveLength(listed.invoices.length)
  })
})

describe('who may', () => {
  it('take one in and read it: the owner, the office and the bookkeeping, not a technician', async () => {
    const { id } = (await send(ublInvoice, 'Rechnung.xml')).body as { id: string }

    for (const role of ['owner', 'office', 'bookkeeping'] as const) {
      await get('/received-invoices', as(north.id, role)).expect(200)
      await send(ublInvoice, 'Rechnung.xml', as(north.id, role)).expect(201)
    }

    for (const path of ['', `/${id}`, `/${id}/original`, `/${id}/attachments/0`]) {
      await get(`/received-invoices${path}`, as(north.id, 'technician')).expect(403)
    }

    await send(ublInvoice, 'Rechnung.xml', as(north.id, 'technician')).expect(403)
  })

  it('sees only what its own business received', async () => {
    const { id } = (await send(ublInvoice, 'Rechnung.xml')).body as { id: string }
    const other = as(south.id, 'owner')

    expect((await get('/received-invoices', other)).body).toEqual({
      invoices: [],
      more: false,
      scanned: true,
    })

    for (const path of ['', '/original', '/attachments/0']) {
      await get(`/received-invoices/${id}${path}`, other).expect(404)
    }

    // The same file is another invoice there, taken in for the first time.
    expect((await send(ublInvoice, 'Rechnung.xml', other).expect(201)).body).toMatchObject({
      already: false,
    })
  })

  it('asks for something that is there', async () => {
    await get('/received-invoices/keine').expect(404)
    await get(`/received-invoices/${newId<'received-invoice'>()}`).expect(404)
    await get('/received-invoices?page=-1').expect(400)
  })
})

describe('the name of a file', () => {
  it('is the last part of what came, readable and never empty', () => {
    expect(
      [
        'Rechnung%20M%C3%BCller.xml',
        '..%2F..%2Fetc%2Fpasswd',
        'C:%5CUsers%5Clena%5CRE.pdf',
        'a%0D%0Ab.xml',
        '%E0%A4%A.xml',
        '',
        undefined,
      ].map(receivedFileName),
    ).toEqual([
      'Rechnung Müller.xml',
      'passwd',
      'RE.pdf',
      'ab.xml',
      '%E0%A4%A.xml',
      'Rechnung',
      'Rechnung',
    ])
    expect(receivedFileName('x'.repeat(400))).toHaveLength(255)
  })
})
