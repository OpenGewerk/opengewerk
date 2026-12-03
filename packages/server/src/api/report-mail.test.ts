import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { berlinClock, signedContentFingerprint, type TenantId } from '@opengewerk/domain'
import {
  Database,
  FileStore,
  type MailTransport,
  newId,
  type OutgoingMail,
  type Renderer,
  smtpTransport,
  UploadLimits,
} from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { aMailServer, testKey } from '@opengewerk/platform-server/testing'

import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  whileDeleting,
} from '../database/test-database.js'
import { ensureShippedInstructions } from '../documents/instructions.js'
import { documentAttachments } from '../mail/attachments.js'
import { runMailCycle } from '../mail/worker.js'
import { documentToCustomer, signedDocument } from '../notifications/notify.js'
import { ApiModule } from './api.module.js'
import { DocumentFiles } from './document-files.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * A report signed on site goes to the customer who signed it, where the
 * business wants that. Asked for by Moritz on 22.09.2026: the setting decides,
 * on the day of the signature, and the job sends the PDF of the signed report
 * a moment after it arrived. A delivery note its recipient signs goes the same
 * way, by a setting of its own (#299, Moritz on 31.10.2026).
 */

/** Wants signed reports and delivery notes sent, and has for a while. */
const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
/** Wants signed reports sent, and delivery notes not. */
const east = { id: newId<'tenant'>() as TenantId, name: 'Elektro Ost' }
/** Has never switched it on. */
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd' }
/** Switches it on tomorrow, after the reports here are signed. */
const west = { id: newId<'tenant'>() as TenantId, name: 'Elektro West' }

type Business = typeof north

/**
 * Signed five minutes ago and sent a moment later, on the real clock. A
 * message waits for its first attempt from the time the database wrote it,
 * so a clock of its own would have to agree with the database's anyway.
 */
const signedAt = new Date(Date.now() - 5 * 60_000)
const signedOn = berlinClock(signedAt).day
const tomorrow = new Date(`${signedOn}T12:00:00Z`)

tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)

function german(day: string): string {
  const [year, month, date] = day.split('-')

  return `${date ?? ''}.${month ?? ''}.${year ?? ''}`
}

function aMomentLater(): Date {
  return new Date(Date.now() + 1_000)
}

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let files: DocumentFiles

const printed = new TextEncoder().encode('%PDF-1.7 unterschriebener Regiebericht')
const standIn: Renderer = () => Promise.resolve(printed)

const scribble = 'M100,300L200,120L300,280L400,100M520,260L640,180L760,240'

function http() {
  return request(app.getHttpServer())
}

type Values = Record<string, string | number | boolean | null>

function creating(entity: string, recordId: string, values: Values) {
  return {
    id: newId<'operation'>(),
    entity,
    recordId,
    kind: 'create',
    baseVersion: null,
    patches: Object.entries(values).map(([field, to]) => ({ field, from: null, to })),
    recordedAt: new Date().toISOString(),
  }
}

async function customerAndJob(
  business: Business,
  email: string | null,
): Promise<{ customerId: string; jobId: string }> {
  const customer = await http()
    .post('/customers')
    .set('x-test-identity', as(business.id, 'office'))
    .send({ kind: 'private', name: 'Familie Berg', ...invoiceable, email })
    .expect(201)
  const customerId = (customer.body as { id: string }).id

  const job = await http()
    .post('/jobs')
    .set('x-test-identity', as(business.id, 'office'))
    .send({ customerId, kind: 'service', designation: 'Sicherungen Keller' })
    .expect(201)

  return { customerId, jobId: (job.body as { id: string }).id }
}

