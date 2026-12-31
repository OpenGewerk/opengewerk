import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  instructionSheetsFingerprint,
  type InstructionSheet,
  type JobId,
  type TenantId,
} from '@opengewerk/domain'
import {
  claimMinutes,
  Database,
  FileStore,
  type MailTransport,
  newId,
  type OutgoingMail,
  type PrintJob,
  type Renderer,
  UploadLimits,
} from '@opengewerk/platform-server'
import { aMailServer, testKey } from '@opengewerk/platform-server/testing'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  whileDeleting,
} from '../database/test-database.js'
import {
  documentAttachments,
  reassignedCustomerMail,
  withCallInstructions,
} from '../mail/attachments.js'
import { runMailCycle } from '../mail/worker.js'
import { callInstructionsMail, signedEarlyStartMail } from '../notifications/call-mail.js'
import { restrictedCustomerRefusal } from '../privacy/customer-erasure.js'
import { legacyInstructionsFingerprint, unsignedWording } from '../service-calls/instructions.js'
import { ApiModule } from './api.module.js'
import { fingerprintAsHeld } from './test-signing.js'
import { holdQuery } from './test-hold.js'
import { DocumentFiles } from './document-files.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'
import { changed, created, push } from './test-structure.js'

/**
 * Service calls (#292): the instructions a consumer gets without a quote, the
 * request for an early start signed at the door and what it was signed under,
 * the instructions by mail, by themselves after a signature and from the
 * office for a call on the phone, the invoice made on site out of a signed
 * report, and the mark of an urgent repair.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot = ''
let files: DocumentFiles

const printed: PrintJob[] = []
const standIn: Renderer = (job) => {
  printed.push(job)

  return Promise.resolve(new TextEncoder().encode('%PDF-1.7 Belehrungen'))
}

const office = (tenant: TenantId = north.id) => as(tenant, 'office')
const technician = (tenant: TenantId = north.id) => as(tenant, 'technician')
const scribble = 'M100,300L200,120L300,280L400,100'

function http() {
  return request(app.getHttpServer())
}

async function post(path: string, body: Record<string, unknown>, who = office()) {
  const answer = await http().post(path).set('x-test-identity', who).send(body).expect(201)

  return String((answer.body as { id: string }).id)
}

interface View {
  readonly refusal: string | null
  readonly urgentRepair: boolean
  readonly email: string | null
  readonly sheets: readonly InstructionSheet[]
  readonly request: string | null
  readonly gaps: readonly string[]
  readonly fingerprint: string
  readonly signed: readonly { id: string; signerName: string }[]
  readonly mails: readonly { to: string; status: string; withRequest: boolean }[]
}

async function instructions(jobId: string, who = technician()): Promise<View> {
  const answer = await http()
    .get(`/jobs/${jobId}/instructions`)
    .set('x-test-identity', who)
    .expect(200)

  return answer.body as View
}

/**
 * A moment between the check of a request for an early start and its write,
 * for the test that changes the settings in it. Empty, the check is the
 * check as it is.
 */
const between = vi.hoisted(() => ({ check: null as (() => Promise<void>) | null }))

vi.mock('../service-calls/instructions.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../service-calls/instructions.js')>()

  return {
    ...original,
    earlyStartArrival: async (...args: Parameters<typeof original.earlyStartArrival>) => {
      const arrival = await original.earlyStartArrival(...args)
      const moment = between.check

      between.check = null
      await moment?.()

      return arrival
    },
  }
})

const owner = () => as(north.id, 'owner')

/** The id of one of the instructions in the settings, by its template. */
async function instructionId(template: string): Promise<string> {
  const entry = (
    (await http().get('/settings/instructions').set('x-test-identity', owner()).expect(200))
      .body as { id: string; template: string | null }[]
  ).find((each) => each.template === template)

  return entry?.id ?? ''
}

/**
 * Words the owner gives one of the instructions in the settings, for as long
 * as `during` runs, and the shipped ones again afterwards.
 */
async function reworded(template: string, body: string, during: () => Promise<void>) {
  const id = await instructionId(template)

  await http()
    .patch(`/settings/instructions/${id}`)
    .set('x-test-identity', owner())
    .send({ body })
    .expect(200)

  try {
    await during()
  } finally {
    await http()
      .post(`/settings/instructions/${id}/restore`)
      .set('x-test-identity', owner())
      .expect(201)
  }
}

