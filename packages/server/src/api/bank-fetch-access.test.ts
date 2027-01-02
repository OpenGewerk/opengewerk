import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type INestApplication, Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  auditTableKeys,
  berlinClock,
  importKinds,
  type RoleKey,
  taxFirmScopes,
} from '@opengewerk/domain'
import {
  type Authentication,
  authenticationPath,
  Database,
  FileStore,
  unzip,
  newId,
  SecretKey,
} from '@opengewerk/platform-server'
import { currentCode } from '@opengewerk/platform-server/testing'
import { toNodeHandler } from 'better-auth/node'
import express from 'express'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  addStaffMember,
  createAuthentication,
  SessionIdentitySource,
} from '../authentication/access.js'
import { type FetchFailure, keepBankPin } from '../bank/fetching/access.js'
import { bankAddressProblem } from '../bank/fetching/address.js'
import { BankFetches, type BankFetching } from '../bank/fetching/fetch.js'
import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { escaped, practiceBankCode } from '../preview/practice-bank/messages.js'
import {
  plainPlay,
  type Play,
  type PracticeBank,
  practiceIban,
  practiceLogin,
  startPracticeBank,
} from '../preview/practice-bank/practice-bank.js'
import { ApiModule, type ApiOptions } from './api.module.js'
import type { IdentitySource } from './identity.js'
import { as, testIdentities } from './test-identity.js'

/**
 * What stands around fetching from a bank (#1461): who may, with the sign in
 * of an installation, that an installation has none of it, and that the PIN is
 * written nowhere, whatever a bank answers.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const origin = 'https://opengewerk.example.de'
const password = 'ein-ordentlich-langes-passwort'
const key = SecretKey.from('a key for the tests of who may fetch')
const pin = 'Geh3im-PIN'
const owner = as(north.id, 'owner')

const people = {
  owner: { email: 'chefin@nord.example.de', name: 'Christa Chefin', role: 'owner' },
  office: { email: 'buero@nord.example.de', name: 'Beate Büro', role: 'office' },
  bookkeeping: { email: 'buch@nord.example.de', name: 'Bernd Buch', role: 'bookkeeping' },
  adviser: { email: 'kanzlei@steuer.example', name: 'Karla Kanzlei', role: 'tax_adviser' },
} as const satisfies Record<string, { email: string; name: string; role: RoleKey }>

let admin: Pool
let database: Database
let authentication: Authentication
let bank: PracticeBank
const usualPlay: Play = {
  ...plainPlay,
  documents: [[{ on: '2026-12-20', cents: 100, purpose: 'Danke' }]],
}
let storageRoot: string
/** With the sign in of an installation. */
let app: INestApplication
let before = 0

/** As the preview hands it in: the one address of the practice bank and no other. */
const practising: BankFetching = {
  productId: 'UEBUNG',
  addressProblem: (address) => (address === bank.address ? null : 'Diese Adresse nicht.'),
  limits: { messageMs: 500, bankMs: 10_000, scanMs: 10_000 },
}

async function started(identities: IdentitySource, options: ApiOptions): Promise<INestApplication> {
  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        secrets: key,
        ...options,
      }),
    ],
  }).compile()
  // As the server starts it: a tax firm sends a form, and its route reads that itself.
  const application = built.createNestApplication({ bodyParser: false })

  if (options.authentication) {
    application.use(authenticationPath, toNodeHandler(options.authentication))
  }

  application.use(express.json())
  await application.listen(0, '127.0.0.1')

  return application
}

/** Runs with an application of its own, for whoever the header names. */
async function having(
  options: ApiOptions,
  work: (application: INestApplication) => Promise<void>,
): Promise<void> {
  const application = await started(testIdentities, options)

  try {
    await work(application)
  } finally {
    await application.close()
  }
}

const http = () => request(app.getHttpServer())
const contacts = () => bank.logins - before

function cookiesOf(answer: { headers: Record<string, unknown> }): string {
  const raw = answer.headers['set-cookie']
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : []

  return list.map((cookie) => cookie.split(';')[0]).join('; ')
}