/** A report written and signed on a device, the way #73 has it arrive. */
async function signedReport(business: Business, email: string | null = 'berg@example.org') {
  const { customerId, jobId } = await customerAndJob(business, email)
  const id = newId<'document'>()
  const introText = 'Zwei Leitungsschutzschalter im Keller getauscht.'
  const line = {
    id: newId<'document-line'>(),
    position: 1,
    designation: 'Arbeitszeit',
    quantityMilli: 2500,
    unit: 'hour',
  }

  const pushed = await http()
    .post('/sync')
    .set('x-test-identity', as(business.id, 'technician'))
    .send({
      deviceId: 'handy-im-keller',
      operations: [
        creating('documents', id, {
          customerId,
          jobId,
          kind: 'time_and_material_report',
          documentDate: signedOn,
          introText,
        }),
        creating('document_lines', line.id, {
          documentId: id,
          kind: 'item',
          position: line.position,
          designation: line.designation,
          quantityMilli: line.quantityMilli,
          unit: line.unit,
          unitPriceCents: 0,
        }),
        creating('document_signatures', newId<'document-signature'>(), {
          documentId: id,
          signerName: 'Erika Berg',
          signedAt: signedAt.toISOString(),
          deviceInfo: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile',
          path: scribble,
          contentFingerprint: signedContentFingerprint({
            subject: null,
            documentDate: signedOn,
            customerId,
            jobId,
            introText,
            lines: [{ ...line, kind: 'item', description: null, unit: 'hour' }],
          }),
        }),
      ],
    })
    .expect(201)

  expect(
    (pushed.body as { receipts: { outcome: string }[] }).receipts.map((receipt) => receipt.outcome),
  ).toEqual(['applied', 'applied', 'applied'])

  return id
}

/**
 * A delivery note out of an issued order confirmation, signed by whoever
 * received the goods on a device (#299). The note is dated the day it is
 * made, which is not the day of the signature in the first minutes after
 * midnight (#1069).
 */
async function signedDeliveryNote(business: Business) {
  const office = as(business.id, 'office')
  const { customerId, jobId } = await customerAndJob(business, 'berg@example.org')
  const confirmation = await http()
    .post('/documents')
    .set('x-test-identity', office)
    .send({ customerId, jobId, kind: 'order_confirmation', documentDate: signedOn })
    .expect(201)
  const confirmationId = (confirmation.body as { id: string }).id

  await http()
    .post(`/documents/${confirmationId}/lines`)
    .set('x-test-identity', office)
    .send({
      designation: 'LS-Schalter B16',
      quantityMilli: 3000,
      unit: 'piece',
      unitPriceCents: 890,
    })
    .expect(201)
  await http().post(`/documents/${confirmationId}/issue`).set('x-test-identity', office).send({})

  const note = await http()
    .post(`/documents/${confirmationId}/successors`)
    .set('x-test-identity', office)
    .send({ kind: 'delivery_note' })
    .expect(201)
  const head = note.body as {
    id: string
    subject: string | null
    documentDate: string
    jobId: string | null
  }
  const id = head.id
  const lines = (
    await http().get(`/documents/${id}/lines`).set('x-test-identity', office).expect(200)
  ).body as {
    id: string
    position: number
    kind: 'item' | 'title'
    designation: string
    description: string | null
    quantityMilli: number
    unit: 'piece'
  }[]

  const pushed = await http()
    .post('/sync')
    .set('x-test-identity', as(business.id, 'technician'))
    .send({
      deviceId: 'handy-im-keller',
      operations: [
        creating('document_signatures', newId<'document-signature'>(), {
          documentId: id,
          signerName: 'Thomas Brenner',
          signedAt: signedAt.toISOString(),
          deviceInfo: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile',
          path: scribble,
          contentFingerprint: signedContentFingerprint({
            subject: head.subject,
            documentDate: head.documentDate,
            customerId,
            jobId: head.jobId,
            introText: null,
            lines: lines.map(
              ({ id, position, kind, designation, description, quantityMilli, unit }) => ({
                id,
                position,
                kind,
                designation,
                description,
                quantityMilli,
                unit,
              }),
            ),
          }),
        }),
      ],
    })
    .expect(201)

  expect(
    (pushed.body as { receipts: { outcome: string }[] }).receipts.map((receipt) => receipt.outcome),
  ).toEqual(['applied'])

  return { id, documentDate: head.documentDate }
}

function recording() {
  const sent: OutgoingMail[] = []
  const transport: MailTransport = {
    send: (mail) => {
      sent.push(mail)

      return Promise.resolve()
    },
    verify: () => Promise.resolve(),
    close: () => undefined,
  }

  return { sent, transport }
}

function cycle(transport: MailTransport, now: Date = aMomentLater()) {
  return runMailCycle({
    database,
    connect: () => transport,
    key: testKey,
    origin: 'https://opengewerk.example.de',
    attachments: documentAttachments(files),
    now: () => now,
  })
}

