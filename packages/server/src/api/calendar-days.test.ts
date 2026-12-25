import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { syncPolicies } from '@opengewerk/domain'
import { Database, newId, syncTables } from '@opengewerk/platform-server'
import { getTableColumns } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from '../database/schema/index.js'
import { ruleRefusal } from '../database/record-rules.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities } from './test-identity.js'
import { created, push } from './test-structure.js'

/**
 * A day the calendar does not have (#1363): every way in says which field it
 * is, and none hands it to the database, which would answer without a name.
 */

const tenantId = newId<'tenant'>()
const owner = () => as(tenantId, 'owner')

/** The 30th of February, a month 13, a year the database does not know, and no text. */
const noDays = ['2026-02-30', '2026-13-01', '0000-01-01', 20_260_301]

let database: Database
let app: INestApplication

beforeAll(async () => {
  const admin = await connect()

  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [tenantId, 'Elektro Nord'])
  await admin.end()
  database = Database.connect(applicationDatabaseUrl())
  app = (
    await Test.createTestingModule({
      imports: [ApiModule.create(database, testIdentities)],
    }).compile()
  ).createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
  await database.close()
})

describe('a day the calendar does not have', () => {
  const id = '01a29d59-3af3-75ad-82f4-2ae43b5ae34d'
  const certificate = 'Das Ende der Freistellungsbescheinigung'
  const customer = { kind: 'private', name: 'Familie Berg' }
  const document = { customerId: id, kind: 'invoice', documentDate: '2026-12-01' }
  const installation = { siteId: id, kind: 'pv_system', designation: 'Dach' }

  it.each([
    ['post', '/documents', 'documentDate', 'Das Belegdatum', document],
    ['post', '/documents', 'serviceFrom', 'Der erste Tag der Leistung', document],
    ['post', '/documents', 'serviceUntil', 'Der letzte Tag der Leistung', document],
    ['patch', `/documents/${id}`, 'documentDate', 'Das Belegdatum', {}],
    ['post', `/documents/${id}/successors`, 'documentDate', 'Das Belegdatum', { kind: 'invoice' }],
    ['post', `/jobs/${id}/collective-invoice`, 'documentDate', 'Das Belegdatum', {}],
    ['post', '/customers', 'taxExemptionValidUntil', certificate, customer],
    ['patch', `/customers/${id}`, 'taxExemptionValidUntil', certificate, {}],
    ['post', '/installations', 'commissionedOn', 'Der Tag der Inbetriebnahme', installation],
    ['patch', `/installations/${id}`, 'warrantyEndsOn', 'Das Ende der Gewährleistung', {}],
    [
      'patch',
      `/installations/${id}`,
      'manufacturerWarrantyEndsOn',
      'Das Ende der Herstellergarantie',
      {},
    ],
  ] as const)('is refused by %s %s in %s', async (method, path, field, name, body) => {
    for (const day of noDays) {
      const answer = await request(app.getHttpServer())
        [method](path)
        .set('x-test-identity', owner())
        .send({ ...body, [field]: day })
        .expect(400)

      expect(answer.body.message).toBe(`${name} ist kein Tag des Kalenders.`)
    }
  })

  it('is refused by the filters of the log', async () => {
    for (const query of ['since=2026-02-30', 'until=2026-13-01', 'since=0000-01-01']) {
      const answer = await request(app.getHttpServer())
        .get(`/audit/changes?${query}`)
        .set('x-test-identity', owner())
        .expect(400)

      expect(answer.body.message).toContain('Ein Tag des Kalenders in der Form JJJJ-MM-TT.')
    }
  })

  it('is refused with its name from a device as well', async () => {
    const operation = created('customers', newId(), {
      ...customer,
      taxExemptionValidUntil: '2026-02-30',
    })
    const answer = await push(app, owner(), [operation], 400)

    expect(JSON.stringify(answer)).toContain(`${certificate} ist kein Tag des Kalenders.`)
  })

  it('is asked of every day a device may write', () => {
    const days = [...syncTables(schema)].flatMap(([entity, table]) => {
      const policy = syncPolicies[entity as keyof typeof syncPolicies] as
        { readonly create: boolean; readonly reserved?: readonly string[] } | undefined

      return policy?.create !== true
        ? []
        : Object.entries(getTableColumns(table))
            .filter(
              ([field, column]) =>
                column.columnType === 'PgDateString' && policy.reserved?.includes(field) !== true,
            )
            .map(([field]) => ({ entity, field }))
    })

    expect(days.length).toBeGreaterThan(9)

    for (const { entity, field } of days) {
      // A change of this day alone: a new record without its other fields breaks
      // another rule first, and a day nobody asks about would pass unseen.
      const asked = (day: string) => {
        const operation = { ...created(entity, newId(), { [field]: day }), kind: 'update' as const }

        return ruleRefusal(operation as never, { [field]: day }, {} as never)?.kind
      }

      expect([entity, field, asked('2026-02-30')]).toEqual([entity, field, 'client'])
      expect([entity, field, asked('2026-02-28')]).not.toEqual([entity, field, 'client'])
    }
  })
})
