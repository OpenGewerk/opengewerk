import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Database, FileStore, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { holdQuery } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, readyToInvoice } from './test-invoice.js'

/**
 * The locks a Rechnungskorrektur takes on the payments of its invoice (#330),
 * against a final invoice issued at the same moment that books on one of
 * them. Found by the local review: locked for update, the payment held up the
 * check of the foreign key of the final invoice's booking, which waited for
 * the correction while the correction waited for the chain of the log.
 */

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
const standIn: Renderer = () => Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-korrektur-sperren-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        renderer: standIn,
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

it('lets a final invoice that books on a payment through while a correction holds that payment', async () => {
  const tenant = newId<'tenant'>()

  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenant, 'Soll-Betrieb'])
  await readyToInvoice(admin, tenant)
  await admin.query('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
    tenant,
    'skr03',
  ])

  const office = as(tenant, 'office')
  const at = (path: string) =>
    request(app.getHttpServer()).post(path).set('x-test-identity', office)
  const customerId = (
    (
      await at('/customers')
        .send({ kind: 'business', name: 'Bäckerei Hoffmann e.K.', ...invoiceable })
        .expect(201)
    ).body as { id: string }
  ).id
  const period = { serviceFrom: '2026-09-01', serviceUntil: '2026-09-15' }
  const line = (unitPriceCents: number) => ({
    designation: 'Zählerschrank setzen',
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents,
  })
  const issued = async (kind: string) => {
    const made = (
      await at('/documents')
        .send({ customerId, kind, documentDate: '2026-09-18', ...period })
        .expect(201)
    ).body as { id: string }

    await at(`/documents/${made.id}/lines`).send(line(100_000)).expect(201)

    return {
      id: made.id,
      number: ((await at(`/documents/${made.id}/issue`).expect(201)).body as { number: string })
        .number,
    }
  }
  const progress = await issued('progress_invoice')
  const invoice = await issued('final_invoice')

  // One transfer pays both, after the day of the work: the final invoice
  // reverses the booking of its part on the progress invoice.
  await at('/payments')
    .send({
      customerId,
      amountCents: 238_000,
      receivedOn: '2026-09-20',
      shares: [
        { documentId: progress.id, amountCents: 119_000 },
        { documentId: invoice.id, amountCents: 119_000 },
      ],
    })
    .expect(201)

  const correction = (await at(`/documents/${invoice.id}/corrections`).expect(201)).body as {
    id: string
  }

  await at(`/documents/${correction.id}/lines`).send(line(-20_000)).expect(201)

  const final = (
    await at(`/documents/${progress.id}/successors`)
      .send({ kind: 'final_invoice', documentDate: '2026-10-05' })
      .expect(201)
  ).body as { id: string }

  // The correction is held at the statement after it locked the payments.
  let locked = false
  const held = holdQuery((text) => {
    if (locked) {
      return true
    }

    if (/from "payments"/u.test(text) && /for (no key )?update/u.test(text)) {
      locked = true
    }

    return false
  })
  const first = at(`/documents/${correction.id}/issue`).then((answer) => answer)

  await held.reached

  // The final invoice goes through meanwhile, and does not wait for it.
  const second = at(`/documents/${final.id}/issue`)
    .send({ received: { [progress.number]: 119_000 } })
    .then((answer) => answer)
  const waited = await Promise.race([
    second.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 5_000)),
  ])

  held.release()

  const [corrected, closed] = await Promise.all([first, second])

  expect(waited).toBe(false)
  expect([corrected.status, closed.status]).toEqual([201, 201])
})