/** A call: a customer, a job, a consumer and a service call unless said otherwise. */
async function aCall(
  options: {
    kind?: 'service' | 'project'
    isBusiness?: boolean
    email?: string | null
    tenant?: TenantId
    urgentRepair?: boolean
    emergencyAt?: string
    named?: readonly [number, number]
    /** The tax the amount was named with (#1083). */
    namedVat?: number
  } = {},
) {
  const who = office(options.tenant)
  const customer = await post(
    '/customers',
    {
      kind: options.isBusiness ? 'business' : 'private',
      name: options.isBusiness ? 'Schreinerei Lutz' : 'Klaus Lehmann',
      isBusiness: options.isBusiness ?? false,
      email: options.email === undefined ? 'klaus.lehmann@example.com' : options.email,
      ...invoiceable,
    },
    who,
  )
  const job = await post(
    '/jobs',
    {
      customerId: customer,
      kind: options.kind ?? 'service',
      designation: 'Sicherung Küche löst aus',
      urgentRepair: options.urgentRepair ?? false,
      ...(options.emergencyAt ? { emergencyAt: options.emergencyAt } : {}),
      ...(options.named
        ? {
            emergencyNamedFlatCents: options.named[0],
            emergencyNamedBasisPoints: options.named[1],
            ...(options.namedVat === undefined
              ? {}
              : { emergencyNamedVatBasisPoints: options.namedVat }),
          }
        : {}),
    },
    who,
  )

  return { customer, job }
}

function aRequest(jobId: string, fingerprint: string, fields: Record<string, unknown> = {}) {
  const id = newId<'early-start-request'>()

  return {
    id,
    operation: created('early_start_requests', id, {
      jobId,
      signerName: 'Klaus Lehmann',
      signedAt: new Date().toISOString(),
      deviceInfo: 'Firefox auf Android',
      path: scribble,
      contentFingerprint: fingerprint,
      ...fields,
    }),
  }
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

/** A pass of the worker, `ahead` minutes after now. */
function cycle(transport: MailTransport, ahead = 0) {
  return runMailCycle({
    database,
    connect: () => transport,
    key: testKey,
    origin: 'https://opengewerk.example.de',
    attachments: withCallInstructions(files, database, documentAttachments(files)),
    now: () => new Date(Date.now() + 1_000 + ahead * 60_000),
  })
}

/** A report written on a device and signed there by the customer, the way #73 has it arrive. */
async function aSignedReport(customerId: string, jobId: string) {
  const report = await post(
    '/documents',
    { customerId, jobId, kind: 'time_and_material_report', documentDate: '2026-11-03' },
    technician(),
  )

  await post(
    `/documents/${report}/lines`,
    { designation: 'Arbeitszeit', quantityMilli: 1500, unit: 'hour', unitPriceCents: 0 },
    technician(),
  )

  const fingerprint = await fingerprintAsHeld(admin, report)
  const sent = await push(app, technician(), [
    created('document_signatures', newId<'document-signature'>(), {
      documentId: report,
      signerName: 'Klaus Lehmann',
      signedAt: new Date().toISOString(),
      deviceInfo: null,
      path: scribble,
      contentFingerprint: fingerprint,
    }),
  ])

  expect(sent.receipts.map((receipt) => receipt.outcome)).toEqual(['applied'])

  return report
}

async function statusOf(documentId: string) {
  const { rows } = await admin.query<{ status: string; number: string | null }>(
    'select status, number from documents where id = $1',
    [documentId],
  )

  return rows[0]
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  // North has a letterhead and a mail server, south has neither.
  await readyToInvoice(admin, north.id)
  await aMailServer(admin, north.id, { from: 'info@nord.example.de' })

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-service-calls-'))
  database = Database.connect(applicationDatabaseUrl())

  const store = new FileStore(storageRoot)

  files = new DocumentFiles(database, store, standIn, new UploadLimits(store))

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: store,
        renderer: standIn,
        mail: {
          origin: 'https://opengewerk.example.de',
          key: testKey,
          connect: () => recording().transport,
        },
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

beforeEach(async () => {
  // What earlier tests left waiting is taken off the queue, marked and not
  // deleted: the rows tell the job a request was told already.
  await admin.query(
    "update mail_outbox set status = 'sent', sent_at = now() where status = 'pending'",
  )
  printed.length = 0
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the instructions of a service call (#292)', () => {
  it('are the four shipped ones in the business wording, filled in, with the request to sign on a device', async () => {
    const { job } = await aCall()
    const view = await instructions(job)

    expect(view.refusal).toBeNull()
    expect(view.sheets.map((sheet) => sheet.template)).toEqual([
      'withdrawal',
      'withdrawal_notes',
      'withdrawal_form',
      'early_start',
    ])
    expect(view.sheets[0]?.text).toContain('Elektro Nord GmbH')
    expect(view.sheets[0]?.text).toContain('040 123456')
    expect(view.request).toMatch(
      /^Ich verlange ausdrücklich, dass Elektro Nord GmbH mit der Ausführung/,
    )
    expect(view.request).not.toContain('___')
    expect(view.fingerprint).toBe(instructionSheetsFingerprint(view.sheets, view.request))
    expect(view.gaps).toEqual([])
    expect(view.email).toBe('klaus.lehmann@example.com')
  })

  it('are none for a project, which has its quote, or for a business, which has no right of withdrawal', async () => {
    const project = await aCall({ kind: 'project' })
    const business = await aCall({ isBusiness: true })

    expect((await instructions(project.job)).refusal).toContain('für einen Serviceeinsatz')
    expect((await instructions(project.job)).sheets).toEqual([])
    expect((await instructions(business.job)).refusal).toContain('kein Widerrufsrecht')
  })

  it('are not found for what is no job, and not a fault of the database', async () => {
    await http()
      .get('/jobs/kein-auftrag/instructions')
      .set('x-test-identity', technician())
      .expect(404)
    await http()
      .get('/jobs/kein-auftrag/instructions/pdf')
      .set('x-test-identity', office())
      .expect(422)
  })

  it('say what the letterhead lacks before they can go out', async () => {
    const { job } = await aCall({ tenant: south.id })
    const view = await instructions(job, technician(south.id))

    expect(view.gaps.join(' ')).toContain('Briefkopf')
  })

  it('show the mark of an urgent repair, which the office sets and a technician does not', async () => {
    const { job } = await aCall({ urgentRepair: true })

    expect((await instructions(job)).urgentRepair).toBe(true)

    const refused = await push(
      app,
      technician(),
      [changed('jobs', job, { urgentRepair: { from: true, to: false } })],
      400,
    )

    expect(refused.message).toContain('darf dieser Zugang nicht')

    const { rows } = await admin.query('select urgent_repair from jobs where id = $1', [job])

    expect(rows).toEqual([{ urgent_repair: true }])
  })
})

describe('a request for an early start signed at the door', () => {
  it('lands from the technician with what it was signed under, on whose device', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)
    const sent = await push(app, technician(), [signed.operation])

    expect(sent.receipts.map((receipt) => receipt.outcome)).toEqual(['applied'])

    const { rows } = await admin.query(
      'select job_id, signer_name, created_by from early_start_requests where id = $1',
      [signed.id],
    )

    expect(rows).toEqual([{ job_id: job, signer_name: 'Klaus Lehmann', created_by: 'test' }])
    expect((await instructions(job)).signed.map((row) => row.signerName)).toEqual(['Klaus Lehmann'])
  })

  it('is refused as a conflict when the wording changed while the customer read it', async () => {
    const { job } = await aCall()
    const sent = await push(app, technician(), [aRequest(job, 'fnv1a32:00000000:0').operation])

    expect(
      sent.receipts.map((receipt) => [receipt.outcome, receipt.reason, receipt.fields]),
    ).toEqual([['conflict', 'changed_elsewhere', ['contentFingerprint']]])
  })

  it('is refused as a conflict for a job that is no service call for a consumer', async () => {
    const consumer = await aCall()
    const { fingerprint } = await instructions(consumer.job)
    const project = await aCall({ kind: 'project' })
    const sent = await push(app, technician(), [aRequest(project.job, fingerprint).operation])

    expect(
      sent.receipts.map((receipt) => [receipt.outcome, receipt.reason, receipt.fields]),
    ).toEqual([['conflict', 'changed_elsewhere', ['jobId']]])
  })

  it('is refused by the database for a project, whichever way it comes in', async () => {
    const project = await aCall({ kind: 'project' })
    const inserting = database.forTenant({ tenantId: north.id }, (tx) =>
      tx.execute(sql`insert into early_start_requests
          (tenant_id, job_id, signer_name, signed_at, path, content_fingerprint)
          values (${north.id}, ${project.job}, 'Klaus Lehmann', now(), ${scribble}, 'x')`),
    )

    const refused = await inserting.then(
      () => null,
      (error: unknown) => (error as { cause?: { message?: string; code?: string } }).cause,
    )

    expect(refused).toMatchObject({
      code: 'OG014',
      message: expect.stringContaining('nur bei einem Serviceeinsatz für einen Verbraucher'),
    })
  })

  it('needs a name and a signature', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const nameless = await push(
      app,
      technician(),
      [aRequest(job, fingerprint, { signerName: ' ' }).operation],
      400,
    )

    expect(nameless.message).toContain('Name')

    const unsigned = await push(
      app,
      technician(),
      [aRequest(job, fingerprint, { path: 'kritzel' }).operation],
      400,
    )

    expect(unsigned.message).toContain('Unterschrift')
  })

  it('is never changed afterwards', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)

    await push(app, technician(), [signed.operation])

    const later = await push(app, office(), [
      changed('early_start_requests', signed.id, {
        signerName: { from: 'Klaus Lehmann', to: 'Jemand anderes' },
      }),
    ])

    expect(later.receipts.map((receipt) => [receipt.outcome, receipt.reason])).toEqual([
      ['conflict', 'online_only'],
    ])
  })
})