/** The address an authenticator app was fed, per account that has one. */
const secondFactors = new Map<string, string>()

const post = (path: string, cookies: string, body: object = {}) =>
  http().post(path).set('cookie', cookies).set('origin', origin).send(body)

async function signedIn(person: keyof typeof people): Promise<string> {
  const { email } = people[person]
  const answer = await post(`${authenticationPath}/sign-in/email`, '', { email, password }).expect(
    200,
  )
  const totpUri = secondFactors.get(email)

  if (totpUri === undefined) {
    return cookiesOf(answer)
  }

  const verified = await post(`${authenticationPath}/two-factor/verify-totp`, cookiesOf(answer), {
    code: await currentCode(totpUri),
  }).expect(200)

  return cookiesOf(verified)
}

async function atWork(person: keyof typeof people): Promise<string> {
  const cookies = await signedIn(person)

  await post('/auth/tenant', cookies, { tenantId: north.id }).expect(201)

  return cookies
}

async function setUpSecondFactor(person: keyof typeof people): Promise<void> {
  const cookies = await signedIn(person)
  const started = await post(`${authenticationPath}/two-factor/enable`, cookies, {
    password,
    method: 'totp',
  }).expect(200)
  const totpUri = (started.body as { totpURI: string }).totpURI

  await post(`${authenticationPath}/two-factor/verify-totp`, cookies, {
    code: await currentCode(totpUri),
  }).expect(200)
  secondFactors.set(people[person].email, totpUri)
}

const keepPin = (value: string) =>
  database.forTenant({ tenantId: north.id, userId: 'test', reason: 'test' }, (tx) =>
    keepBankPin(tx, key, north.id, value),
  )

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])
  await shipRoles(admin, north.id)
  storageRoot = mkdtempSync(join(tmpdir(), 'bank-fetch-access-'))
  database = Database.connect(applicationDatabaseUrl())
  bank = await startPracticeBank({ pin })
  authentication = createAuthentication({
    database,
    secret: 'r'.repeat(64),
    trustedOrigins: [origin],
    rateLimited: false,
  })
  app = await started(new SessionIdentitySource(authentication, database), {
    authentication,
    trustedOrigins: [origin],
    bankFetching: practising,
  })

  for (const { email, name, role } of Object.values(people)) {
    await addStaffMember(authentication, database, {
      email,
      name,
      password,
      tenantId: north.id,
      roles: [role],
    })
  }

  await setUpSecondFactor('bookkeeping')
  await setUpSecondFactor('adviser')
})

