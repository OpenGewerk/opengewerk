import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { notOwnDraft, permissionsOfRoles } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { testIdentities as identities } from './test-identity.js'

/**
 * Deleting a draft (#786), decided on 30.10.2026: whoever made a draft may
 * delete it, somebody else's only whoever may delete the drafts of others,
 * at the route as through the sync of a device. A fixed document is never
 * deleted, and a deleted draft stays in the change log.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }

let admin: Pool
let database: Database
let app: INestApplication
let customerId = ''

const office = JSON.stringify({ userId: 'britta', tenantId: north.id, roles: ['office'] })
const max = JSON.stringify({ userId: 'max', tenantId: north.id, roles: ['technician'] })
const maxWhoMayDelete = JSON.stringify({
  userId: 'max',
  tenantId: north.id,
  roles: ['technician'],
  rights: [...permissionsOfRoles(['technician']), 'document.delete'],
})

function http() {
  return request(app.getHttpServer())
}

async function draft(who: string, subject: string) {
  const created = await http()
    .post('/documents')
    .set('x-test-identity', who)
    .send({ customerId, kind: 'time_and_material_report', documentDate: '2026-10-30', subject })
    .expect(201)

  return created.body as { id: string; createdBy: string | null }
}

function deleting(recordId: string) {
  return {
    id: newId<'operation'>(),
    entity: 'documents',
    recordId,
    kind: 'delete',
    baseVersion: null,
    patches: [],
    recordedAt: new Date().toISOString(),
  }
}

function creating(recordId: string, values: Record<string, string | null>) {
  return {
    id: newId<'operation'>(),
    entity: 'documents',
    recordId,
    kind: 'create',
    baseVersion: null,
    patches: Object.entries(values).map(([field, to]) => ({ field, from: null, to })),
    recordedAt: new Date().toISOString(),
  }
}

async function push(operations: unknown[], who: string, expected = 201) {
  const answer = await http()
    .post('/sync')
    .set('x-test-identity', who)
    .send({ deviceId: 'handy-max', operations })
    .expect(expected)

  return answer.body as {
    receipts?: { outcome: string; reason: string | null; fields: string[] }[]
    message?: string
  }
}

async function deletedAt(id: string): Promise<Date | null> {
  const { rows } = await admin.query<{ deleted_at: Date | null }>(
    'select deleted_at from documents where id = $1',
    [id],
  )

  return rows[0]?.deleted_at ?? null
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])
  await admin.query(
    "insert into auth_users (id, name, email) values ('max', 'Max', 'max@x.de'), ('britta', 'Britta', 'britta@x.de')",
  )
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, 'max', '{technician}'), ($1, 'britta', '{office}')",
    [north.id],
  )

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.init()

  customerId = (
    (
      await http()
        .post('/customers')
        .set('x-test-identity', office)
        .send({ kind: 'business', name: 'Hausverwaltung Süd GmbH' })
        .expect(201)
    ).body as { id: string }
  ).id
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('a draft at the route', () => {
  it('names who made it, whatever the request says', async () => {
    const created = await http()
      .post('/documents')
      .set('x-test-identity', max)
      .send({
        customerId,
        kind: 'time_and_material_report',
        documentDate: '2026-10-30',
        createdBy: 'britta',
      })
      .expect(201)

    expect((created.body as { createdBy: string }).createdBy).toBe('max')
  })

  it('is deleted by whoever made it', async () => {
    const own = await draft(max, 'Eigener Entwurf')

    await http().delete(`/documents/${own.id}`).set('x-test-identity', max).expect(200)
    expect(await deletedAt(own.id)).not.toBeNull()
  })

  it("is not deleted by somebody else without the right to delete others' drafts", async () => {
    const theirs = await draft(office, 'Entwurf des Büros')
    const refused = await http()
      .delete(`/documents/${theirs.id}`)
      .set('x-test-identity', max)
      .expect(403)

    expect((refused.body as { message: string }).message).toBe(notOwnDraft)
    expect(await deletedAt(theirs.id)).toBeNull()

    // With the right, and by the office, which has it.
    await http()
      .delete(`/documents/${theirs.id}`)
      .set('x-test-identity', maxWhoMayDelete)
      .expect(200)

    const another = await draft(max, 'Entwurf des Monteurs')

    await http().delete(`/documents/${another.id}`).set('x-test-identity', office).expect(200)
  })

  it('is never deleted once it is fixed, and stays in the change log once it is deleted', async () => {
    const fixed = await draft(office, 'Festgeschrieben')

    await admin.query("update documents set status = 'signed' where id = $1", [fixed.id])
    await http().delete(`/documents/${fixed.id}`).set('x-test-identity', office).expect(409)

    const gone = await draft(office, 'Gelöscht')

    await http().delete(`/documents/${gone.id}`).set('x-test-identity', office).expect(200)

    const { rows } = await admin.query<{ field: string; user_id: string }>(
      `select field, user_id from audit_entries
        where table_name = 'documents' and record_id = $1 and field = 'deleted_at'`,
      [gone.id],
    )

    expect(rows).toEqual([{ field: 'deleted_at', user_id: 'britta' }])
  })
})

describe('a draft through the sync', () => {
  it('is made by the sender, and a device may not say otherwise', async () => {
    const id = newId<'document'>()
    const answer = await push(
      [
        creating(id, {
          customerId,
          kind: 'time_and_material_report',
          documentDate: '2026-10-30',
          createdBy: 'britta',
        }),
      ],
      max,
    )

    expect(answer.receipts?.[0]).toMatchObject({ outcome: 'conflict', reason: 'set_by_server' })

    const made = newId<'document'>()

    await push(
      [
        creating(made, {
          customerId,
          kind: 'time_and_material_report',
          documentDate: '2026-10-30',
        }),
      ],
      max,
    )

    const { rows } = await admin.query<{ created_by: string }>(
      'select created_by from documents where id = $1',
      [made],
    )

    expect(rows).toEqual([{ created_by: 'max' }])
  })

  // Nothing is made under a document the pull of Max does not hand him: a
  // line in a draft of somebody else is answered as if the draft were not
  // there, as for one that never was (GHSA-284x-98pp-pwh3).
  it('makes no line in a draft out of sight, and answers it as one that is not there', async () => {
    const elsewhere = await draft(office, 'Entwurf des Büros ohne Auftrag')
    const line = (documentId: string) => ({
      id: newId<'operation'>(),
      entity: 'document_lines',
      recordId: newId<'document-line'>(),
      kind: 'create',
      baseVersion: null,
      patches: [
        { field: 'documentId', from: null, to: documentId },
        { field: 'kind', from: null, to: 'item' },
        { field: 'position', from: null, to: 1 },
        { field: 'designation', from: null, to: 'Kabel' },
        { field: 'quantityMilli', from: null, to: 1000 },
        { field: 'unit', from: null, to: 'piece' },
        { field: 'unitPriceCents', from: null, to: 100 },
      ],
      recordedAt: new Date().toISOString(),
    })

    const hidden = await push([line(elsewhere.id)], max)
    const never = await push([line(newId<'document'>())], max)
    const answered = (body: Awaited<ReturnType<typeof push>>) =>
      body.receipts?.map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

    expect(answered(hidden)).toEqual(answered(never))
    expect(answered(hidden)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['documentId'] },
    ])
    expect(
      (
        await admin.query('select count(*)::int as n from document_lines where document_id = $1', [
          elsewhere.id,
        ])
      ).rows,
    ).toEqual([{ n: 0 }])
  })

  // A draft is made for a customer the device does not hold, but a change
  // does not move it to one: the customer is answered as one that is not
  // there, and the draft keeps its own (GHSA-2g8f-93q4-fqj4).
  it('moves no draft to a customer out of sight, and answers it as one that is not there', async () => {
    const own = await draft(max, 'Entwurf von Max')
    const { rows } = await admin.query<{ id: string }>(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Fremd') returning id",
      [north.id],
    )
    const elsewhere = rows[0]?.id ?? ''
    const moving = (to: string) => ({
      id: newId<'operation'>(),
      entity: 'documents',
      recordId: own.id,
      kind: 'update',
      baseVersion: null,
      patches: [{ field: 'customerId', from: customerId, to }],
      recordedAt: new Date().toISOString(),
    })
    const answered = async (to: string) =>
      (await push([moving(to)], max)).receipts?.map(({ outcome, reason, fields }) => ({
        outcome,
        reason,
        fields,
      }))

    expect(await answered(elsewhere)).toEqual(await answered(newId<'customer'>()))
    expect(await answered(elsewhere)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['customerId'] },
    ])
    expect(
      (await admin.query('select customer_id from documents where id = $1', [own.id])).rows,
    ).toEqual([{ customer_id: customerId }])
  })

  // An article is found in the whole catalogue at the route, while a device
  // holds only the frequent ones, for room and not for a right: a line names
  // one it does not hold, when it is made and when it is changed
  // (GHSA-2g8f-93q4-fqj4).
  it('takes a line with an article from the whole catalogue, made and changed', async () => {
    const own = await draft(max, 'Entwurf mit Katalogartikel')
    const { rows } = await admin.query<{ id: string }>(
      `insert into articles (tenant_id, number, designation, unit)
       values ($1, '7311', 'Schuko-Steckdose, reinweiß', 'piece'), ($1, '7312', 'Schuko-Steckdose, schwarz', 'piece')
       returning id`,
      [north.id],
    )
    const [white, black] = rows.map((row) => row.id)
    const lineId = newId<'document-line'>()
    const made = {
      id: newId<'operation'>(),
      entity: 'document_lines',
      recordId: lineId,
      kind: 'create',
      baseVersion: null,
      patches: [
        { field: 'documentId', from: null, to: own.id },
        { field: 'kind', from: null, to: 'item' },
        { field: 'position', from: null, to: 1 },
        { field: 'designation', from: null, to: 'Schuko-Steckdose' },
        { field: 'quantityMilli', from: null, to: 1000 },
        { field: 'unit', from: null, to: 'piece' },
        { field: 'unitPriceCents', from: null, to: 0 },
        { field: 'articleId', from: null, to: white },
      ],
      recordedAt: new Date().toISOString(),
    }
    const changed = {
      id: newId<'operation'>(),
      entity: 'document_lines',
      recordId: lineId,
      kind: 'update',
      baseVersion: null,
      patches: [{ field: 'articleId', from: white, to: black }],
      recordedAt: new Date().toISOString(),
    }

    expect((await push([made], max)).receipts?.map((receipt) => receipt.outcome)).toEqual([
      'applied',
    ])
    expect((await push([changed], max)).receipts?.map((receipt) => receipt.outcome)).toEqual([
      'applied',
    ])
    expect(
      (await admin.query('select article_id from document_lines where id = $1', [lineId])).rows,
    ).toEqual([{ article_id: black }])
  })

  it('is deleted from the device of whoever made it, and of somebody else only with the right', async () => {
    const own = newId<'document'>()

    await push(
      [creating(own, { customerId, kind: 'time_and_material_report', documentDate: '2026-10-30' })],
      max,
    )
    expect((await push([deleting(own)], max)).receipts?.[0]).toMatchObject({ outcome: 'applied' })
    expect(await deletedAt(own)).not.toBeNull()

    // A draft of somebody else that the pull of Max does not hand him is one
    // that is not there for his device, with the right as without, and the
    // answer says no more than that (GHSA-qg23-8ww6-j93h).
    const elsewhere = await draft(office, 'Entwurf des Büros ohne Auftrag')

    for (const who of [max, maxWhoMayDelete]) {
      expect((await push([deleting(elsewhere.id)], who)).receipts?.[0]).toMatchObject({
        outcome: 'conflict',
        reason: 'record_missing',
      })
    }

    expect(
      (await admin.query('select deleted_at from documents where id = $1', [elsewhere.id])).rows,
    ).toEqual([{ deleted_at: null }])

    // One on a job Max is on, which his device holds, goes only with the right.
    const { rows: jobs } = await admin.query<{ id: string }>(
      `with made as (
         insert into jobs (tenant_id, customer_id, kind, status, designation)
         values ($1, $2, 'service', 'active', 'Auftrag von Max') returning id)
       insert into job_assignments (tenant_id, job_id, user_id)
       select $1, id, 'max' from made returning job_id as id`,
      [north.id, customerId],
    )
    const theirs = (
      await http()
        .post('/documents')
        .set('x-test-identity', office)
        .send({
          customerId,
          jobId: jobs[0]?.id,
          kind: 'time_and_material_report',
          documentDate: '2026-10-30',
          subject: 'Entwurf des Büros auf dem Gerät',
        })
        .expect(201)
    ).body as { id: string }
    const refused = await push([deleting(theirs.id)], max, 400)

    expect(refused.message).toBe(notOwnDraft)
    expect(await deletedAt(theirs.id)).toBeNull()

    expect((await push([deleting(theirs.id)], maxWhoMayDelete)).receipts?.[0]).toMatchObject({
      outcome: 'applied',
    })
  })
})