describe('the instructions by mail', () => {
  it('go to the customer by themselves after a request was signed at the door, with it', async () => {
    // The requests of the tests above go out first, so that this pass is about this one.
    await cycle(recording().transport)

    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)

    await push(app, technician(), [signed.operation])

    const { sent, transport } = recording()

    await cycle(transport)

    const ours = sent.filter((mail) => mail.subject.startsWith('Belehrungen zu Ihrem Auftrag'))

    expect(ours).toHaveLength(1)
    expect(ours[0]?.to).toEqual({ name: 'Klaus Lehmann', address: 'klaus.lehmann@example.com' })
    // Whose it is, for the deletion of the customer and the pass that sends it.
    expect(
      (
        await admin.query(
          `select o.customer_id = j.customer_id as theirs from mail_outbox o
             join jobs j on j.id = o.job_id where o.job_id = $1 and o.kind = 'job_instructions'`,
          [job],
        )
      ).rows,
    ).toEqual([{ theirs: true }])
    expect(ours[0]?.text).toContain('auf unserem Gerät unterschrieben hat')
    expect(ours[0]?.attachments?.map((attachment) => attachment.filename)).toEqual([
      'Belehrungen.pdf',
    ])

    const html = printed.map((job) => job.html).join('\n')

    expect(html).toContain('Widerrufsbelehrung')
    expect(html).toContain('Ich verlange ausdrücklich')
    expect(html).toContain(scribble)
    expect((await instructions(job)).mails).toMatchObject([{ withRequest: true, status: 'sent' }])

    // Once per request: the next pass finds it told.
    const again = recording()

    await cycle(again.transport)
    expect(again.sent.filter((mail) => mail.subject.startsWith('Belehrungen'))).toEqual([])
  })

  it('go nowhere for a customer without an address, and the office sees that', async () => {
    const { job } = await aCall({ email: null })
    const { fingerprint } = await instructions(job)

    await push(app, technician(), [aRequest(job, fingerprint).operation])

    const { sent, transport } = recording()

    await cycle(transport)

    expect(sent.filter((mail) => mail.subject.startsWith('Belehrungen'))).toEqual([])
    expect((await instructions(job, office())).mails).toEqual([])
  })

  it('go nowhere for a customer deleted before the pass looked at it (#1065)', async () => {
    const { customer, job } = await aCall()
    const { fingerprint } = await instructions(job)

    // What the job sent before goes out first, so that this pass is about
    // the instructions.
    await cycle(recording().transport)
    await push(app, technician(), [aRequest(job, fingerprint).operation])
    await http().delete(`/customers/${customer}`).set('x-test-identity', office()).expect(200)

    const { sent, transport } = recording()

    await cycle(transport)

    expect(sent.filter((mail) => mail.subject.startsWith('Belehrungen'))).toEqual([])
    // Not written at all, rather than given up on when it would go.
    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('are not printed for a job given to another customer after the pass looked at it', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)

    // What the job sent before goes out first, so that this pass carries only
    // the instructions.
    await cycle(recording().transport)
    await push(app, technician(), [aRequest(job, fingerprint).operation])

    const other = await post(
      '/customers',
      {
        kind: 'private',
        name: 'Erna Ernst',
        isBusiness: false,
        email: 'erna@example.com',
        ...invoiceable,
      },
      office(),
    )
    // The pass reads the job with its customer twice: once writing the mail,
    // once printing what it carries, after the worker found the job still the
    // first customer's. The second read is held right there while the office
    // gives the job to another customer.
    const print = holdQuery(
      (text, values) => text.includes('inner join "customers"') && values.includes(job),
      2,
    )
    const { sent, transport } = recording()
    const passing = cycle(transport)

    await print.reached
    await admin.query('update jobs set customer_id = $1 where id = $2', [other, job])
    print.release()
    await passing

    expect(sent.filter((mail) => mail.subject.startsWith('Belehrungen'))).toEqual([])

    const state = async () =>
      (
        await admin.query(
          `select status, last_error from mail_outbox where job_id = $1 and kind = 'job_instructions'`,
          [job],
        )
      ).rows

    // Asked again since the job changed (GHSA-p46h-gvvf-m75x): this pass
    // neither sends nor marks it, and the one after its claim refuses it.
    expect(await state()).toEqual([{ status: 'pending', last_error: null }])

    await cycle(transport, claimMinutes + 1)

    expect(sent.filter((mail) => mail.subject.startsWith('Belehrungen'))).toEqual([])
    expect(await state()).toEqual([
      { status: 'failed', last_error: `ECUSTOMER: ${reassignedCustomerMail}` },
    ])
  })

  it('are sent from the office for a call taken on the phone, once at a time', async () => {
    const { job } = await aCall()
    const answer = await http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(202)

    expect(answer.body).toMatchObject({ to: 'klaus.lehmann@example.com', withRequest: false })

    await http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(409)

    const { sent, transport } = recording()

    await cycle(transport)

    const ours = sent.filter((mail) => mail.subject.startsWith('Belehrungen zu Ihrem Auftrag'))

    expect(ours).toHaveLength(1)
    expect(ours[0]?.text).toContain('Vordruck für das Verlangen')
    // Whose it is, for the deletion of the customer and the pass that sends it.
    expect(
      (
        await admin.query(
          `select o.customer_id = j.customer_id as theirs from mail_outbox o
             join jobs j on j.id = o.job_id where o.job_id = $1 and o.kind = 'job_instructions'`,
          [job],
        )
      ).rows,
    ).toEqual([{ theirs: true }])
  })

  it('name the surcharge of an emergency call, by the tariff of its day (#1024)', async () => {
    await http()
      .post('/settings/parameters')
      .set('x-test-identity', as(north.id, 'owner'))
      .send({ key: 'emergency.night_flat_cents', from: '2026-01-01', value: 4500, note: null })
      .expect(201)

    // Wednesday 28.10.2026 at 02:14 in Germany, and the same day at noon.
    const { job: atNight } = await aCall({ emergencyAt: '2026-10-28T01:14:00.000Z' })
    const { job: atNoon } = await aCall({ emergencyAt: '2026-10-28T11:00:00.000Z' })

    for (const job of [atNight, atNoon]) {
      await http()
        .post(`/jobs/${job}/instructions/mail`)
        .set('x-test-identity', office())
        .send({})
        .expect(202)
    }

    const { rows } = await admin.query<{ job_id: string; body: string }>(
      "select job_id, body from mail_outbox where kind = 'job_instructions' and job_id = any($1)",
      [[atNight, atNoon]],
    )
    const bodyOf = (job: string) => rows.find((row) => row.job_id === job)?.body ?? ''

    expect(bodyOf(atNight)).toContain(
      'Für den Einsatz im Notdienst kommt dieser Zuschlag dazu:\n' +
        'Notdienstzuschlag Nacht: 53,55\u00a0€ einschließlich 19 % Umsatzsteuer\n',
    )
    expect(bodyOf(atNoon)).toContain('im Anhang erhalten Sie zu')
    expect(bodyOf(atNoon)).not.toContain('Notdienst')
  })

  it('name the surcharge named before the order, and none where none was (#1081)', async () => {
    // At night, where the settings charge 45,00 € (see above).
    const { job: lower } = await aCall({
      emergencyAt: '2026-10-28T01:14:00.000Z',
      named: [3000, 0],
    })
    const { job: none } = await aCall({ emergencyAt: '2026-10-28T01:14:00.000Z', named: [0, 0] })

    for (const job of [lower, none]) {
      await http()
        .post(`/jobs/${job}/instructions/mail`)
        .set('x-test-identity', office())
        .send({})
        .expect(202)
    }

    const { rows } = await admin.query<{ job_id: string; body: string }>(
      "select job_id, body from mail_outbox where kind = 'job_instructions' and job_id = any($1)",
      [[lower, none]],
    )
    const bodyOf = (job: string) => rows.find((row) => row.job_id === job)?.body ?? ''

    expect(bodyOf(lower)).toContain(
      'Notdienstzuschlag Nacht: 35,70\u00a0€ einschließlich 19 % Umsatzsteuer',
    )
    expect(bodyOf(none)).toContain('im Anhang erhalten Sie zu')
    expect(bodyOf(none)).not.toContain('Notdienst')
  })

  it('name the surcharge named before the order with the tax it was named with (#1083)', async () => {
    const { job: section19 } = await aCall({
      emergencyAt: '2026-10-28T01:14:00.000Z',
      named: [3000, 0],
      namedVat: 0,
    })

    await http()
      .post(`/jobs/${section19}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(202)

    const { rows } = await admin.query<{ body: string }>(
      "select body from mail_outbox where kind = 'job_instructions' and job_id = $1",
      [section19],
    )

    // As heard: 30,00 € without tax, whatever the settings say today.
    expect(rows[0]?.body).toContain('Notdienstzuschlag Nacht: 30,00\u00a0€\n')
  })

  it('are not written for a job given to another customer while they were asked for', async () => {
    const { job } = await aCall()
    const other = await post(
      '/customers',
      {
        kind: 'private',
        name: 'Erna Ernst',
        isBusiness: false,
        email: 'erna@example.com',
        ...invoiceable,
      },
      office(),
    )
    // The route has taken the address and is about to write the mail; it
    // is held right there while the office gives the job to another customer.
    const mail = holdQuery(
      (text, values) => text.includes('"auth_users"') && values.includes('test'),
    )
    const asking = http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .then((response) => response)

    await mail.reached
    await admin.query('update jobs set customer_id = $1 where id = $2', [other, job])
    mail.release()

    const answer = await asking

    expect(answer.status).toBe(409)
    expect(
      (
        await admin.query(
          `select count(*)::int as n from mail_outbox where job_id = $1 and kind = 'job_instructions'`,
          [job],
        )
      ).rows,
    ).toEqual([{ n: 0 }])
  })

  it('go to an address with an apostrophe', async () => {
    const { job } = await aCall({ email: "pat.o'connor@example.org" })

    await http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(202)
    expect(
      (
        await admin.query(
          "select recipient_address from mail_outbox where kind = 'job_instructions' and job_id = $1",
          [job],
        )
      ).rows,
    ).toEqual([{ recipient_address: "pat.o'connor@example.org" }])
  })

  it('are not sent by a technician, nor without an address, nor for a project', async () => {
    const { job } = await aCall()

    await http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', technician())
      .send({})
      .expect(403)

    const addressless = await aCall({ email: null })
    const refused = await http()
      .post(`/jobs/${addressless.job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(422)

    expect((refused.body as { message: string }).message).toContain(
      'Für diesen Kunden ist keine E-Mail-Adresse hinterlegt',
    )

    const project = await aCall({ kind: 'project' })

    await http()
      .post(`/jobs/${project.job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(422)
  })

  it('are refused with the reason while the customer is restricted', async () => {
    const { customer, job } = await aCall()
    const recorded = await http()
      .post('/privacy/requests')
      .set('x-test-identity', office())
      .send({
        customerId: customer,
        receivedOn: new Date().toISOString().slice(0, 10),
        channel: 'email',
      })
      .expect(201)

    await admin.query(
      `update erasure_requests set status = 'restricted', restricted_at = now() where id = $1`,
      [(recorded.body as { request: { id: string } }).request.id],
    )

    const refused = await http()
      .post(`/jobs/${job}/instructions/mail`)
      .set('x-test-identity', office())
      .send({})
      .expect(409)

    expect((refused.body as { message: string }).message).toBe(restrictedCustomerRefusal)
    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })
})

describe('the instructions as a PDF', () => {
  it('print the sheets, and with a request named the request with its signature', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)

    await push(app, technician(), [signed.operation])

    const sheets = await http()
      .get(`/jobs/${job}/instructions/pdf`)
      .set('x-test-identity', office())
      .expect(200)

    expect(sheets.headers['content-type']).toBe('application/pdf')
    expect(printed.at(-1)?.html).toContain('Muster-Widerrufsformular')
    expect(printed.at(-1)?.html).not.toContain(scribble)

    await http()
      .get(`/jobs/${job}/instructions/pdf?request=${signed.id}`)
      .set('x-test-identity', office())
      .expect(200)

    expect(printed.at(-1)?.html).toContain(scribble)
    expect(printed.at(-1)?.html).toContain('Klaus Lehmann')
  })

  /**
   * The words a customer signed are kept with the request when it lands, and
   * the PDF prints those: worded differently in the settings afterwards, the
   * signature does not end up under words the customer never read.
   */
  it('print the words the customer signed under, not those the settings have now', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)

    await push(app, technician(), [signed.operation])

    await reworded('withdrawal', 'Später anders formuliert.', async () => {
      await http()
        .get(`/jobs/${job}/instructions/pdf?request=${signed.id}`)
        .set('x-test-identity', office())
        .expect(200)

      expect(printed.at(-1)?.html).toContain(scribble)
      expect(printed.at(-1)?.html).not.toContain('Später anders formuliert.')
    })
  })

  /**
   * A request from before the words were kept has only its fingerprint, in
   * the old form of thirty-two bits. It prints with the words of the
   * settings while they still have that fingerprint, and not once they are
   * worded differently.
   */
  it('print a request from before its words were kept only while the settings still match it', async () => {
    const { job } = await aCall()
    const view = await instructions(job)
    const id = newId<'early-start-request'>()

    await admin.query(
      `insert into early_start_requests
         (tenant_id, id, job_id, signer_name, signed_at, path, content_fingerprint)
         values ($1, $2, $3, 'Klaus Lehmann', now(), $4, $5)`,
      [north.id, id, job, scribble, legacyInstructionsFingerprint(view.sheets, view.request)],
    )

    await http()
      .get(`/jobs/${job}/instructions/pdf?request=${id}`)
      .set('x-test-identity', office())
      .expect(200)

    expect(printed.at(-1)?.html).toContain(scribble)

    await reworded('withdrawal', 'Später anders formuliert.', async () => {
      const refused = await http()
        .get(`/jobs/${job}/instructions/pdf?request=${id}`)
        .set('x-test-identity', office())
        .expect(422)

      expect((refused.body as { message: string }).message).toBe(unsignedWording)
    })
  })

  it('keep the words a request lands with, and take none a device sends', async () => {
    const { job } = await aCall()
    const { fingerprint, sheets, request } = await instructions(job)
    const kept = aRequest(job, fingerprint)
    const sent = aRequest(job, fingerprint, {
      wording: JSON.stringify({ sheets: [], request: 'Erfunden.' }),
    })

    expect((await push(app, technician(), [kept.operation])).receipts[0]?.outcome).toBe('applied')
    const refused = await push(app, technician(), [sent.operation])

    expect(
      refused.receipts.map((receipt) => [receipt.outcome, receipt.reason, receipt.fields]),
    ).toEqual([['conflict', 'set_by_server', ['wording']]])

    const { rows } = await admin.query<{ id: string; wording: unknown }>(
      'select id, wording from early_start_requests where id = any($1)',
      [[kept.id, sent.id]],
    )

    expect(rows).toEqual([{ id: kept.id, wording: { sheets, request } }])
  })

  /**
   * The settings changed between the check of a request and its write: what
   * is kept is what the check compared, not what a second look would find.
   */
  it('keep the words the check let a request through under, though the settings change before the write', async () => {
    const { job } = await aCall()
    const { fingerprint, sheets, request } = await instructions(job)
    const signed = aRequest(job, fingerprint)
    const id = await instructionId('withdrawal')

    between.check = async () => {
      await http()
        .patch(`/settings/instructions/${id}`)
        .set('x-test-identity', owner())
        .send({ body: 'Dazwischen anders formuliert.' })
        .expect(200)
    }

    try {
      expect((await push(app, technician(), [signed.operation])).receipts[0]?.outcome).toBe(
        'applied',
      )
    } finally {
      between.check = null
      await http()
        .post(`/settings/instructions/${id}/restore`)
        .set('x-test-identity', owner())
        .expect(201)
    }

    const { rows } = await admin.query<{ wording: unknown }>(
      'select wording from early_start_requests where id = $1',
      [signed.id],
    )

    expect(rows).toEqual([{ wording: { sheets, request } }])
  })

  /**
   * The words kept with a request were complete when the customer signed:
   * a letterhead that lacks something today stops new words, not those.
   */
  it('print the kept words although the letterhead lacks what words put together now would need', async () => {
    const { job } = await aCall()
    const { fingerprint } = await instructions(job)
    const signed = aRequest(job, fingerprint)

    await push(app, technician(), [signed.operation])
    await admin.query('update letterheads set email = null where tenant_id = $1', [north.id])

    try {
      await http()
        .get(`/jobs/${job}/instructions/pdf?request=${signed.id}`)
        .set('x-test-identity', office())
        .expect(200)

      expect(printed.at(-1)?.html).toContain(scribble)

      // The sheets alone are put together now and refused.
      await http().get(`/jobs/${job}/instructions/pdf`).set('x-test-identity', office()).expect(422)
    } finally {
      await admin.query(
        "update letterheads set email = 'info@nord.example.de' where tenant_id = $1",
        [north.id],
      )
    }
  })

  it('print the signature under a request whose words came out empty', async () => {
    const { job } = await aCall()
    const { sheets } = await instructions(job)
    const id = newId<'early-start-request'>()

    await admin.query(
      `insert into early_start_requests
         (tenant_id, id, job_id, signer_name, signed_at, path, content_fingerprint, wording)
         values ($1, $2, $3, 'Klaus Lehmann', now(), $4, 'kept', $5::jsonb)`,
      [north.id, id, job, scribble, JSON.stringify({ sheets, request: '' })],
    )

    await http()
      .get(`/jobs/${job}/instructions/pdf?request=${id}`)
      .set('x-test-identity', office())
      .expect(200)

    expect(printed.at(-1)?.html).toContain(scribble)
  })

  it('do not print a request of another job', async () => {
    const one = await aCall()
    const other = await aCall()
    const { fingerprint } = await instructions(one.job)
    const signed = aRequest(one.job, fingerprint)

    await push(app, technician(), [signed.operation])

    await http()
      .get(`/jobs/${other.job}/instructions/pdf?request=${signed.id}`)
      .set('x-test-identity', office())
      .expect(422)
  })
})

describe('the invoice made on site out of a signed report', () => {
  it('is made by the technician as a draft, and the report stays signed', async () => {
    const { customer, job } = await aCall()
    const report = await aSignedReport(customer, job)
    const invoice = await post(
      `/documents/${report}/successors`,
      { kind: 'final_invoice' },
      technician(),
    )

    expect(await statusOf(invoice)).toEqual({ status: 'draft', number: null })
    expect(await statusOf(report)).toEqual({ status: 'signed', number: null })

    const { rows } = await admin.query(
      'select predecessor_document_id, kind from documents where id = $1',
      [invoice],
    )

    expect(rows).toEqual([{ predecessor_document_id: report, kind: 'final_invoice' }])
  })

  it('is not made out of a report nobody signed, nor as anything but the final invoice', async () => {
    const { customer, job } = await aCall()
    const draft = await post(
      '/documents',
      {
        customerId: customer,
        jobId: job,
        kind: 'time_and_material_report',
        documentDate: '2026-11-03',
      },
      technician(),
    )

    await http()
      .post(`/documents/${draft}/successors`)
      .set('x-test-identity', technician())
      .send({ kind: 'final_invoice' })
      .expect(409)

    const signed = await aSignedReport(customer, job)

    await http()
      .post(`/documents/${signed}/successors`)
      .set('x-test-identity', technician())
      .send({ kind: 'progress_invoice' })
      .expect(400)
  })

  it('is issued in the office, which issues the report first, and not by the technician', async () => {
    const { customer, job } = await aCall()
    const report = await aSignedReport(customer, job)
    const invoice = await post(
      `/documents/${report}/successors`,
      { kind: 'final_invoice' },
      technician(),
    )

    await admin.query(
      'update document_lines set unit_price_cents = 6800, net_cents = 10200 where document_id = $1 and deleted_at is null',
      [invoice],
    )

    await http()
      .post(`/documents/${invoice}/issue`)
      .set('x-test-identity', technician())
      .send({})
      .expect(403)

    await http()
      .post(`/documents/${invoice}/issue`)
      .set('x-test-identity', office())
      .send({})
      .expect(201)

    const fixedReport = await statusOf(report)
    const fixedInvoice = await statusOf(invoice)

    expect(fixedReport?.status).toBe('issued')
    expect(fixedReport?.number).not.toBeNull()
    expect(fixedInvoice?.status).toBe('issued')

    const { rows } = await admin.query<{ count: string }>(
      'select count(*) from document_snapshots where document_id = $1',
      [report],
    )

    expect(rows[0]?.count).toBe('1')
  })
})

describe('the instructions while the customer is deleted (GHSA-rwx6-q8x4-7q47)', () => {
  it('go nowhere after a request signed at the door, when the deletion ran while they were written', async () => {
    const { customer, job } = await aCall()
    const { fingerprint } = await instructions(job)

    // What the job sent before goes out first, so that this pass is about
    // the instructions.
    await cycle(recording().transport)
    await push(app, technician(), [aRequest(job, fingerprint).operation])
    await whileDeleting(
      admin,
      north.id,
      { text: 'update customers set deleted_at = now() where id = $1', values: [customer] },
      () => cycle(recording().transport),
    )

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('go nowhere after a request signed at the door, when an erasure ran while they were written', async () => {
    const { customer, job } = await aCall()
    const { fingerprint } = await instructions(job)

    // What the job sent before goes out first, so that this pass is about
    // the instructions.
    await cycle(recording().transport)
    await push(app, technician(), [aRequest(job, fingerprint).operation])
    await whileDeleting(
      admin,
      north.id,
      {
        // The line of the erasure alone, without the emptying that sets
        // deleted_at after it.
        text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
         values ($1, 'customer', $2, 'Kunde', false, 0, 'lena')`,
        values: [north.id, customer],
      },
      () => cycle(recording().transport),
    )

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('are not written beside an erasure that locks the customer first', async () => {
    const { customer, job } = await aCall()

    // As `eraseCustomers` does: the customer first, the line of the erasure
    // after. The mail waits for the customer, and the erasure for nothing the
    // mail holds.
    expect(
      await whileDeleting(
        admin,
        north.id,
        { text: 'select id from customers where id = $1 for update', values: [customer] },
        () =>
          callInstructionsMail(database, north.id, {
            kind: 'job_instructions',
            jobId: job as JobId,
            request: newId(),
            customerId: customer,
            to: { address: 'klaus.lehmann@example.com', name: 'Klaus Lehmann' },
            requestedBy: 'britta',
          }),
        {
          text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
           values ($1, 'customer', $2, 'Kunde', false, 0, 'lena')`,
          values: [north.id, customer],
        },
      ),
    ).toEqual([])

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('go nowhere after a request signed at the door, beside an erasure that locks the customer first', async () => {
    const { customer, job } = await aCall()
    const { fingerprint } = await instructions(job)

    // What the job sent before goes out first, so that only the request is
    // left; its mail is written below, by its writer alone.
    await cycle(recording().transport)
    await push(app, technician(), [aRequest(job, fingerprint).operation])
    const [request] = (
      await admin.query<{ id: string }>('select id from early_start_requests where job_id = $1', [
        job,
      ])
    ).rows

    expect(request).toBeDefined()

    // As `eraseCustomers` does: the customer first, the line of the erasure
    // after. The mail waits for the customer, and the erasure for nothing the
    // mail holds.
    expect(
      await whileDeleting(
        admin,
        north.id,
        { text: 'select id from customers where id = $1 for update', values: [customer] },
        () =>
          signedEarlyStartMail(database, north.id, {
            kind: 'early_start_signed',
            requestId: request?.id ?? '',
          }),
        {
          text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
           values ($1, 'customer', $2, 'Kunde', false, 0, 'lena')`,
          values: [north.id, customer],
        },
      ),
    ).toEqual([])

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('are not written for a customer restricted while they were', async () => {
    const { customer, job } = await aCall()
    const recorded = await http()
      .post('/privacy/requests')
      .set('x-test-identity', office())
      .send({
        customerId: customer,
        receivedOn: new Date().toISOString().slice(0, 10),
        channel: 'email',
      })
      .expect(201)
    // A logged change, as the restriction is: it holds the write locks of the
    // business, the mail waits for them and reads again once it has them.
    const restriction = {
      text: `update erasure_requests set status = 'restricted', restricted_at = now() where id = $1`,
      values: [(recorded.body as { request: { id: string } }).request.id],
    }

    expect(
      await whileDeleting(admin, north.id, restriction, () =>
        callInstructionsMail(database, north.id, {
          kind: 'job_instructions',
          jobId: job as JobId,
          request: newId(),
          customerId: customer,
          to: { address: 'klaus.lehmann@example.com', name: 'Klaus Lehmann' },
          requestedBy: 'britta',
        }),
      ),
    ).toEqual([])

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })

  it('are not written for a customer erased while they were', async () => {
    const { customer, job } = await aCall()
    const erasure = {
      text: `insert into erasures (tenant_id, kind, record_id, label, automatic, redactions, created_by)
       values ($1, 'customer', $2, 'Privatkunde', false, 0, 'lena')`,
      values: [north.id, customer],
    }

    // Written after the route took the address, which may have been before
    // the erasure began.
    expect(
      await whileDeleting(admin, north.id, erasure, () =>
        callInstructionsMail(database, north.id, {
          kind: 'job_instructions',
          jobId: job as JobId,
          request: newId(),
          customerId: customer,
          to: { address: 'klaus.lehmann@example.com', name: 'Klaus Lehmann' },
          requestedBy: 'britta',
        }),
      ),
    ).toEqual([])

    expect(
      (
        await admin.query(
          "select id from mail_outbox where job_id = $1 and kind = 'job_instructions'",
          [job],
        )
      ).rows,
    ).toEqual([])
  })
})