afterAll(async () => {
  await app.close()
  await bank.stop()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

beforeEach(async () => {
  bank.play(usualPlay)
  await admin.query('delete from secrets')
  await admin.query('delete from bank_accesses')
  await admin.query(
    `insert into bank_accesses (tenant_id, bank_name, iban, url, bank_code, login, start_day)
       values ($1, 'Übungsbank', $2, $3, $4, $5, '2026-12-15')`,
    [north.id, practiceIban, bank.address, practiceBankCode, practiceLogin],
  )
  await keepPin(pin)
  before = bank.logins
})

describe('who may fetch, with the sign in of an installation', () => {
  it('is nobody who is not signed in', async () => {
    await http().post('/bank/fetch').expect(401)
    expect(contacts()).toBe(0)
  })

  it('is neither the office nor the tax adviser', async () => {
    for (const person of ['office', 'adviser'] as const) {
      const cookies = await atWork(person)

      await post('/bank/fetch', cookies).expect(403)
    }

    expect(contacts()).toBe(0)
  })

  it('is the owner once there is a second factor, and not before', async () => {
    await post('/bank/fetch', await atWork('owner')).expect(403)
    expect(contacts()).toBe(0)

    await setUpSecondFactor('owner')

    await post('/bank/fetch', await atWork('owner')).expect(202)
    await app.get(BankFetches).settled()
    expect(contacts()).toBe(2)
  })

  it('is whoever may read a statement in, and nobody else: what to do now is told to both', async () => {
    for (const person of ['office', 'bookkeeping', 'adviser'] as const) {
      const cookies = await atWork(person)
      const fetched = await post('/bank/fetch', cookies)

      await app.get(BankFetches).settled()

      const readIn = await http()
        .post('/bank/statements')
        .set('cookie', cookies)
        .set('origin', origin)
        .set('content-type', 'application/octet-stream')
        .set('x-file-name', 'auszug.xml')
        .send(Buffer.from('kein Auszug'))

      expect([person, fetched.status === 403, readIn.status === 403]).toEqual([
        person,
        person !== 'bookkeeping',
        person !== 'bookkeeping',
      ])
    }
  })

  it('is the bookkeeping, with its second factor', async () => {
    await post('/bank/fetch', await atWork('bookkeeping')).expect(202)
    await app.get(BankFetches).settled()
    expect(contacts()).toBe(2)
  })
})

describe('an installation', () => {
  it('has no route for it and no word of it, not even where a business has an access', async () => {
    await having({}, async (application) => {
      await request(application.getHttpServer())
        .post('/bank/fetch')
        .set('x-test-identity', owner)
        .expect(404)

      const page = await request(application.getHttpServer())
        .get('/bank')
        .set('x-test-identity', owner)
        .expect(200)

      expect(page.body).toHaveProperty('transactions')
      expect(page.body).not.toHaveProperty('fetching')
    })
    expect(contacts()).toBe(0)
  })

  // The step that hands it in (#1462) also has to bring a way to type in another PIN, which is the
  // only way out of a lock.
  it('hands in nothing that would switch it on', () => {
    const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

    expect(source('../main.ts')).not.toMatch(/bankFetching|PREVIEW_BANK/)
    // The same reading finds the module it does start.
    expect(source('../main.ts')).toContain('ApiModule.create')
  })

  it('would refuse the address of the practice bank by the rule that is shipped', async () => {
    const strict = { ...practising, addressProblem: bankAddressProblem }

    await having({ bankFetching: strict }, async (application) => {
      const click = () =>
        request(application.getHttpServer()).post('/bank/fetch').set('x-test-identity', owner)

      expect((await click().expect(422)).body).toMatchObject({
        message: expect.stringMatching(/nur über HTTPS/) as string,
      })

      await admin.query('update bank_accesses set url = $1', [
        bank.address.replace('http:', 'https:'),
      ])
      await click().expect(422)
      await application.get(BankFetches).settled()
    })
    expect(contacts()).toBe(0)
  })
})

describe('a bank that is not on this machine', () => {
  it('is not asked, whatever the rule says that is handed in', async () => {
    const lenient = { ...practising, addressProblem: () => null }

    await having({ bankFetching: lenient }, async (application) => {
      const click = () =>
        request(application.getHttpServer()).post('/bank/fetch').set('x-test-identity', owner)

      const gone = await startPracticeBank({ pin })
      const nobody = new URL(gone.address).port

      await gone.stop()

      // Names that exist nowhere: also without the rule nothing would reach anybody.
      for (const url of [
        'https://bank.invalid/',
        'http://127.0.0.1.bank.invalid/',
        'http://127.0.0.1@bank.invalid/',
        'http://localhost.invalid:55642/',
        'keine Adresse',
        // This machine by its other names, at a port nobody listens on, and one kept for examples.
        `http://127.0.0.2:${nobody}/`,
        `http://[::1]:${nobody}/`,
        `http://localhost:${nobody}/`,
        `http://0.0.0.0:${nobody}/`,
        `http://192.0.2.1:${nobody}/`,
      ]) {
        await admin.query('update bank_accesses set url = $1', [url])

        const answer = await click()

        expect([url, answer.status, answer.body]).toEqual([
          url,
          422,
          expect.objectContaining({ message: 'OpenGewerk ruft bisher nur von der Übungsbank ab.' }),
        ])
      }

      expect(
        (await admin.query('select running_until, login_open from bank_accesses')).rows,
      ).toEqual([{ running_until: null, login_open: false }])
      await admin.query('update bank_accesses set url = $1', [bank.address])
      await click().expect(202)
      await application.get(BankFetches).settled()
    })
    expect(contacts()).toBe(2)
  })
})

describe('the PIN', () => {
  const written: string[] = []

  beforeEach(() => {
    written.length = 0

    const keep = (...said: readonly unknown[]) => {
      written.push(
        said
          .map((each) =>
            each instanceof Error
              ? `${each.stack ?? ''} ${String(each.cause)}`
              : typeof each === 'string'
                ? each
                : JSON.stringify(each),
          )
          .join(' '),
      )
    }

    for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(keep)
    }

    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation(keep)
    }

    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        keep(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))

        return true
      })
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const everyFailure: readonly [string, Partial<Play>, FetchFailure][] = [
    ['the PIN at the first login', { refuses: { at: 'first', codes: [9800, 9942] } }, 'refused'],
    ['the PIN at the second login', { refuses: { at: 'second', codes: [9800, 9942] } }, 'refused'],
    ['the question for the accounts', { refuses: { at: 'accounts', codes: [9931] } }, 'refused'],
    ['the order', { refuses: { at: 'order', codes: [9210] } }, 'refused'],
    ['the whole message with the order', { refuses: { at: 'order', codes: [9800] } }, 'failed'],
    ['without an approval', { wantsApproval: { at: 'first', named: true } }, 'approval'],
    ['without an approval it names', { wantsApproval: { at: 'order', named: false } }, 'approval'],
    ['with no CAMT', { camt: false }, 'no_camt'],
    ['with no CAMT anywhere', { camtAnywhere: false }, 'no_camt'],
    ['with an account nobody asked for', { accountIban: 'DE89370400440532013000' }, 'no_account'],
    ['with silence', { silentAt: 'second' }, 'no_answer'],
    ['with nothing', { emptyAt: 'second' }, 'no_answer'],
    ['with a page of the web', { maintenanceAt: 'first' }, 'no_answer'],
    [
      'with a login nobody can read',
      {
        instead: {
          at: 'first',
          status: 200,
          segments: [{ id: 'HIBPA', version: 3, content: escaped(pin) }],
        },
      },
      'unreadable',
    ],
    ['with a document that is none', { nonsense: `<html>${pin}</html>` }, 'unreadable'],
    ['with another account', { documentIban: 'DE89370400440532013000' }, 'unreadable'],
  ]

  it('is written nowhere, whatever the bank answers and even where it repeats the PIN', async () => {
    await having({ bankFetching: practising }, async (application) => {
      const answers: string[] = []
      const ask = async (path: string, method: 'get' | 'post') => {
        const answer = await request(application.getHttpServer())
          [method](path)
          .set('x-test-identity', owner)

        answers.push(answer.text)

        return answer
      }

      for (const [what, play, failure] of everyFailure) {
        bank.play({ ...usualPlay, repeatsPin: true, ...play })
        await keepPin(pin)
        expect([what, (await ask('/bank/fetch', 'post')).status]).toEqual([what, 202])
        await application.get(BankFetches).settled()

        const page = await ask('/bank', 'get')

        expect([what, page.body]).toEqual([
          what,
          expect.objectContaining({ fetching: expect.objectContaining({ failure }) as object }),
        ])
      }

      const { rows } = await admin.query<{ text: string }>(
        `select t::text as text from bank_accesses t union all select t::text from audit_entries t
           union all select t::text from tasks t`,
      )
      const everything = [...answers, ...written, ...rows.map(({ text }) => text)].join('\n')

      expect(everything).not.toContain(pin)
      // What would be seen, were it there: the login in the rows, and each way to write a line.
      expect(rows.map(({ text }) => text).join('\n')).toContain(practiceLogin)
      expect(written.join('\n')).toContain('refused (9800, 9942)')
      expect(written.filter((line) => line.startsWith('A fetch from a bank'))).toHaveLength(
        everyFailure.length,
      )
      new Logger('Probe').error('seen in the logger')
      console.info('seen in the console')
      process.stdout.write('seen in stdout')
      process.stderr.write('seen in stderr')
      expect(written.slice(-4)).toEqual([
        'seen in the logger',
        'seen in the console',
        'seen in stdout',
        'seen in stderr',
      ])
    })
  })
})

