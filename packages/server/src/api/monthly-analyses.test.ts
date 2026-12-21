import 'reflect-metadata'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { Database, newId, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/** The monthly business analysis (BWA, #343) through HTTP, out of the journal of a business. */

let admin: Pool
let database: Database
let app: INestApplication
let printed = ''

const standIn: Renderer = (job) => {
  printed = job.html

  return Promise.resolve(new TextEncoder().encode('%PDF-1.7 stand-in'))
}

const http = () => request(app.getHttpServer())

async function business(name: string): Promise<TenantId> {
  const id = newId<'tenant'>() as TenantId

  await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [id])
  await admin.query(
    "insert into own_accounts (tenant_id, chart, number, name) values ($1, 'skr03', '4120', 'Gehälter'), ($1, 'skr03', '4360', 'Versicherungen'), ($1, 'skr03', '8500', 'Provisionen')",
    [id],
  )

  return id
}

async function byHand(of: TenantId, bookedOn: string, account: string, amountCents: number) {
  const { body } = await http()
    .post('/journal/manual')
    .set('x-test-identity', as(of, 'owner'))
    .send({
      chart: 'skr03',
      bookedOn,
      text: 'Von Hand',
      lines: [
        { account, side: 'debit', amountCents },
        { account: '1200', side: 'credit', amountCents },
      ],
    })
    .expect(201)

  return body as { entries: { id: string; bookedOn: string }[] }
}

const analysis = async (of: TenantId, month: string) =>
  (
    await http()
      .get(`/monthly-analyses/${month}`)
      .set('x-test-identity', as(of, 'bookkeeping'))
      .expect(200)
  ).body as {
    shown: string[]
    rows: { key: string; cents: Record<string, number> }[]
  }

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities, { renderer: standIn })],
  }).compile()

  app = built.createNestApplication()
  await app.init()
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('the analysis of a month', () => {
  it('holds the month against the one before, the year before and the year so far', async () => {
    const of = await business('Elektro Auswertung GmbH')
    const other = await business('Elektro Fremd GmbH')

    await byHand(of, '2025-03-31', '4970', 40_000)
    await byHand(of, '2025-02-10', '4970', 5_000)
    await byHand(of, '2026-01-31', '4970', 60_000)
    await byHand(of, '2026-02-28', '4970', 70_000)
    await byHand(of, '2026-03-31', '4970', 80_000)
    await byHand(of, '2026-03-01', '4360', 9_000)
    await byHand(of, '2026-04-01', '4970', 999_000)
    await byHand(other, '2026-03-15', '4970', 123_456)

    const { shown, rows } = await analysis(of, '2026-03')

    expect(shown).toEqual(['month', 'before', 'yearBefore', 'total', 'totalBefore'])
    expect(rows.find(({ key }) => key === 'other_costs')?.cents).toEqual({
      month: 80_000,
      before: 70_000,
      yearBefore: 40_000,
      total: 210_000,
      totalBefore: 45_000,
    })
    expect(rows.at(-1)).toMatchObject({
      key: 'preliminary',
      cents: { month: -89_000, total: -219_000 },
    })

    // What was taken back is no cost any more, on the day it was taken back.
    const { entries } = await byHand(of, '2026-03-30', '4970', 1_000)

    await http()
      .post(
        `/journal/${String(entries.find((entry) => entry.bookedOn === '2026-03-30')?.id)}/reversal`,
      )
      .set('x-test-identity', as(of, 'owner'))
      .send({ bookedOn: '2026-04-01' })
      .expect(201)

    const costs = async (month: string) =>
      (await analysis(of, month)).rows.find(({ key }) => key === 'other_costs')?.cents.month

    // A cost in March, and taken off again in April.
    expect([await costs('2026-03'), await costs('2026-04')]).toEqual([81_000, 998_000])
    // The books began in February of the year before.
    expect((await analysis(of, '2026-01')).shown).toEqual(['month', 'before', 'total'])
  })

  it('goes out as a PDF for the bank, and is for whoever reads the journal', async () => {
    const of = await business('Elektro & Söhne GmbH')

    await byHand(of, '2026-03-31', '4120', 80_000)

    const pdf = await http()
      .get('/monthly-analyses/2026-03/pdf')
      .set('x-test-identity', as(of, 'owner'))
      .expect(200)

    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect(pdf.headers['cache-control']).toBe('no-store')
    expect(printed).toContain('Elektro &amp; Söhne GmbH')
    expect(printed).toContain('Betriebswirtschaftliche Auswertung März 2026')
    expect(printed).toContain('-800,00')
    // Nothing was booked before: there is no month and no year to hold it against.
    expect(printed).not.toContain('Februar 2026')
    expect(printed).not.toContain('März 2025')
    expect(printed).not.toContain('Ohne Zeile')

    // With books before it, the month before stands there too, and what has no row below.
    await byHand(of, '2025-01-20', '4970', 1_100)
    await byHand(of, '2025-12-10', '4970', 2_200)
    await byHand(of, '2026-01-10', '8500', 3_300)
    await http()
      .get('/monthly-analyses/2026-01/pdf')
      .set('x-test-identity', as(of, 'owner'))
      .expect(200)

    const cellsOf = (label: string) =>
      [
        ...(
          printed.split('\n').find((line) => line.startsWith(`<tr><td>${label}</td>`)) ?? ''
        ).matchAll(/<td class="amount">([^<]*)</g),
      ].map((cell) => cell[1])

    expect(printed).toContain(
      '<th class="amount">Januar 2026</th><th class="amount">%</th><th class="amount">Dezember 2025</th><th class="amount">Januar 2025</th>',
    )
    expect(cellsOf('Sonstige Kosten')).toEqual(['0,00', '', '22,00', '11,00', '0,00', '11,00'])
    expect(printed).toContain('Ohne Zeile in der BWA, im Ergebnis nicht enthalten')
    expect(cellsOf('8500 Provisionen')).toEqual(['-33,00', '', '0,00', '0,00', '-33,00', '0,00'])

    for (const path of ['/monthly-analyses/2026-03', '/monthly-analyses/2026-03/pdf']) {
      await http().get(path).set('x-test-identity', as(of, 'office')).expect(403)
    }

    for (const key of ['2026-13', '2023-12', '2026', '9999-12']) {
      await http()
        .get(`/monthly-analyses/${key}`)
        .set('x-test-identity', as(of, 'owner'))
        .expect(404)
    }
  })
})
