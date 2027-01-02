import type { AddressInfo } from 'node:net'

import type { INestApplication } from '@nestjs/common'
import { addDays } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bankAddressProblem } from '../bank/fetching/address.js'
import { BankFetches } from '../bank/fetching/fetch.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { todayInGermany } from '../today.js'
import { type PracticeBank, startPracticeBank } from './practice-bank/practice-bank.js'
import { plantBankAccess, practiceEntries, previewBank, previewBankUrl } from './preview-bank.js'
import { admitPreviewUser, previewIdentity, PreviewRefused } from './preview-database.js'
import { openPreview } from './preview-server.js'

/** The practice bank in the preview (#1461), and that the preview asks no other. */

describe('the address of the practice bank', () => {
  it('is none unless it is named', () => {
    expect(previewBankUrl({})).toBeNull()
    expect(previewBankUrl({ PREVIEW_BANK_URL: ' ' })).toBeNull()
    expect(previewBankUrl({ PREVIEW_BANK_URL: 'http://127.0.0.1:55642' })).toBe(
      'http://127.0.0.1:55642/',
    )
  })

  it('is on this machine and nowhere else', () => {
    for (const address of [
      'https://bank.example.com/fints',
      'http://bank.example.com/',
      'http://127.0.0.1.example.com/',
      'http://127.0.0.1@example.com/',
      'http://192.168.0.10:8080/',
      'file:///etc/passwd',
      'irgendwo',
    ]) {
      expect(() => previewBankUrl({ PREVIEW_BANK_URL: address }), address).toThrow(PreviewRefused)
    }
  })

  it('is the only one the preview asks, not the next port and not a real bank', () => {
    const url = 'http://127.0.0.1:55642/'
    const { addressProblem, productId } = previewBank(url)

    expect(addressProblem(url)).toBeNull()

    for (const other of [
      'http://127.0.0.1:55643/',
      'http://127.0.0.1:55642/fints',
      'http://localhost:55642/',
      'https://127.0.0.1:55642/',
      'https://bank.example.com/fints',
      '',
    ]) {
      expect(addressProblem(other), other).not.toBeNull()
    }

    // The rule that is shipped refuses the practice bank.
    expect(bankAddressProblem(url)).not.toBeNull()
    expect(productId.length).toBeLessThanOrEqual(25)
  })
})

describe('what the practice bank has', () => {
  const today = '2026-12-29' as never
  const invoice = (number: string, openCents: number) => ({
    number,
    customerName: number,
    openCents,
  })
  const bill = (number: string, openCents: number) => ({ number, supplierName: number, openCents })

  it('is five to fetch, one too early and one noted, however many invoices are open', () => {
    for (const count of [0, 2, 3, 9]) {
      const { documents, noted } = practiceEntries(
        today,
        Array.from({ length: count }, (_, index) => invoice(`RE-${String(index)}`, 100 + index)),
        Array.from({ length: count }, (_, index) => bill(`ER-${String(index)}`, 200 + index)),
        [101, -200],
      )
      const all = documents.flat()

      expect(all.filter(({ on }) => on >= addDays(today, -14))).toHaveLength(5)
      expect(all.filter(({ on }) => on < addDays(today, -14))).toHaveLength(1)
      expect(noted).toHaveLength(1)
      // Paid in the statement of the sample data already.
      expect(all.map(({ purpose }) => purpose)).not.toContain('Rechnung RE-1')
      expect(all.map(({ purpose }) => purpose)).not.toContain('RG ER-0')

      if (count > 2) {
        expect(all.map(({ purpose }) => purpose)).toEqual(
          expect.arrayContaining(['Rechnung RE-0', 'Rechnung RE-2', 'RG ER-1']),
        )
      }
    }
  })
})

describe('the preview with the practice bank', () => {
  const tenant = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH (Vorschau)' }
  let admin: Pool
  let database: Database
  let bank: PracticeBank
  let application: INestApplication

  beforeAll(async () => {
    admin = await connect()
    await resetToMigrated()
    await admitPreviewUser(admin, tenant)
    database = Database.connect(applicationDatabaseUrl())
    bank = await startPracticeBank({ pin: 'probe-4711' })
    application = await openPreview(database, previewIdentity(tenant.id), previewBank(bank.address))
    await application.listen(0, '127.0.0.1')

    const { port } = application.getHttpServer().address() as AddressInfo

    await plantBankAccess(
      database,
      tenant.id,
      `http://127.0.0.1:${String(port)}`,
      bank.address,
      todayInGermany(),
    )
  })

  afterAll(async () => {
    await application.close()
    await bank.stop()
    await database.close()
    await admin.end()
  })

  it('fetches with a click: five new ones, and none with the second', async () => {
    const http = () => request(application.getHttpServer())

    for (const added of [5, 0]) {
      await http().post('/bank/fetch').expect(202)
      await application.get(BankFetches).settled()

      const { body } = await http().get('/bank?show=open&page=0').expect(200)

      expect(body).toMatchObject({
        openTotal: 5,
        fetching: { running: false, locked: false, last: { added }, failure: null },
      })
      expect((body as { fetching: object }).fetching).toMatchObject({ balanceDiffers: false })
    }
  })
})