describe('what leaves the application', () => {
  it('names to an audit (#345, #346) and in the log what was fetched, and neither PIN nor login at the bank', async () => {
    const printed: string[] = []

    await having(
      {
        bankFetching: practising,
        renderer: (job) => {
          printed.push(JSON.stringify(job))

          return Promise.resolve(new TextEncoder().encode('%PDF-1.7'))
        },
      },
      async (application) => {
        const call = (method: 'get' | 'post' | 'put', path: string, who = owner) =>
          request(application.getHttpServer())[method](path).set('x-test-identity', who)

        await admin.query(
          "insert into chart_choices (tenant_id, chart) values ($1, 'skr03') on conflict do nothing",
          [north.id],
        )
        bank.play({
          ...plainPlay,
          documents: [[{ on: '2026-12-21', cents: -790, purpose: 'Entgelt Probe' }]],
        })
        await call('post', '/bank/fetch').expect(202)
        await application.get(BankFetches).settled()

        const page = (await call('get', '/bank').expect(200)).body as {
          transactions: { id: string; purpose: string }[]
        }
        const fee = page.transactions.find(({ purpose }) => purpose.includes('Entgelt Probe'))

        await call('post', `/bank/transactions/${fee?.id ?? ''}/booking`)
          .send({ account: '4970', text: 'Entgelt Probe' })
          .expect(204)

        const today = berlinClock(new Date()).day
        const { id } = (
          await call('post', '/tax-audits')
            .send({ from: '2026-01-01', until: today, openUntil: today })
            .expect(201)
        ).body as { id: string }
        const archive = await call('post', `/tax-audits/${id}/files`)
          .buffer(true)
          .parse((response, done) => {
            const pieces: Buffer[] = []

            response.on('data', (piece: Buffer) => pieces.push(piece))
            response.on('end', () => {
              done(null, Buffer.concat(pieces))
            })
          })
          .expect(201)
        const files = unzip(archive.body as Buffer, 10_000_000).map(
          ({ path, bytes }) => `${path}\n${new TextDecoder().decode(bytes)}`,
        )

        expect(files.length).toBeGreaterThan(auditTableKeys.length)

        const read: string[] = []

        for (const key of auditTableKeys) {
          read.push(
            (
              await call('get', `/tax-audit-data/${id}/${key}`, as(north.id, 'tax_auditor')).expect(
                200,
              )
            ).text,
          )
        }

        await call('post', '/procedure-documentation/versions').expect(201)

        const { body } = await call('get', '/procedure-documentation').expect(200)
        const [version] = (body as { versions: { id: string }[] }).versions

        await call('get', `/procedure-documentation/versions/${version?.id ?? ''}/pdf`).expect(200)

        // The log as the page has it, and as a table for a file.
        const log = [
          (await call('get', '/audit/changes?table=bank_accesses').expect(200)).text,
          (await call('get', '/audit/table?format=csv').expect(200)).text,
        ]

        expect(log[0]).toContain('"login"')
        expect(log[1]).toContain('Kennung bei der Bank')

        // Each of them has something to say, about what was fetched too.
        expect(files.join('\n')).toContain('Entgelt Probe')
        expect(read.join('\n')).toContain('Entgelt Probe')
        expect(printed.join('\n')).toContain('Kontoauszüge im Format CAMT')

        const { rows } = await admin.query<{ sealed: string; system_id: string | null }>(
          `select s.sealed, a.system_id from secrets s, bank_accesses a where s.purpose = 'bank_pin'`,
        )
        const secrets = [pin, practiceLogin, rows[0]?.sealed, rows[0]?.system_id]

        for (const secret of secrets) {
          expect(secret).toMatch(/.{4}/)

          for (const text of [...files, ...read, ...printed, ...log]) {
            expect(text).not.toContain(secret)
          }
        }
      },
    )
  })

  // Next to the audit: the hub of a tax firm (#351, #352) and the lists that go out as a table (#349).
  it('shows a tax firm and a list for a file the booking, and nothing of the access', async () => {
    const options = { bankFetching: practising, trustedOrigins: [origin] }

    await having(options, async (application) => {
      const http = () => request(application.getHttpServer())
      const own = (path: string) => http().get(path).set('x-test-identity', owner)

      await admin.query(
        "insert into chart_choices (tenant_id, chart) values ($1, 'skr03') on conflict do nothing",
        [north.id],
      )
      bank.play({
        ...plainPlay,
        documents: [[{ on: '2026-12-22', cents: -890, purpose: 'Entgelt Kanzlei' }]],
      })
      await http().post('/bank/fetch').set('x-test-identity', owner).expect(202)
      await application.get(BankFetches).settled()

      const page = (await own('/bank').expect(200)).body as {
        transactions: { id: string; purpose: string }[]
      }
      const fee = page.transactions.find(({ purpose }) => purpose.includes('Entgelt Kanzlei'))

      await http()
        .post(`/bank/transactions/${fee?.id ?? ''}/booking`)
        .set('x-test-identity', owner)
        .send({ account: '4970', text: 'Entgelt Kanzlei' })
        .expect(204)

      const { code } = (
        await http()
          .post('/tax-firms')
          .set('x-test-identity', owner)
          .send({ name: 'Kanzlei Probe', scopes: taxFirmScopes })
          .expect(201)
      ).body as { code: string }
      const { access_token: token } = (
        await http()
          .post('/api/kanzlei/v1/token')
          .type('form')
          .send({ grant_type: 'authorization_code', code })
          .expect(200)
      ).body as { access_token: string }
      const firm = (path: string) =>
        http().get(`/api/kanzlei/v1/${path}`).set('authorization', `Bearer ${token}`)
      const today = berlinClock(new Date()).day
      const shown: string[] = []

      for (const path of [
        `journal?from=2026-01-01&to=${today}`,
        'accounts',
        `balances?as_of=${today}`,
        'open-items',
        'periods?year=2026',
        'access-log',
      ]) {
        const answer = await firm(path)

        expect([path, answer.status]).toEqual([path, 200])
        shown.push(answer.text)
      }

      expect(shown[0]).toContain('Entgelt Kanzlei')

      const { rows } = await admin.query<Record<'id' | 'sealed' | 'system_id' | 'sha256', string>>(
        `select a.id, a.system_id, s.sealed,
                (select b.file_sha256 from bank_statements b order by b.created_at desc limit 1) as sha256
           from bank_accesses a, secrets s where s.purpose = 'bank_pin'`,
      )
      const access = rows[0]

      // Neither the access nor the file that was fetched is a document a firm may ask for.
      for (const path of [
        `documents/${access?.id ?? ''}`,
        `documents/${access?.id ?? ''}/files/${access?.sha256 ?? ''}`,
        `documents/${fee?.id ?? ''}`,
      ]) {
        const answer = await firm(path)

        expect([path, answer.status]).toEqual([path, 404])
        shown.push(answer.text)
      }

      for (const kind of importKinds) {
        shown.push((await own(`/data-export/${kind}?format=csv`).expect(200)).text)
      }

      await own('/data-export/bank_accesses?format=csv').expect(404)
      shown.push((await own('/tax-firms').expect(200)).text)

      for (const secret of [pin, practiceLogin, access?.sealed, access?.system_id, bank.address]) {
        expect(secret).toMatch(/.{4}/)

        for (const text of shown) {
          expect(text).not.toContain(secret)
        }
      }
    })
  })
})