async function switchedOn(business: Business, from: string, key = 'report.mail_on_signature') {
  await http()
    .post('/settings/parameters')
    .set('x-test-identity', as(business.id, 'owner'))
    .send({ key, from, value: 1, note: null })
    .expect(201)
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()

  for (const business of [north, south, west, east]) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [
      business.id,
      business.name,
    ])
  }

  await readyToInvoice(admin, north.id, south.id, west.id, east.id)

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-report-mail-'))
  for (const [tenant, from] of [
    [north, 'rechnung@nord.example.de'],
    [south, 'buero@sued.example.de'],
    [west, 'buero@west.example.de'],
    [east, 'buero@ost.example.de'],
  ] as const) {
    await aMailServer(admin, tenant.id, { from })
  }

  database = Database.connect(applicationDatabaseUrl())

  const store = new FileStore(storageRoot)

  files = new DocumentFiles(database, store, standIn, new UploadLimits(store))

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: store,
        renderer: standIn,
        mail: { origin: 'https://opengewerk.example.de', key: testKey, connect: smtpTransport },
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.init()

  await switchedOn(north, '2026-01-01')
  await switchedOn(north, '2026-01-01', 'delivery_note.mail_on_signature')
  await switchedOn(west, tomorrow.toISOString().slice(0, 10))
  await switchedOn(east, '2026-01-01')
})

beforeEach(async () => {
  // What earlier tests left waiting is taken off the queue, so that what one
  // pass did belongs to the test looking at it. Marked rather than deleted:
  // the rows are what tells the job a report was already told, and without
  // them it would find every earlier report again.
  await admin.query(
    "update mail_outbox set status = 'sent', sent_at = now() where status = 'pending'",
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('a report signed on site', () => {
  it('goes to the customer who signed it, with its PDF, a moment after it arrived', async () => {
    const report = await signedReport(north)
    const post = recording()

    expect(await cycle(post.transport)).toMatchObject({ written: 1, sent: 1 })

    const [mail] = post.sent

    expect(mail?.to).toEqual({ name: 'Familie Berg', address: 'berg@example.org' })
    expect(mail?.subject).toBe(`Regiebericht vom ${german(signedOn)} von Elektro Nord GmbH`)
    expect(mail?.text).toContain(
      `im Anhang erhalten Sie den Regiebericht vom ${german(signedOn)}, den Sie am ` +
        `${german(signedOn)} unterschrieben haben.`,
    )
    expect(mail?.attachments.map((file) => file.filename)).toEqual([
      'Regiebericht unterschrieben.pdf',
    ])
    expect(Buffer.from(mail?.attachments[0]?.content ?? []).equals(Buffer.from(printed))).toBe(true)
    // Whose it is, for the deletion of the customer and the pass that sends it.
    expect(
      (
        await admin.query(
          `select o.customer_id = d.customer_id as theirs from mail_outbox o
             join documents d on d.id = o.document_id where o.document_id = $1`,
          [report],
        )
      ).rows,
    ).toEqual([{ theirs: true }])
  })

  it('goes once', async () => {
    await signedReport(north)
    const post = recording()

    await cycle(post.transport)

    expect(await cycle(post.transport, new Date(Date.now() + 60_000))).toMatchObject({
      written: 0,
      sent: 0,
    })
    expect(post.sent).toHaveLength(1)
  })

  it('stays with the office where the business has not switched it on', async () => {
    await signedReport(south)

    expect(await cycle(recording().transport)).toMatchObject({ written: 0 })
  })

  it('is not sent for a signature from before the day it is switched on', async () => {
    await signedReport(west)

    expect(await cycle(recording().transport)).toMatchObject({ written: 0 })
  })

  it('is not written to a customer deleted before the pass looked at it (#1065)', async () => {
    const report = await signedReport(north)
    const { rows } = await admin.query<{ customer_id: string }>(
      'select customer_id from documents where id = $1',
      [report],
    )

    await http()
      .delete(`/customers/${rows[0]?.customer_id ?? ''}`)
      .set('x-test-identity', as(north.id, 'office'))
      .expect(200)

    expect(await cycle(recording().transport)).toMatchObject({ written: 0, sent: 0 })
  })

  it('waits for an address, and the office can send it by hand once there is one', async () => {
    const id = await signedReport(north, null)
    const post = recording()

    expect(await cycle(post.transport)).toMatchObject({ written: 0 })

    await http()
      .post(`/documents/${id}/mail`)
      .set('x-test-identity', as(north.id, 'office'))
      .send({ to: 'erika.berg@example.org' })
      .expect(202)

    expect(await cycle(post.transport)).toMatchObject({ sent: 1 })
    expect(post.sent[0]?.to.address).toBe('erika.berg@example.org')
    expect(post.sent[0]?.attachments[0]?.filename).toBe('Regiebericht unterschrieben.pdf')
  })

  // The pass looks at it every minute until the office sends it by hand, and
  // without an address nothing goes out to make them for.
  it('makes no shipped instructions while its customer has no address', async () => {
    const id = await signedReport(north, null)

    await admin.query('delete from instructions where tenant_id = $1', [north.id])

    try {
      expect(
        await signedDocument(database, north.id, {
          kind: 'report_signed',
          documentId: id as never,
        }),
      ).toEqual([])
      expect(
        (
          await admin.query<{ n: number }>(
            'select count(*)::int as n from instructions where tenant_id = $1',
            [north.id],
          )
        ).rows,
      ).toEqual([{ n: 0 }])
    } finally {
      // The other tests find them as a business does that looked once.
      await database.forTenant({ tenantId: north.id, reason: 'test' }, (tx) =>
        ensureShippedInstructions(tx, north.id),
      )
    }
  })
})

describe('a report signed on site whose customer gets an address meanwhile', () => {
  // The address comes the moment the preparation found none: the mail of
  // this pass would make the instructions itself, in its own transaction.
  it('waits for the next pass, making no instructions', async () => {
    const id = await signedReport(north, null)
    const { rows } = await admin.query<{ customer_id: string }>(
      'select customer_id from documents where id = $1',
      [id],
    )
    const customerId = rows[0]?.customer_id
    let calls = 0
    const entering = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'forTenant') {
          return Reflect.get(target, property, receiver) as unknown
        }

        return async (...given: Parameters<typeof database.forTenant>) => {
          const result: unknown = await target.forTenant(...given)

          calls += 1

          if (calls === 1) {
            await admin.query("update customers set email = 'berg@example.org' where id = $1", [
              customerId,
            ])
          }

          return result
        }
      },
    })

    await admin.query('delete from instructions where tenant_id = $1', [north.id])

    try {
      expect(
        await signedDocument(entering, north.id, {
          kind: 'report_signed',
          documentId: id as never,
        }),
      ).toEqual([])
      expect(
        (
          await admin.query<{ n: number }>(
            'select count(*)::int as n from instructions where tenant_id = $1',
            [north.id],
          )
        ).rows,
      ).toEqual([{ n: 0 }])
    } finally {
      // The other tests find them as a business does that looked once.
      await database.forTenant({ tenantId: north.id, reason: 'test' }, (tx) =>
        ensureShippedInstructions(tx, north.id),
      )
    }

    // The next pass sends it.
    expect(
      await signedDocument(database, north.id, { kind: 'report_signed', documentId: id as never }),
    ).toHaveLength(1)
  })
})

describe('a delivery note signed on site (#299)', () => {
  it('goes to the customer, naming who received the goods, with its PDF', async () => {
    const note = await signedDeliveryNote(north)
    const post = recording()

    expect(await cycle(post.transport)).toMatchObject({ written: 1, sent: 1 })

    const [mail] = post.sent

    expect(mail?.to).toEqual({ name: 'Familie Berg', address: 'berg@example.org' })
    expect(mail?.subject).toBe(
      `Lieferschein vom ${german(note.documentDate)} von Elektro Nord GmbH`,
    )
    expect(mail?.text).toContain(
      `im Anhang erhalten Sie den Lieferschein vom ${german(note.documentDate)}. Den Empfang hat ` +
        `Thomas Brenner am ${german(signedOn)} unterschrieben.`,
    )
    expect(mail?.attachments.map((file) => file.filename)).toEqual([
      'Lieferschein unterschrieben.pdf',
    ])
  })

  it('stays with the office where only signed reports are sent', async () => {
    await signedDeliveryNote(east)

    expect(await cycle(recording().transport)).toMatchObject({ written: 0 })
  })
})

describe('the mail settings of the instance', () => {
  it('say whether a mail server is set up, and from which address', async () => {
    const answer = await http()
      .get('/settings/mail')
      .set('x-test-identity', as(north.id, 'office'))
      .expect(200)

    expect(answer.body).toEqual({ configured: true, from: 'rechnung@nord.example.de' })
  })

  it('say so when none is', async () => {
    const built = await Test.createTestingModule({
      imports: [ApiModule.create(database, identities, { renderer: standIn })],
    }).compile()
    const silent = built.createNestApplication()

    await silent.init()

    try {
      const answer = await request(silent.getHttpServer())
        .get('/settings/mail')
        .set('x-test-identity', as(north.id, 'office'))
        .expect(200)

      expect(answer.body).toEqual({ configured: false, from: null })
    } finally {
      await silent.close()
    }
  })
})

describe('a report signed on site while its customer is deleted (GHSA-rwx6-q8x4-7q47)', () => {
  it('is not written when the deletion ran while it was', async () => {
    const report = await signedReport(north)
    // The shipped instructions are there before the deletion begins, as
    // in any business somebody looked at them in: the test is about the mail.
    await database.forTenant({ tenantId: north.id, reason: 'test' }, (tx) =>
      ensureShippedInstructions(tx, north.id),
    )
    const { rows } = await admin.query<{ customer_id: string }>(
      'select customer_id from documents where id = $1',
      [report],
    )
    const deletion = {
      text: 'update customers set deleted_at = now() where id = $1',
      values: [rows[0]?.customer_id],
    }

    await whileDeleting(admin, north.id, deletion, () => cycle(recording().transport))

    expect(
      (await admin.query('select id from mail_outbox where document_id = $1', [report])).rows,
    ).toEqual([])
  })

  it('is not written when an erasure under the deletion concept ran while it was', async () => {
    const report = await signedReport(north)
    await database.forTenant({ tenantId: north.id, reason: 'test' }, (tx) =>
      ensureShippedInstructions(tx, north.id),
    )
    const { rows } = await admin.query<{ customer_id: string }>(
      'select customer_id from documents where id = $1',
      [report],
    )
    // The line of the erasure alone, without the emptying that sets
    // deleted_at after it: the address still stands while the mail is written.
    const erasure = {
      text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ($1, 'customer', $2, 'Kunde', false, 0, 'lena')`,
      values: [north.id, rows[0]?.customer_id],
    }

    await whileDeleting(admin, north.id, erasure, () => cycle(recording().transport))

    expect(
      (await admin.query('select id from mail_outbox where document_id = $1', [report])).rows,
    ).toEqual([])
  })

  // A business that has not every shipped instruction yet: the writers make
  // them in a transaction of their own before the mail, so that the mail holds
  // no write locks while it waits for a customer an erasure locked first.
  it.each([['by itself'], ['by hand']])(
    'is not written %s beside an erasure that locks the customer first, while an instruction is missing',
    async (way) => {
      const report = await signedReport(north)
      const { rows } = await admin.query<{ customer_id: string }>(
        'select customer_id from documents where id = $1',
        [report],
      )
      const customerId = rows[0]?.customer_id

      await admin.query('delete from instructions where tenant_id = $1', [north.id])

      try {
        // As `eraseCustomers` does: the customer first, the line of the
        // erasure after.
        expect(
          await whileDeleting(
            admin,
            north.id,
            { text: 'select id from customers where id = $1 for update', values: [customerId] },
            () =>
              way === 'by itself'
                ? signedDocument(database, north.id, {
                    kind: 'report_signed',
                    documentId: report as never,
                  })
                : documentToCustomer(database, north.id, {
                    kind: 'document',
                    documentId: report as never,
                    request: `by-hand-${report}`,
                    to: { address: 'berg@example.org', name: 'Erika Berg' },
                    attachment: 'pdf',
                    // Somebody of the office, as `as` names them.
                    requestedBy: 'test',
                  }),
            {
              text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
               values ($1, 'customer', $2, 'Kunde', false, 0, 'lena')`,
              values: [north.id, customerId],
            },
          ),
        ).toEqual([])
      } finally {
        // The other tests find them as a business does that looked once.
        await database.forTenant({ tenantId: north.id, reason: 'test' }, (tx) =>
          ensureShippedInstructions(tx, north.id),
        )
      }

      expect(
        (await admin.query('select id from mail_outbox where document_id = $1', [report])).rows,
      ).toEqual([])
    },
  )
})
