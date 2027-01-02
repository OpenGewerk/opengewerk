import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PDFDocument } from '@cantoo/pdf-lib'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { berlinClock, type TenantId } from '@opengewerk/domain'
import {
  Database,
  type FileScanner,
  FileStore,
  newId,
  type ScanResult,
  SecretKey,
  UploadLimits,
} from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { migrationsFolder } from '../database/migrations.js'
import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import {
  type MailboxConnection,
  largestMailBytes,
  MailboxRefused,
  MailboxUnreachable,
  type OpenMailbox,
} from '../mailbox/client.js'
import {
  INVOICE_MAILBOX,
  type InvoiceMailboxContext,
  InvoiceMailboxes,
  startInvoiceMailboxWorker,
  mostFilesPerMail,
  triesPerMail,
  triesPerSlowMail,
} from '../mailbox/mailbox.js'
import { ublInvoice } from '../purchase/test-received.js'
import { keepSecret } from '../secrets/store.js'
import { ApiModule } from './api.module.js'
import { IncomingFiles } from './incoming-file.js'
import { filesShown, InvoiceMailboxController } from './invoice-mailbox.controller.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The mailbox for invoices (#339), through HTTP and the pass: what a mail
 * brings is taken in, waits to be entered or is told, and the login stays
 * sealed.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const owner = as(north, 'owner')
const office = as(north, 'office')
const technician = as(north, 'technician')
const today = berlinClock(new Date()).day
const password = 'ganz-geheimes-Passwort'

interface Mail {
  readonly uid: number
  readonly source: string
  readonly size?: number
  readonly arrivedAt?: Date
}

/** The mailbox on the other side, in memory. */
let mails: Mail[]
let uidValidity: string
let uidNext: number
let failing: Error | null
let opened: MailboxConnection[]
let read: number[]
let fetched: number[]
let withheld: number | readonly number[] | 'all' | null
/** What goes wrong the next time a mailbox is closed, once. */
let closing: Error | null
/** Runs once while the server is being opened. */
let meanwhile: (() => Promise<unknown>) | null
let scan: (bytes: Uint8Array) => ScanResult | Promise<ScanResult>

const open: OpenMailbox = async (connection) => {
  const work = meanwhile

  opened.push(connection)
  meanwhile = null
  await work?.()

  if (failing !== null) {
    throw failing
  }

  const found = () =>
    mails.map((mail) => ({
      uid: mail.uid,
      size: mail.size ?? mail.source.length,
      arrivedAt: mail.arrivedAt ?? new Date(`${today}T10:00:00Z`),
    }))

  return {
    uidValidity,
    uidNext,
    after: (uid) => Promise.resolve(found().filter((mail) => mail.uid > uid)),
    since: (day) => Promise.resolve(found().filter((mail) => mail.arrivedAt >= day)),
    source: (uid) => {
      fetched.push(uid)

      if (withheld === 'all' || [withheld].flat().includes(uid)) {
        return Promise.reject(new MailboxUnreachable('Der Server antwortet nicht.'))
      }

      const mail = mails.find((each) => each.uid === uid)

      return Promise.resolve(mail === undefined ? null : new TextEncoder().encode(mail.source))
    },
    markRead: (uid) => {
      read.push(uid)

      return Promise.resolve()
    },
    close: () => {
      const error = closing

      closing = null

      return error === null ? Promise.resolve() : Promise.reject(error)
    },
    end: () => undefined,
  }
}

const scanner: FileScanner = {
  available: () => Promise.resolve(true),
  switchedOn: true,
  scan: async (bytes) => scan(bytes),
}

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let pdf: Uint8Array

/** A mail with files, as a mail program writes it. */
function mailWith(
  files: readonly { readonly name: string; readonly type: string; readonly bytes: Uint8Array }[],
  from = 'Elektro-Großhandel <rechnung@gh.example>',
): string {
  const parts = files.map(
    ({ name, type, bytes }) =>
      `--grenze\r\nContent-Type: ${type}; name="${name}"\r\nContent-Transfer-Encoding: base64\r\n` +
      `Content-Disposition: attachment; filename="${name}"\r\n\r\n${Buffer.from(bytes).toString('base64')}\r\n`,
  )

  return (
    `From: =?utf-8?B?${Buffer.from(from.split(' <')[0] ?? '').toString('base64')}?= <${from.split('<')[1] ?? ''}\r\n` +
    'Subject: Ihre Rechnung\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="grenze"\r\n\r\n' +
    `--grenze\r\nContent-Type: text/plain\r\n\r\nAnbei die Rechnung.\r\n${parts.join('')}--grenze--\r\n`
  )
}

/** A mail that was forwarded with another in it, as mail programs do it. */
function forwarding(
  mail: string,
  how = 'Content-Disposition: attachment; filename="Rechnung.eml"',
) {
  return (
    'From: Moritz <moritz@nord.example.de>\r\nSubject: WG: Ihre Rechnung\r\nMIME-Version: 1.0\r\n' +
    `Content-Type: multipart/mixed; boundary="weiter${String(mail.length)}"\r\n\r\n` +
    `--weiter${String(mail.length)}\r\nContent-Type: message/rfc822\r\n${how}\r\n\r\n${mail}\r\n` +
    `--weiter${String(mail.length)}--\r\n`
  )
}

const xml = (text = ublInvoice) => ({
  name: 'xrechnung.xml',
  type: 'application/xml',
  bytes: new TextEncoder().encode(text),
})
const paper = (name = 'Rechnung 4711.pdf') => ({
  name,
  type: 'application/octet-stream',
  bytes: pdf,
})

const http = () => request(app.getHttpServer())
const settings = {
  host: 'imap.example.de',
  security: 'tls',
  username: 'rechnung@nord.example.de',
  password,
}
const save = (body: object = settings, who = owner) =>
  http().put('/settings/invoice-mailbox').set('x-test-identity', who).send(body)
const view = async () =>
  (await http().get('/settings/invoice-mailbox').set('x-test-identity', owner).expect(200))
    .body as { mailbox: Record<string, unknown> | null; lookedAt: string | null }
const pass = async (who = office) =>
  (await http().post('/settings/invoice-mailbox/pass').set('x-test-identity', who).expect(200))
    .body as Record<string, unknown>
const waiting = async () =>
  (await http().get('/mailbox-files').set('x-test-identity', office).expect(200)).body as {
    mailbox: { problem: string | null; stopped: boolean; reading: boolean } | null
    files: { id: string; fileName: string; problem: string | null; sender: string | null }[]
  }
const received = async () =>
  (
    (await http().get('/received-invoices').set('x-test-identity', office).expect(200)).body as {
      invoices: { id: string; number: string }[]
    }
  ).invoices
const count = async (statement: string) => (await admin.query(statement)).rowCount

// Many of these read dozens of files, each in a process of its own, and one that
// is cut off goes on behind the next ones and takes their mailbox.
vi.setConfig({ testTimeout: 120_000 })

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-mailbox-'))
  database = Database.connect(applicationDatabaseUrl())

  const paperless = await PDFDocument.create()

  paperless.addPage()
  pdf = await paperless.save()

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: new FileStore(storageRoot),
        scanner,
        mail: {
          origin: 'https://nord.example.de',
          key: SecretKey.from('t'.repeat(64)),
          connect: () => {
            throw new Error('Nothing is sent here')
          },
        },
        invoiceMailbox: open,
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
  ])
  await admin.query("insert into chart_choices (tenant_id, chart) values ($1, 'skr03')", [north])
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from mailbox_files; delete from mailbox_mails; delete from incoming_invoice_positions; delete from incoming_invoices;
     delete from received_invoices; delete from invoice_mailboxes; delete from secrets; delete from files;
     commit;`,
  )
  // Thirty tries within ten minutes are for one person and not for all of these.
  ;(app.get(InvoiceMailboxController) as unknown as { tries: Map<string, number[]> }).tries.clear()
  mails = []
  uidValidity = '7'
  uidNext = 10
  failing = null
  opened = []
  read = []
  fetched = []
  withheld = null
  closing = null
  meanwhile = null
  scan = () => ({ state: 'clean' })
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('the settings of the mailbox', () => {
  it('are kept once the server took them, with the password sealed and in no log', async () => {
    await save().expect(204)
    expect(opened).toMatchObject([{ port: 993, folder: 'INBOX', password }])
    expect((await view()).mailbox).toEqual({
      host: 'imap.example.de',
      port: 993,
      security: 'tls',
      username: 'rechnung@nord.example.de',
      folder: 'INBOX',
      password: 'set',
      problem: null,
      stopped: false,
    })

    for (const table of ['audit_entries', 'secrets', 'invoice_mailboxes']) {
      const { rows } = await admin.query<{ said: string }>(
        `select row_to_json(t)::text as said from ${table} t`,
      )

      expect([table, rows.some((row) => row.said.includes(password))]).toEqual([table, false])
    }

    // Nor as it is sealed: the log is kept for good, whatever becomes of the key.
    const { rows } = await admin.query<{ sealed: string }>('select sealed from secrets')

    expect(rows).toHaveLength(1)
    expect(
      await count(
        `select 1 from audit_entries t where position('${rows[0]?.sealed ?? ''}' in row_to_json(t)::text) > 0`,
      ),
    ).toBe(0)
  })

  it('are not kept where the server refuses them or a value makes no sense', async () => {
    failing = new MailboxRefused('Die Anmeldung stimmt nicht.')
    expect((await save().expect(422)).body).toMatchObject({
      message: 'Nicht gespeichert. Die Anmeldung stimmt nicht.',
    })
    failing = null

    for (const wrong of [
      { host: 'imap://example.de' },
      { port: 0 },
      // What a form sends for "99x".
      { port: null },
      { security: 'none' },
      { username: '' },
    ]) {
      await save({ ...settings, ...wrong }).expect(400)
    }

    expect((await view()).mailbox).toBeNull()
  })

  it('send the kept password to the server and login it was typed in for, and to no other', async () => {
    const { password: _, ...without } = settings

    await save(without).expect(400)
    await save().expect(204)
    await save({ ...without, folder: 'Rechnungen' }).expect(204)
    expect(opened.at(-1)).toMatchObject({ folder: 'Rechnungen', password })
    opened = []
    await save({ ...without, host: 'mein-server.example' }).expect(400)
    await save({ ...without, username: 'anderer@nord.example.de' }).expect(400)
    await save({ ...without, security: 'starttls' }).expect(400)
    expect(opened).toEqual([])
  })

  it('are not kept where the mailbox was changed or removed while they were tried', async () => {
    const { password: _, ...without } = settings
    const remove = () =>
      http().delete('/settings/invoice-mailbox').set('x-test-identity', owner).expect(204)

    await save().expect(204)
    // The password the server took is not the one kept by now.
    meanwhile = () => save({ ...settings, password: 'ein-neues' }).expect(204)
    await save({ ...without, folder: 'Rechnungen' }).expect(409)
    expect((await view()).mailbox).toMatchObject({ folder: 'INBOX' })
    meanwhile = remove
    await save({ ...without, folder: 'Rechnungen' }).expect(409)
    expect((await view()).mailbox).toBeNull()
  })

  it('go on where reading was in the same folder, and begin anew where the numbers do not fit', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()
    uidNext = 20
    // The inbox is the same however its name is written.
    await save({ ...settings, port: 143, security: 'starttls', folder: 'inbox' }).expect(204)
    mails.push({ uid: 15, source: mailWith([xml()]) })
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 0, refused: 0 })
    uidNext = 5
    await save().expect(204)
    mails = [{ uid: 5, source: mailWith([paper('neu.pdf')]) }]
    await pass()
    expect(fetched).toEqual([10, 15, 5])
  })

  it('do not go back behind a pass that ran while they were tried', async () => {
    await save().expect(204)
    uidNext = 11
    meanwhile = async () => {
      mails = [{ uid: 11, source: mailWith([paper()]) }]
      expect(await pass()).toMatchObject({ state: 'read', files: 1 })
    }
    await save().expect(204)
    await pass()
    expect(fetched).toEqual([11])

    // Nor behind one that went on in the new numbering.
    uidNext = 3
    meanwhile = async () => {
      uidValidity = '8'
      mails = [{ uid: 3, source: mailWith([paper('neu.pdf')]) }]
      expect(await pass()).toMatchObject({ state: 'read' })
    }
    await save().expect(204)
    await pass()
    expect(fetched).toEqual([11, 3])
  })

  it('take the password to no server from before while others are being saved', async () => {
    await save().expect(204)
    opened = []

    let locked = (_: number) => {}
    let goOn = () => {}
    const held = new Promise<number>((resolve) => {
      locked = resolve
    })
    const seenWaiting = new Promise<void>((resolve) => {
      goOn = resolve
    })
    const saving = database.forTenant(
      { tenantId: north, reason: 'invoice-mailbox' },
      async (tx) => {
        const { rows } = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid,
                   pg_advisory_xact_lock(hashtextextended(${`invoice-mailbox:${north}`}, 0))`,
        )

        locked(rows[0]?.pid ?? 0)
        await seenWaiting
        await keepSecret(tx, SecretKey.from('t'.repeat(64)), north, 'imap_password', 'das-neue')
        await tx.execute(sql`update invoice_mailboxes set host = 'imap.neu.example'`)
      },
    )
    const holder = await held
    // Begun meanwhile, the pass and the screen wait for both, server and password.
    const begun = Promise.all([pass(), view()])
    const behind = async () =>
      (
        await admin.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [
          holder,
        ])
      ).rowCount
    let waitingBehind = await behind()

    for (let tries = 0; tries < 200 && waitingBehind !== 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      waitingBehind = await behind()
    }

    goOn()
    await saving

    const [, seen] = await begun

    // Without both of them behind this save, the rest would show nothing.
    expect(waitingBehind).toBe(2)
    expect(opened).toMatchObject([{ host: 'imap.neu.example', password: 'das-neue' }])
    expect(seen).toMatchObject({ mailbox: { host: 'imap.neu.example', password: 'set' } })
  })

  it('are for whoever keeps the mail settings, in the own business', async () => {
    await save(settings, office).expect(403)
    await save(settings, technician).expect(403)
    await save().expect(204)
    expect(
      (
        await http()
          .get('/settings/invoice-mailbox')
          .set('x-test-identity', as(south, 'owner'))
          .expect(200)
      ).body,
    ).toMatchObject({ mailbox: null })
    await http()
      .delete('/settings/invoice-mailbox')
      .set('x-test-identity', as(south, 'owner'))
      .expect(404)
    await http().delete('/settings/invoice-mailbox').set('x-test-identity', owner).expect(204)
    expect(await count('select 1 from secrets')).toBe(0)
    expect((await view()).mailbox).toBeNull()
  })
})

describe('trying settings', () => {
  it('is held to thirty within ten minutes, so that nobody guesses a password with it', async () => {
    const guess = () =>
      http()
        .put('/settings/invoice-mailbox')
        .set('x-test-identity', as(south, 'owner'))
        .send(settings)

    failing = new MailboxRefused('Falsches Passwort.')

    for (let tries = 0; tries < 30; tries += 1) {
      await guess().expect(422)
    }

    await guess().expect(429)
    expect(opened).toHaveLength(30)
  })
})

describe('a pass over the mailbox', () => {
  it('takes an e-invoice in, and reads no mail that was there before', async () => {
    mails = [{ uid: 9, source: mailWith([paper('alt.pdf')]) }]
    await save().expect(204)
    mails.push({ uid: 10, source: mailWith([xml()]) })
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 0, refused: 0 })
    expect(await received()).toHaveLength(1)
    expect((await waiting()).files).toEqual([])
    expect(read).toEqual([10])
    // Once and not again.
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 0 })
    expect(await received()).toHaveLength(1)
    expect((await view()).lookedAt).not.toBeNull()
  })

  it('is made by itself for every business, and one that fails holds up no other', async () => {
    const elsewhere = as(south, 'owner')
    const lookedAt = async (who: string) =>
      (
        (await http().get('/settings/invoice-mailbox').set('x-test-identity', who).expect(200))
          .body as { lookedAt: string | null }
      ).lookedAt
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await save().expect(204)
    await save(settings, elsewhere).expect(204)
    mails.push({ uid: 10, source: mailWith([xml()]) })
    closing = new Error('Die Verbindung ist weg.')
    await app.get(InvoiceMailboxes).passOverAll()
    expect(told).toHaveBeenCalledTimes(1)
    expect(await count('select distinct tenant_id from received_invoices')).toBe(2)
    mails.push({ uid: 11, source: mailWith([paper()]) })
    await app.get(InvoiceMailboxes).passOverAll()
    expect(await count('select distinct tenant_id from mailbox_files')).toBe(2)
    expect([await lookedAt(owner), await lookedAt(elsewhere)]).not.toContain(null)
    told.mockRestore()
  })

  it('begins no further mail and no further mailbox once the server shuts down', async () => {
    const mailboxes = new InvoiceMailboxes(
      app.get(Database),
      app.get(IncomingFiles),
      app.get(INVOICE_MAILBOX),
    )

    await save().expect(204)
    await save(settings, as(south, 'owner')).expect(204)
    mails = [
      { uid: 10, source: mailWith([paper()]) },
      { uid: 11, source: mailWith([xml()]) },
    ]
    scan = () => {
      mailboxes.end()

      return { state: 'clean' }
    }
    await mailboxes.passOverAll()
    // The one that was begun is taken in to the end.
    expect(await count('select 1 from mailbox_files')).toBe(1)
    expect(await count('select 1 from received_invoices')).toBe(0)
    // Whichever mailbox came first, the other was not opened.
    expect([north, south].filter((tenant) => mailboxes.lastLookedAt(tenant) !== null)).toHaveLength(
      1,
    )
    await mailboxes.passOverAll()
    expect(await count('select 1 from received_invoices')).toBe(0)
  })

  it('is waited for by the worker that stops, also where nobody asks any more', async () => {
    const mailboxes = new InvoiceMailboxes(app.get(Database), app.get(IncomingFiles), {
      ...app.get<object>(INVOICE_MAILBOX),
      answerWithinMs: 50,
    } as never)
    const worker = startInvoiceMailboxWorker(mailboxes)
    let goOn = () => {}
    const held = new Promise<void>((resolve) => {
      goOn = resolve
    })
    let stopping: Promise<void> | undefined
    let stopped = false

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    meanwhile = () => held

    try {
      expect(await mailboxes.passFor(north)).toEqual({ state: 'running' })
      stopping = worker.stop().then(() => {
        stopped = true
      })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(stopped).toBe(false)
      goOn()
      await stopping
      expect(mailboxes.reads(north)).toBe(false)
    } finally {
      goOn()
      await (stopping ?? worker.stop())
    }
  })

  it('looks at a thousand parts of a mail and no more, also across the mails inside it', async () => {
    const inside = mailWith([
      ...Array.from({ length: 600 }, (_, n) => ({
        name: `${String(n)}.txt`,
        type: 'text/plain',
        bytes: Buffer.from('x'),
      })),
    ])

    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith([
          paper(),
          ...['eins.eml', 'zwei.eml'].map((name) => ({
            name,
            type: 'application/octet-stream',
            bytes: Buffer.from(inside),
          })),
          { ...paper('Zu spät.pdf'), bytes: Buffer.concat([pdf, Buffer.from('% 2')]) },
        ]),
      },
    ]
    expect(await pass()).toMatchObject({ files: 1, refused: 1 })
    expect((await waiting()).files.map((file) => file.fileName).sort()).toEqual([
      'Rechnung 4711.pdf',
      'Weitere Anhänge',
    ])
  })

  it('lets a PDF wait with who sent it, and leaves a mail without an invoice unread', async () => {
    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([paper()]) },
      {
        uid: 11,
        source: mailWith([{ name: 'logo.png', type: 'image/png', bytes: pdf.slice(40) }]),
      },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).files).toMatchObject([
      {
        fileName: 'Rechnung 4711.pdf',
        sender: 'Elektro-Großhandel <rechnung@gh.example>',
        subject: 'Ihre Rechnung',
        receivedOn: today,
        problem: null,
      },
    ])
    expect(read).toEqual([10])

    const [file] = (await waiting()).files
    const answer = await http()
      .get(`/mailbox-files/${file?.id ?? ''}/file`)
      .set('x-test-identity', office)
      .expect(200)

    expect(answer.headers['content-type']).toBe('application/pdf')
    expect(Buffer.from(pdf).equals(answer.body as Buffer)).toBe(true)
  })

  it('keeps nothing of a file the scanner refuses, and says so', async () => {
    await save().expect(204)
    scan = () => ({ state: 'infected', signature: 'Eicar-Test' })
    mails = [{ uid: 10, source: mailWith([paper()], 'Bitte 0800 anrufen <rechnung@gh.example>') }]

    const put = vi.spyOn(FileStore.prototype, 'put')

    await admin.query(
      "insert into auth_users (id, name, email) values ('chefin', 'Christa Chefin', 'chefin@example.de')",
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'chefin', '{owner}')",
      [north],
    )
    await shipRoles(admin, north)

    await pass()
    // Nor on the disk, where no row would tell of it.
    expect(put).not.toHaveBeenCalled()
    put.mockRestore()
    expect((await waiting()).files).toMatchObject([
      { fileName: 'Rechnung 4711.pdf', problem: expect.stringContaining('Eicar-Test') },
    ])
    expect(await count('select 1 from files')).toBe(0)
    expect(read).toEqual([])

    // The notice to the owner names the address, and not what stands beside it.
    const { rows: told } = await admin.query<{ notes: string }>(
      "select notes from tasks where tenant_id = $1 and assignee_user_id = 'chefin'",
      [north],
    )

    await admin.query("delete from tasks where assignee_user_id = 'chefin'")
    await admin.query("delete from memberships where user_id = 'chefin'")
    await admin.query("delete from auth_users where id = 'chefin'")
    await admin.query('delete from tenant_roles where tenant_id = $1', [north])
    expect(told).toHaveLength(1)
    expect(told[0]?.notes).toContain('- E-Mail von rechnung@gh.example: Eicar-Test')
    expect(told[0]?.notes).not.toContain('0800')
  })

  it('tells of an attachment that is empty or no PDF, and does not pass over it', async () => {
    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith([
          { ...xml(''), name: 'leer.xml' },
          { name: 'leer.pdf', type: 'application/pdf', bytes: new Uint8Array() },
          { ...paper('kaputt.pdf'), bytes: new TextEncoder().encode('kein PDF') },
          // Sent along by a Mac, beside the file itself: nothing to tell of.
          {
            name: 'Rechnung.pdf',
            type: 'application/applefile',
            bytes: new Uint8Array([0, 5, 22, 7]),
          },
        ]),
      },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 3 })

    const { files } = await waiting()

    expect(files.map(({ fileName, problem }) => [fileName, problem]).sort()).toEqual([
      ['kaputt.pdf', 'Die Datei ist kein lesbares PDF und nicht gespeichert.'],
      ['leer.pdf', 'Die Datei ist leer.'],
      ['leer.xml', 'Die Datei ist leer.'],
    ])
    expect(read).toEqual([])
  })

  it('tries a mail again while the scanner does not answer, and goes on after it', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    scan = () => ({ state: 'failed', reason: 'Keine Verbindung.', reached: false })
    expect(await pass()).toMatchObject({ state: 'failed' })
    expect((await waiting()).mailbox?.problem).toContain('Virenscanner')
    scan = () => ({ state: 'clean' })
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).mailbox).toEqual({ problem: null, stopped: false, reading: false })
  })

  it('fetches no mail that is too large, and says where it is', async () => {
    await save().expect(204)
    mails = [
      { uid: 10, source: '', size: largestMailBytes + 1 },
      { uid: 11, source: mailWith([]), size: largestMailBytes },
    ]
    await pass()
    expect(fetched).toEqual([11])
    expect((await waiting()).files).toMatchObject([
      { problem: expect.stringContaining('liegt ungelesen im Postfach') },
    ])
  })

  it.each([
    [
      'nested without end',
      () => {
        const levels = Array.from({ length: 300 }, (_, level) => `b${String(level)}`)

        return `Subject: x\r\nMIME-Version: 1.0\r\n${levels
          .map((name) => `Content-Type: multipart/mixed; boundary="${name}"\r\n\r\n--${name}\r\n`)
          .join('')}\r\nx\r\n`
      },
      'ließ sich nicht lesen',
    ],
    [
      'with a name no database takes',
      () =>
        mailWith([xml('<anderes/>')]).replace(
          'filename="xrechnung.xml"',
          "filename*=utf-8''a%00b.xml",
        ),
      'keine Rechnung',
    ],
  ])('goes on behind a mail %s, and says so', async (_, crafted, problem) => {
    await save().expect(204)
    mails = [
      { uid: 10, source: crafted() },
      { uid: 11, source: mailWith([xml()]) },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 0, refused: 1 })
    expect((await waiting()).files).toMatchObject([{ problem: expect.stringContaining(problem) }])
  })

  it('goes on behind a mail that keeps failing, after an hour of tries', async () => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([paper('kaputt.pdf')]) },
      { uid: 11, source: mailWith([xml()]) },
    ]
    scan = (bytes) =>
      bytes.byteLength === pdf.byteLength
        ? { state: 'failed', reason: 'Zeit abgelaufen.', reached: true }
        : { state: 'clean' }

    for (let tries = 1; tries < triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    expect(await received()).toEqual([])
    expect(await mailboxes.pass(north, false)).toEqual({
      state: 'read',
      invoices: 1,
      files: 0,
      refused: 1,
    })
    expect((await waiting()).files).toMatchObject([
      { fileName: 'E-Mail', problem: expect.stringContaining('nach mehreren Versuchen') },
    ])
  })

  it.each([
    ['a full disk', Object.assign(new Error('write'), { code: 'ENOSPC', syscall: 'write' })],
    [
      'a full database',
      new Error('Failed query', {
        cause: Object.assign(new Error('disk full'), { code: '53100' }),
      }),
    ],
  ])('passes over no mail for %s, however long it lasts', async (_, error) => {
    const mailboxes = app.get(InvoiceMailboxes)
    const put = vi.spyOn(FileStore.prototype, 'put').mockRejectedValue(error)
    const said = vi.spyOn(console, 'error').mockReturnValue(undefined)

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]

    for (let tries = 0; tries <= triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    put.mockRestore()
    said.mockRestore()
    expect((await waiting()).files).toEqual([])
    expect(await mailboxes.pass(north, false)).toEqual({
      state: 'read',
      invoices: 0,
      files: 1,
      refused: 0,
    })
    expect((await waiting()).files).toMatchObject([{ problem: null }])
  })

  it('passes over no mail while the machine starts no reader for it', async () => {
    const mailboxes = app.get(InvoiceMailboxes)
    const said = vi.spyOn(console, 'error').mockReturnValue(undefined)
    const { execPath } = process

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([xml()]) }]
    process.execPath = join(storageRoot, 'nowhere')

    try {
      for (let tries = 0; tries <= triesPerMail; tries += 1) {
        expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
      }
    } finally {
      process.execPath = execPath
      said.mockRestore()
    }

    expect((await waiting()).files).toEqual([])
    expect(await mailboxes.pass(north, false)).toEqual({
      state: 'read',
      invoices: 1,
      files: 0,
      refused: 0,
    })
  })

  it('goes on behind an invoice whose papers keep the scanner for minutes, after three tries', async () => {
    const mailboxes = app.get(InvoiceMailboxes)
    const papers = ['eins', 'zwei', 'drei'].map((text) => Buffer.from(text).toString('base64'))
    let ahead = 0
    const clock = performance.now.bind(performance)
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock() + ahead)

    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith([
          xml(
            ublInvoice.replace(
              /(?=<cac:AdditionalDocumentReference><cbc:ID>nur genannt)/,
              papers
                .map(
                  (paper, index) =>
                    `<cac:AdditionalDocumentReference><cbc:ID>P${String(index)}</cbc:ID><cac:Attachment>` +
                    `<cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="P${String(index)}.pdf">${paper}` +
                    '</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>',
                )
                .join(''),
            ),
          ),
        ]),
      },
      { uid: 11, source: mailWith([paper()]) },
    ]
    // Each of them well within what one scan may take, and all of them not.
    scan = (bytes) => {
      if (bytes.byteLength === 4) {
        ahead += 100_000
      }

      return { state: 'clean' }
    }

    for (let tries = 1; tries < triesPerSlowMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'read' })
    now.mockRestore()
    expect(await pass()).toMatchObject({ state: 'read' })
    expect((await waiting()).files.map((file) => file.fileName).sort()).toEqual([
      'E-Mail',
      'Rechnung 4711.pdf',
    ])
  })

  it('leaves a mail whose many files take too long together, after three tries', async () => {
    const mailboxes = app.get(InvoiceMailboxes)
    let ahead = 0
    let scanned = 0
    const clock = performance.now.bind(performance)
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock() + ahead)

    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith(
          Array.from({ length: 20 }, (_, index) => ({
            ...paper(`${String(index)}.pdf`),
            bytes: Buffer.concat([pdf, Buffer.from(`% ${String(index)}`)]),
          })),
        ),
      },
    ]
    scan = () => {
      ahead += 100_000
      scanned += 1

      return { state: 'clean' }
    }

    mails.push({ uid: 11, source: mailWith([xml()]) })

    for (let tries = 1; tries < triesPerSlowMail; tries += 1) {
      scanned = 0
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
      expect(scanned).toBeLessThan(5)
    }

    // The hint takes no time, and the mail behind it has the pass to itself.
    expect(await mailboxes.pass(north, false)).toMatchObject({
      state: 'read',
      files: 0,
      refused: 1,
    })
    now.mockRestore()
    await pass()
    expect(await received()).toHaveLength(1)
    expect((await waiting()).files).toMatchObject([
      { fileName: 'E-Mail', problem: expect.stringContaining('nach mehreren Versuchen') },
    ])
  })

  it('waits for a scanner that is away, however long it takes to say so', async () => {
    const mailboxes = app.get(InvoiceMailboxes)
    let ahead = 0
    const clock = performance.now.bind(performance)
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock() + ahead)

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    scan = () => {
      ahead += 240_000

      return { state: 'failed', reason: 'Keine Verbindung.', reached: false }
    }

    for (let tries = 0; tries <= triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    now.mockRestore()
    scan = () => ({ state: 'clean' })
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).files).toMatchObject([{ problem: null }])
  })

  it.each([
    ['any of its mails', true],
    ['its only new mail', false],
  ])('passes over nothing while the server does not hand over %s', async (_, several) => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    withheld = several ? 'all' : 10
    mails = [
      { uid: 10, source: mailWith([paper()]) },
      ...(several ? [{ uid: 11, source: mailWith([xml()]) }] : []),
    ]

    for (let tries = 0; tries <= triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    withheld = null
    expect(await pass()).toEqual({ state: 'read', invoices: several ? 1 : 0, files: 1, refused: 0 })
    expect((await waiting()).files).toMatchObject([{ problem: null }])
  })

  it('goes on behind a mail the server lists and never hands over', async () => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    withheld = 10
    mails = [
      { uid: 10, source: mailWith([paper()]) },
      { uid: 11, source: mailWith([xml()]) },
    ]

    for (let tries = 1; tries < triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, false)).toMatchObject({ state: 'failed' })
    }

    expect(await mailboxes.pass(north, false)).toEqual({
      state: 'read',
      invoices: 1,
      files: 0,
      refused: 1,
    })
    expect((await waiting()).files).toMatchObject([{ fileName: 'E-Mail' }])
  })

  it('goes on behind several the server never hands over, however many stand together', async () => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    withheld = [10, 11, 12, 13, 14]
    mails = [
      ...withheld.map((uid) => ({ uid, source: mailWith([paper()]) })),
      { uid: 15, source: mailWith([xml()]) },
    ]

    for (let tries = 0; tries <= triesPerMail; tries += 1) {
      await mailboxes.pass(north, false)
    }

    // The first is told and passed; the next one has its own tries before it.
    expect((await waiting()).files).toMatchObject([{ fileName: 'E-Mail' }])
    expect(fetched).toContain(15)
  })

  it('holds nobody up while it reads a mail of nothing but signs, however it is written', async () => {
    const signs = Buffer.from('<'.repeat(12_000_000)).toString('base64').replace(/.{76}/g, '$&\r\n')

    await save().expect(204)
    mails = [
      {
        uid: 10,
        source:
          'Subject: x\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n' +
          `--b\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${signs}\r\n` +
          '--b\r\nContent-Type: text/html\r\n\r\n<p>x</p>\r\n--b--\r\n',
      },
    ]

    let longest = 0
    let last = performance.now()
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 10)

    expect(await pass()).toMatchObject({ state: 'read' })
    clearInterval(beat)
    // It takes the parser a second and more, and this thread none of it.
    expect(longest).toBeLessThan(700)
  })

  it('keeps a PDF nobody gets through as one to enter, and goes on', async () => {
    const endless = {
      ...paper('Endlos.pdf'),
      bytes: Buffer.from(`%PDF-1.7\n1 0 obj\n1\nendobj\nx${'1'.repeat(400_000)}`),
    }

    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([endless]) },
      { uid: 11, source: mailWith([xml()]) },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 1, refused: 0 })
    expect((await waiting()).files).toMatchObject([{ fileName: 'Endlos.pdf', problem: null }])
  }, 30_000)

  it('says of a mail that is encrypted or packed as a whole that it is, and of no other', async () => {
    const packed = (type: string, name: string) =>
      `From: gh@example.de\r\nSubject: Rechnung\r\nMIME-Version: 1.0\r\nContent-Type: ${type}; name="${name}"\r\n` +
      `Content-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${name}"\r\n\r\nMIAGCSqGSIb3DQEHAqCA\r\n`

    await save().expect(204)
    mails = [
      { uid: 10, source: packed('application/pkcs7-mime; smime-type=enveloped-data', 'smime.p7m') },
      { uid: 11, source: packed('application/ms-tnef', 'winmail.dat') },
      { uid: 12, source: packed('application/pkcs7-signature', 'smime.p7s') },
      {
        uid: 13,
        source: [
          'From: gh@example.de',
          'Subject: Rechnung',
          'MIME-Version: 1.0',
          'Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="pgp"',
          '',
          '--pgp',
          'Content-Type: application/pgp-encrypted',
          '',
          'Version: 1',
          '',
          '--pgp',
          'Content-Type: application/octet-stream; name="encrypted.asc"',
          '',
          '-----BEGIN PGP MESSAGE-----',
          '--pgp--',
          '',
        ].join('\r\n'),
      },
      // Beside a file that can be read as well.
      {
        uid: 14,
        source: mailWith([
          paper(),
          { name: 'smime.p7m', type: 'application/pkcs7-mime', bytes: Buffer.from('x') },
        ]),
      },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 4 })
    expect((await waiting()).files.map((file) => file.fileName).sort()).toEqual([
      'Rechnung 4711.pdf',
      'Verpackter Anhang',
      'Verpackter Anhang',
      'Verpackter Anhang',
      'Verpackter Anhang',
    ])
  })

  it('names a few of the files it did not keep, and counts the others', async () => {
    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith(
          Array.from({ length: 12 }, (_, index) => ({
            ...xml('<Bestellung></Bestellung>'),
            name: `${String(index)}.xml`,
          })),
        ),
      },
    ]
    expect(await pass()).toMatchObject({ files: 0, refused: 6 })

    const { files } = await waiting()

    expect(files.filter((file) => file.fileName === 'Weitere Dateien')).toMatchObject([
      { problem: expect.stringContaining('7 weitere Dateien') },
    ])
  })

  it('counts no try somebody asked for: twelve clicks are no hour', async () => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    withheld = 10
    mails = [
      { uid: 10, source: mailWith([paper()]) },
      { uid: 11, source: mailWith([xml()]) },
    ]

    for (let tries = 0; tries <= triesPerMail; tries += 1) {
      expect(await mailboxes.pass(north, true)).toMatchObject({ state: 'failed' })
    }

    expect((await waiting()).files).toEqual([])
  })

  it('reads the invoices of one mail with one measure for all of them', async () => {
    const filled = (index: number) =>
      ublInvoice.replace(
        /(<\/(?:\w+:)?Invoice>)\s*$/,
        `<!-- ${String(index)} -->${'<x/>'.repeat(300_000)}$1`,
      )

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([xml(filled(1)), xml(filled(2))]) }]
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 0, refused: 1 })
    expect((await waiting()).files).toMatchObject([
      { problem: expect.stringContaining('mehr Elemente') },
    ])
  })

  it('takes a handful of files from one mail, counted at its own business', async () => {
    const admitted = vi.spyOn(app.get(UploadLimits), 'admit')

    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith(
          Array.from({ length: mostFilesPerMail + 5 }, (_, n) => ({
            ...xml(`<anderes nummer="${String(n)}"/>`),
            name: `${String(n)}.xml`,
          })),
        ),
      },
    ]
    await pass()
    // Fifty files are read one after the other: a slow machine takes longer
    // than the answer waits.
    await app.get(InvoiceMailboxes).settled()
    // Five of them by name, the others of the fifty as a number.
    expect((await waiting()).files).toHaveLength(7)
    expect((await waiting()).files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fileName: 'Weitere Anhänge' }),
        expect.objectContaining({
          problem: expect.stringContaining(`${String(mostFilesPerMail - 5)} weitere Dateien`),
        }),
      ]),
    )
    expect(
      new Set(admitted.mock.calls.map(([who]) => `${who.tenantId} ${who.userId ?? ''}`)),
    ).toEqual(new Set([`${north} invoice-mailbox:${north}`]))
    expect(admitted).toHaveBeenCalledTimes(mostFilesPerMail)
    admitted.mockRestore()
  })

  it('takes a PDF whose mark stands behind a few other bytes, as from a hand', async () => {
    await save().expect(204)
    mails = [
      {
        uid: 10,
        source: mailWith([{ ...paper(), bytes: Buffer.concat([Buffer.from('\r\n'), pdf]) }]),
      },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).files).toMatchObject([{ problem: null }])
    expect((await admin.query('select media_type from files')).rows).toEqual([
      // No PDF by its first bytes: handed out as a download, never shown in place.
      { media_type: 'application/octet-stream' },
    ])

    const [file] = (await waiting()).files
    const handedOut = await http()
      .get(`/mailbox-files/${file?.id ?? ''}/file`)
      .set('x-test-identity', office)
      .expect(200)

    expect(handedOut.headers['content-type']).toBe('application/octet-stream')
    expect(handedOut.headers['content-disposition']).toMatch(/^attachment/)
  })

  it('takes the invoice out of a forwarded mail, however the mail is attached', async () => {
    const inline = (mail: string) => forwarding(mail, 'Content-Disposition: inline')
    // Each with other bytes: the same file twice would be one.
    const other = (name: string) => ({
      ...paper(name),
      bytes: Buffer.concat([pdf, Buffer.from(`% ${name}`)]),
    })
    const eml = {
      name: 'Rechnung.eml',
      type: 'application/octet-stream',
      bytes: new TextEncoder().encode(mailWith([other('Als Datei.pdf')])),
    }

    await save().expect(204)
    mails = [
      { uid: 10, source: forwarding(mailWith([xml()])) },
      {
        uid: 11,
        source: forwarding(mailWith([other('Darin.pdf')]), 'Content-Disposition: inline'),
      },
      { uid: 12, source: mailWith([eml]) },
      { uid: 13, source: forwarding(forwarding(mailWith([other('Zweimal.pdf')]))) },
      { uid: 14, source: inline(inline(mailWith([other('Zweimal darin.pdf')]))) },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 4, refused: 0 })
    expect((await waiting()).files.map((file) => [file.fileName, file.problem])).toEqual(
      expect.arrayContaining([
        ['Darin.pdf', null],
        ['Als Datei.pdf', null],
        ['Zweimal.pdf', null],
        ['Zweimal darin.pdf', null],
      ]),
    )
  })

  it('gives a file the ending of what it is, and never that of a program', async () => {
    const script = { ...paper('Rechnung.js'), bytes: Buffer.from('//%PDF-1.4\nWScript.Echo(1)') }

    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([script, { ...xml(), name: 'Rechnung.hta' }, paper('R.PDF')]) },
    ]
    await pass()
    expect((await waiting()).files.map(({ fileName }) => fileName).sort()).toEqual([
      'R.PDF',
      'Rechnung.js.pdf',
    ])

    const { rows } = await admin.query<{ file_name: string }>(
      'select file_name from received_invoices where tenant_id = $1',
      [north],
    )

    expect(rows).toEqual([{ file_name: 'Rechnung.hta.xml' }])
  })

  it('takes a PDF that is called like a mail for the PDF it is', async () => {
    await save().expect(204)
    // With a few bytes before its mark, as some programs write it.
    const marked = { ...paper('Rechnung.eml'), bytes: Buffer.concat([Buffer.from('\ufeff'), pdf]) }

    mails = [{ uid: 10, source: mailWith([marked]) }]
    await pass()
    expect((await waiting()).files).toMatchObject([{ fileName: 'Rechnung.eml.pdf', problem: null }])
  })

  it('says so where a mail is too deep in others, and takes what stands beside it', async () => {
    const inline = (mail: string) => forwarding(mail, 'Content-Disposition: inline')
    const deep = forwarding(forwarding(forwarding(mailWith([paper('Tief.pdf')]))))

    await save().expect(204)
    mails = [
      { uid: 10, source: deep },
      { uid: 11, source: inline(inline(inline(mailWith([paper('Auch tief.pdf')])))) },
      { uid: 12, source: mailWith([xml()]) },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 1, files: 0, refused: 2 })
    expect((await waiting()).files).toMatchObject(
      Array.from({ length: 2 }, () => ({
        fileName: 'Weitergeleitete E-Mail',
        problem: expect.stringContaining('liegt im Postfach'),
      })),
    )
  })

  it('takes nothing of the own mail a bounce gives back', async () => {
    const bounce =
      'From: MAILER-DAEMON@example.de\r\nSubject: Unzustellbar\r\nMIME-Version: 1.0\r\n' +
      'Content-Type: multipart/report; report-type=delivery-status; boundary="bericht"\r\n\r\n' +
      '--bericht\r\nContent-Type: text/plain\r\n\r\nNicht zugestellt.\r\n' +
      '--bericht\r\nContent-Type: message/delivery-status\r\n\r\nStatus: 5.1.1\r\n' +
      `--bericht\r\nContent-Type: message/rfc822\r\n\r\n${mailWith([xml(), paper()])}\r\n--bericht--\r\n`

    await save().expect(204)
    mails = [
      { uid: 10, source: bounce },
      { uid: 11, source: forwarding(bounce) },
      // A part of another mail, whose head says nothing of a report.
      { uid: 12, source: bounce.replace('multipart/report', 'multipart/mixed') },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 0 })
    expect((await waiting()).files).toEqual([])
  })

  it('says why an XML is no invoice, and takes the PDF beside an e-invoice as its paper', async () => {
    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([xml('<anderes/>')]) },
      { uid: 11, source: mailWith([xml(), paper('Zeitnachweis.pdf')]) },
    ]
    await pass()

    const [invoice] = await received()

    expect((await waiting()).files).toMatchObject([
      { fileName: 'Zeitnachweis.pdf', receivedInvoiceId: invoice?.id },
      { fileName: 'xrechnung.xml', problem: expect.stringContaining('keine Rechnung') },
    ])
  })

  it('stops after a refused login until somebody looks, and goes on after a server that was away', async () => {
    const mailboxes = app.get(InvoiceMailboxes)

    await save().expect(204)
    failing = new MailboxUnreachable('Der Server ist weg.')
    expect(await mailboxes.pass(north, false)).toEqual({
      state: 'failed',
      problem: 'Der Server ist weg.',
    })
    opened = []
    await mailboxes.pass(north, false)
    expect(opened).toHaveLength(1)

    failing = new MailboxRefused('Falsches Passwort.')
    await mailboxes.pass(north, false)
    expect((await waiting()).mailbox).toEqual({
      problem: 'Falsches Passwort.',
      stopped: true,
      reading: false,
    })
    opened = []
    expect(await mailboxes.pass(north, false)).toEqual({ state: 'stopped' })
    expect(opened).toEqual([])
    // Somebody asks: once, and not over and over with a login that is refused.
    expect(await pass()).toMatchObject({ state: 'failed' })
    expect(await pass()).toEqual({ state: 'stopped' })
    expect(opened).toHaveLength(1)
    failing = null
    await save().expect(204)
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 0 })
    expect((await waiting()).mailbox).toEqual({ problem: null, stopped: false, reading: false })
  })

  it('reads the last two weeks again where the server numbers the mails anew, and nothing twice', async () => {
    const old = new Date()

    old.setUTCDate(old.getUTCDate() - 20)
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([xml()]) }]
    await pass()
    uidValidity = '8'
    uidNext = 4
    mails = [
      { uid: 1, source: mailWith([paper('zu alt.pdf')]), arrivedAt: old },
      { uid: 2, source: mailWith([xml()]) },
      { uid: 3, source: mailWith([paper()]) },
    ]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect(await received()).toHaveLength(1)
    expect((await waiting()).files.map((file) => file.fileName)).toEqual(['Rechnung 4711.pdf'])
  })

  // The same mails, as the server hands them out under other numbers.
  const numberAnew = (validity: string, then: readonly Mail[]) => {
    uidValidity = validity
    mails = then.map((mail, index) => ({ ...mail, uid: index + 1 }))
    uidNext = mails.length + 1
  }

  it('tells nothing twice, and brings back nothing put away, where the server numbers anew', async () => {
    const at = (second: number) => new Date(Date.now() - 86_400_000 + second * 1_000)
    const broken = { ...paper('kaputt.pdf'), bytes: new Uint8Array() }
    const dealtWith: Mail[] = [
      { uid: 10, source: mailWith([broken]), arrivedAt: at(1) },
      { uid: 11, source: mailWith([paper('weg.pdf')]), arrivedAt: at(2) },
    ]

    await save().expect(204)
    mails = dealtWith
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 1 })

    const before = (await waiting()).files
    const away = before.find((file) => file.fileName === 'weg.pdf')

    await http()
      .delete(`/mailbox-files/${away?.id ?? ''}`)
      .set('x-test-identity', office)
      .expect(204)

    // One came between the last pass and the new numbers, and is no other's.
    const between = { uid: 0, source: mailWith([paper('neu.pdf')], 'Neu <neu@gh.example>') }

    numberAnew('8', [...dealtWith, between])
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).files.map((file) => file.fileName)).toEqual([
      'neu.pdf',
      ...before.filter((file) => file !== away).map((file) => file.fileName),
    ])
    // Passed over, and not left standing in front of it.
    expect(await lastUid()).toBe('3')
  })

  it('tells once more of a mail it never had, rather than take another one for it', async () => {
    const at = new Date(Date.now() - 86_400_000)

    await save().expect(204)
    mails = [{ uid: 10, source: '', size: largestMailBytes + 1, arrivedAt: at }]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 1 })
    expect(await count('select 1 from mailbox_mails')).toBe(0)
    numberAnew('8', mails)
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 1 })
  })

  it('forgets no mail that is still to be read again, however long that takes', async () => {
    const told = { uid: 10, source: mailWith([{ ...paper('leer.pdf'), bytes: new Uint8Array() }]) }

    await save().expect(204)
    mails = [told]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 1 })
    // Numbered anew, and then the server was away: what it was told of is old by now.
    await admin.query(
      `begin; set local session_replication_role = replica;
       update mailbox_mails set created_at = now() - interval '17 days'; commit;`,
    )
    numberAnew('8', [{ uid: 0, source: mailWith([paper()]) }, told])
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
    expect((await waiting()).files).toHaveLength(2)
  })

  it('reads a mail again that somebody lays into the folder once more', async () => {
    const mail = { source: mailWith([{ ...paper('leer.pdf'), bytes: new Uint8Array() }]) }

    await save().expect(204)
    mails = [{ uid: 10, ...mail }]
    await pass()
    numberAnew('8', mails)
    await pass()
    expect((await waiting()).files).toHaveLength(1)
    mails = [...mails, { uid: 2, ...mail }]
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 1 })
  })

  it('takes a mail for no other that came at the same moment and is as large', async () => {
    const at = new Date(Date.now() - 86_400_000)
    const never = mailWith([paper('nie.pdf')])
    const invoice = mailWith([paper('da.pdf')])

    await save().expect(204)
    mails = [
      { uid: 10, source: never, size: 5_000, arrivedAt: at },
      { uid: 11, source: mailWith([xml()]) },
    ]
    withheld = 10

    for (let times = 0; times < triesPerMail; times += 1) {
      await app.get(InvoiceMailboxes).passOverAll()
    }

    // The other one came between the last pass and the new numbers, and the
    // server does not hand it over at once either.
    numberAnew('8', [{ uid: 0, source: invoice, size: 5_000, arrivedAt: at }])
    withheld = 1
    expect(await pass()).toMatchObject({ state: 'failed' })
    withheld = null
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
  })

  it('takes a mail in after all that the server hands out under its new number', async () => {
    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([paper()]), arrivedAt: new Date(Date.now() - 86_400_000) },
      { uid: 11, source: mailWith([xml()]) },
    ]
    withheld = 10

    for (let times = 0; times < triesPerMail; times += 1) {
      await app.get(InvoiceMailboxes).passOverAll()
    }

    numberAnew('8', mails)
    withheld = null
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
  })

  it('does not try a mail for an hour once more that kept failing by what is in it', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    scan = () => ({ state: 'failed', reason: 'Zeit abgelaufen.', reached: true })

    for (let times = 0; times < triesPerMail; times += 1) {
      await app.get(InvoiceMailboxes).passOverAll()
    }

    expect((await waiting()).files).toHaveLength(1)
    numberAnew('8', mails)
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 0 })
    expect((await waiting()).files).toHaveLength(1)
  })

  it('passes nothing over in another mailbox, and goes on doing so in the same one', async () => {
    const againTo = async () =>
      (await admin.query<{ again_to: string }>('select again_to from invoice_mailboxes')).rows[0]
        ?.again_to

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()
    numberAnew('8', [...mails, ...mails, ...mails])
    await pass()
    expect(await againTo()).toBe('3')
    await save({ ...settings, password: 'ein-neues' }).expect(204)
    expect(await againTo()).toBe('3')
    await elsewhere()
    expect(await againTo()).toBe('0')
  })

  it('remembers a mail as long as it may be read again, and only while there is a mailbox', async () => {
    const remembered = () => count('select 1 from mailbox_mails')
    const daysAgo = (days: number) =>
      admin.query(
        `begin; set local session_replication_role = replica;
         update mailbox_mails set created_at = now() - interval '${String(days)} days'; commit;`,
      )

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()
    // Laid into the folder once more, it is as old as the last time.
    await daysAgo(15)
    mails = [{ uid: 11, source: mailWith([paper()]) }]
    await pass()
    expect(
      await count("select 1 from mailbox_mails where created_at > now() - interval '1 day'"),
    ).toBe(1)
    // A mail nothing was taken from is not kept in mind either.
    mails = [{ uid: 12, source: mailWith([]) }]
    await pass()
    expect(await remembered()).toBe(1)
    await daysAgo(15)
    mails = [{ uid: 13, source: mailWith([xml()]) }]
    await pass()
    expect(await remembered()).toBe(2)
    await daysAgo(17)
    mails = [{ uid: 14, source: mailWith([xml(ublInvoice.replace('</', '\n</'))]) }]
    await pass()
    expect(await remembered()).toBe(1)
    await http().delete('/settings/invoice-mailbox').set('x-test-identity', owner).expect(204)
    expect(await remembered()).toBe(0)
  })

  it('says of a pass that ends meanwhile that it still goes on, so that somebody asks again', async () => {
    const context = app.get<{ answerWithinMs?: number }>(INVOICE_MAILBOX)
    const mailboxes = app.get(InvoiceMailboxes)
    const database = app.get(Database)
    const reading = database.readingTenant.bind(database)
    let goOn = () => {}
    const held = new Promise<void>((resolve) => {
      goOn = resolve
    })

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    meanwhile = () => held
    context.answerWithinMs = 50

    const asked = vi.spyOn(database, 'readingTenant')

    try {
      expect(await pass()).toEqual({ state: 'running' })
      // Through between the question whether it goes on and the files.
      asked.mockImplementationOnce(async (identity, work) => {
        goOn()
        await mailboxes.settled()

        return reading(identity, work)
      })
      expect((await waiting()).mailbox?.reading).toBe(true)

      const list = await waiting()

      expect(list.mailbox?.reading).toBe(false)
      expect(list.files).toHaveLength(1)
    } finally {
      asked.mockRestore()
      goOn()
      await mailboxes.settled()
      delete context.answerWithinMs
    }
  })

  it('keeps nothing in mind of a mail that is taken in while the mailbox is removed', async () => {
    const taking = await admin.connect()

    try {
      await save().expect(204)
      await taking.query('begin')

      const { rows } = await taking.query<{ pid: number }>('select pg_backend_pid() as pid')

      // What a pass does with a mail: it is remembered, and the mailbox moves on.
      await taking.query('insert into mailbox_mails (tenant_id, mail_checksum) values ($1, $2)', [
        north,
        'a'.repeat(64),
      ])
      await taking.query('update invoice_mailboxes set last_uid = 10 where tenant_id = $1', [north])

      const removed = http()
        .delete('/settings/invoice-mailbox')
        .set('x-test-identity', owner)
        .then(({ status }) => status)
      const behind = async () =>
        (
          await admin.query(
            'select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [rows[0]?.pid],
          )
        ).rowCount
      let waitingBehind = await behind()

      for (let tries = 0; tries < 200 && waitingBehind !== 1; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        waitingBehind = await behind()
      }

      await taking.query('commit')
      expect(await removed).toBe(204)
      expect(waitingBehind).toBe(1)
      expect(await count('select 1 from mailbox_mails')).toBe(0)
    } finally {
      await taking.query('rollback')
      taking.release()
    }
  })

  it('does not lock itself and a removal of the mailbox out over a mail that came before', async () => {
    const removing = await admin.connect()

    try {
      await save().expect(204)
      mails = [{ uid: 10, source: mailWith([paper()]) }]
      await pass()
      // The same one once more, and the mailbox goes while it is taken in.
      mails = [{ uid: 11, source: mailWith([paper()]) }]
      scan = async () => {
        // Of the two, this one is to be given up where they wait for each other.
        await removing.query("begin; set local deadlock_timeout = '10ms'")
        await removing.query('select 1 from invoice_mailboxes where tenant_id = $1 for update', [
          north,
        ])

        return { state: 'clean' }
      }

      const { rows } = await removing.query<{ pid: number }>('select pg_backend_pid() as pid')
      const begun = pass()
      const behind = async () =>
        (
          await admin.query(
            'select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [rows[0]?.pid],
          )
        ).rowCount
      let waitingBehind = await behind()

      for (let tries = 0; tries < 200 && waitingBehind !== 1; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        waitingBehind = await behind()
      }

      expect(waitingBehind).toBe(1)
      // Each of them writes to the change log as well.
      await removing.query('delete from invoice_mailboxes where tenant_id = $1', [north])
      await removing.query('delete from mailbox_mails where tenant_id = $1', [north])
      await removing.query('commit')
      expect(await begun).toEqual({ state: 'busy' })
      expect(await count('select 1 from mailbox_mails')).toBe(0)
    } finally {
      await removing.query('rollback')
      removing.release()
    }
  })

  it('answers whoever asked while a long pass goes on, and says so until it is through', async () => {
    const context = app.get<{ answerWithinMs?: number }>(INVOICE_MAILBOX)
    let goOn = () => {}
    const held = new Promise<void>((resolve) => {
      goOn = resolve
    })

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    meanwhile = () => held
    context.answerWithinMs = 50

    try {
      expect(await pass()).toEqual({ state: 'running' })
      expect((await waiting()).mailbox).toEqual({ problem: null, stopped: false, reading: true })
      // Of this business and of no other.
      expect(app.get(InvoiceMailboxes).reads(south)).toBe(false)

      // Whoever shuts down waits for it as well.
      let ended = false
      const settled = app
        .get(InvoiceMailboxes)
        .settled()
        .then(() => {
          ended = true
        })

      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(ended).toBe(false)
      goOn()
      await settled

      const list = await waiting()

      expect(list.mailbox?.reading).toBe(false)
      expect(list.files).toHaveLength(1)
    } finally {
      // Also where something failed above: the next test clears the tables.
      goOn()
      await app.get(InvoiceMailboxes).settled()
      delete context.answerWithinMs
    }
  })

  it('says in the log what went wrong once nobody waits for the answer any more', async () => {
    const context = app.get<InvoiceMailboxContext & { answerWithinMs?: number }>(INVOICE_MAILBOX)
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let goOn = () => {}
    const held = new Promise<void>((resolve) => {
      goOn = resolve
    })

    await save().expect(204)
    mails = []
    const broken = new Error('Die Verbindung ist weg.')

    closing = broken
    meanwhile = () => held
    context.answerWithinMs = 50

    try {
      expect(await pass()).toEqual({ state: 'running' })
      expect(said).not.toHaveBeenCalled()
      goOn()
      await app.get(InvoiceMailboxes).settled()
      expect(said).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(north), broken)
    } finally {
      // Also where something failed above: the next test clears the tables.
      goOn()
      await app.get(InvoiceMailboxes).settled()
      delete context.answerWithinMs
      said.mockRestore()
    }
  })

  it('leaves nothing out when the password is saved after the server numbered anew', async () => {
    await save().expect(204)
    uidValidity = '8'
    uidNext = 4
    mails = [{ uid: 3, source: mailWith([paper()]) }]
    await save({ ...settings, password: 'ein-neues' }).expect(204)
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
  })

  // Another server with the same folder and the same numbering: the numbers of
  // the one would be taken for those of the other.
  const elsewhere = async () => {
    uidNext = 5
    await save({ ...settings, host: 'imap.anderswo.example' }).expect(204)
  }
  const lastUid = async () =>
    (await admin.query<{ last_uid: string }>('select last_uid from invoice_mailboxes')).rows[0]
      ?.last_uid

  it('takes nothing for a mailbox that was set up anew meanwhile', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    scan = async () => {
      await elsewhere()

      return { state: 'clean' }
    }
    expect(await pass()).toEqual({ state: 'busy' })
    expect((await waiting()).files).toEqual([])
    expect(read).toEqual([])
    expect(await lastUid()).toBe('4')
  })

  it('says nothing about a mailbox that was set up anew meanwhile', async () => {
    await save().expect(204)
    meanwhile = async () => {
      await elsewhere()
      failing = new MailboxRefused('Falsches Passwort.')
    }
    await pass()
    expect((await waiting()).mailbox).toEqual({ problem: null, stopped: false, reading: false })
    failing = null
    uidValidity = '8'
    meanwhile = elsewhere
    expect(await pass()).toEqual({ state: 'busy' })
  })

  it('keeps a name with a percent sign as the mail wrote it', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper('Rechnung%2F2026.pdf')]) }]
    await pass()
    expect((await waiting()).files).toMatchObject([{ fileName: 'Rechnung%2F2026.pdf' }])
  })
})

describe('a file that waits', () => {
  const supplier = newId<'supplier'>()
  const invoiceFrom = (mailboxFileId: string, number = 'GH-4711') => ({
    supplierId: supplier,
    mailboxFileId,
    number,
    creditNote: false,
    issuedOn: today,
    suppliedOn: today,
    receivedOn: today,
    dueOn: today,
    discounts: [],
    particulars: [],
    positions: [{ account: '3400', tax: 'standard', netCents: 10_000, taxCents: 1_900 }],
  })
  const enter = (body: object) =>
    http().post('/incoming-invoices').set('x-test-identity', office).send(body)

  beforeAll(async () => {
    await admin.query('insert into suppliers (id, tenant_id, name) values ($1, $2, $3)', [
      supplier,
      north,
      'Elektro-Großhandel',
    ])
  })

  it('hangs on the invoice it is entered as, once', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()

    const [file] = (await waiting()).files
    const form = await http()
      .get(`/incoming-invoices/form?mailed=${file?.id ?? ''}`)
      .set('x-test-identity', office)
      .expect(200)

    expect((form.body as { mailed: unknown }).mailed).toEqual({
      id: file?.id,
      name: 'Rechnung 4711.pdf',
      receivedOn: today,
    })

    const { id } = (await enter(invoiceFrom(file?.id ?? '')).expect(201)).body as { id: string }

    expect((await waiting()).files).toEqual([])
    await http().get(`/incoming-invoices/${id}/file`).set('x-test-identity', office).expect(200)
    await enter(invoiceFrom(file?.id ?? '', 'GH-4712')).expect(422)
    // The same file once more, from another mail: it is entered already.
    mails.push({ uid: 11, source: mailWith([paper()]) })
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 0, refused: 0 })

    // Turned down, that invoice is over, and the file is somebody's to look at.
    await http()
      .post(`/incoming-invoices/${id}/rejection`)
      .set('x-test-identity', as(north, 'owner'))
      .send({ version: 1, reason: 'Falsch' })
      .expect(200)
    mails.push({ uid: 12, source: mailWith([paper()]) })
    expect(await pass()).toEqual({ state: 'read', invoices: 0, files: 1, refused: 0 })
  })

  it('is entered or put away, where two do both at once', async () => {
    await save().expect(204)
    mails = Array.from({ length: 12 }, (_, index) => ({
      uid: 10 + index,
      source: mailWith([
        {
          ...paper(`${String(index)}.pdf`),
          bytes: Buffer.concat([pdf, Buffer.from(`% ${String(index)}`)]),
        },
      ]),
    }))
    await pass()

    const both = await Promise.all(
      (await waiting()).files.flatMap((file, index) => [
        enter(invoiceFrom(file.id, `GH-${String(5_000 + index)}`)).then(({ status }) => status),
        http()
          .delete(`/mailbox-files/${file.id.toUpperCase()}`)
          .set('x-test-identity', office)
          .then(({ status }) => status),
      ]),
    )

    for (let at = 0; at < both.length; at += 2) {
      expect(['201,409', '422,204']).toContain(both.slice(at, at + 2).join())
    }

    expect(both).toHaveLength(24)
  })

  it('is seen by whoever sees the invoices, and the mailbox by whoever has a right for it', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()

    const [file] = (await waiting()).files
    const get = (path: string, who: string) => http().get(path).set('x-test-identity', who)
    const adviser = as(north, 'tax_adviser')
    const auditor = as(north, 'tax_auditor')
    const itself = `/mailbox-files/${file?.id ?? ''}/file`

    for (const who of [adviser, office]) {
      await get('/mailbox-files', who).expect(200)
      await get(itself, who).expect(200)
      await get('/settings/invoice-mailbox', who).expect(403)
    }

    for (const who of [technician, auditor]) {
      await get('/mailbox-files', who).expect(403)
      await get(itself, who).expect(403)
    }

    await get(itself, as(south, 'office')).expect(404)

    // The adviser reads and takes nothing in.
    const does = (method: 'post' | 'delete', path: string, who: string) =>
      http()[method](path).set('x-test-identity', who)

    await does('post', '/settings/invoice-mailbox/pass', adviser).expect(403)
    await does('delete', `/mailbox-files/${file?.id ?? ''}`, adviser).expect(403)
    await does('delete', '/settings/invoice-mailbox', office).expect(403)
    expect((await waiting()).files).toHaveLength(1)
    expect((await view()).mailbox).not.toBeNull()
  })

  it('stands before what is only told, however much of that came since', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()
    await admin.query(
      `insert into mailbox_files (tenant_id, file_name, problem, received_on)
       select $1, 'Hinweis ' || n, 'Leer.', current_date from generate_series(1, ${String(filesShown)}) n`,
      [north],
    )

    const { files, more } = (
      await http().get('/mailbox-files').set('x-test-identity', office).expect(200)
    ).body as { files: { fileName: string }[]; more: boolean }

    expect(files).toHaveLength(filesShown)
    expect(files[0]?.fileName).toBe('Rechnung 4711.pdf')
    expect(more).toBe(true)
  })

  it('stays where all that is only told is put away, and so does what nobody named', async () => {
    const empty = (name: string) => ({ ...paper(name), bytes: new Uint8Array() })
    const names = async () => (await waiting()).files.map((file) => file.fileName).sort()
    const putAway = (body: object, who = office) =>
      http().post('/mailbox-files/notices/put-away').set('x-test-identity', who).send(body)

    await save().expect(204)
    mails = [
      { uid: 10, source: mailWith([paper(), empty('a.pdf'), empty('b.pdf'), empty('c.pdf')]) },
    ]
    await pass()

    const { files } = await waiting()
    const ids = files.filter((file) => file.fileName !== 'c.pdf').map((file) => file.id)

    expect(ids).toHaveLength(3)

    // Refused, and nothing gone all the same.
    for (const who of [technician, as(north, 'tax_adviser'), as(north, 'tax_auditor')]) {
      await putAway({ ids }, who).expect(403)
      expect(await names()).toHaveLength(4)
    }

    // Each business puts away its own.
    await putAway({ ids: files.map((file) => file.id) }, as(south, 'owner')).expect(204)
    expect(await names()).toHaveLength(4)
    await putAway({ ids }, as(north, 'bookkeeping')).expect(204)
    expect(await names()).toEqual(['Rechnung 4711.pdf', 'c.pdf'])

    for (const body of [
      {},
      { ids: [] },
      { ids: ['kein'] },
      { ids: 'alle' },
      { ids: Array.from({ length: filesShown + 1 }, () => ids[0]) },
    ]) {
      await putAway(body).expect(400)
    }

    expect(await names()).toEqual(['Rechnung 4711.pdf', 'c.pdf'])
  })

  it('goes for good once it is put away, and only from whoever takes invoices in', async () => {
    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()

    const [file] = (await waiting()).files
    const putAway = (who: string) =>
      http()
        .delete(`/mailbox-files/${file?.id ?? ''}`)
        .set('x-test-identity', who)

    await putAway(technician).expect(403)
    await putAway(as(south, 'office')).expect(409)
    expect(await count('select 1 from files')).toBe(1)
    await putAway(office).expect(204)
    expect(await count('select 1 from files')).toBe(0)
    await putAway(office).expect(409)
  })
})

describe('the rollback of 0218', () => {
  it('takes what is remembered of the mails, and can be made again', async () => {
    const text = (...path: string[]) => readFileSync(join(migrationsFolder, ...path), 'utf8')

    await save().expect(204)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()

    const client = await admin.connect()

    try {
      await client.query('begin; set local role opengewerk_owner')
      await client.query(text('down', '0218_mailbox_mails.sql'))
      expect(
        (
          await client.query(
            "select 1 from information_schema.tables where table_name = 'mailbox_mails'",
          )
        ).rowCount,
      ).toBe(0)

      for (const statement of text('0218_mailbox_mails.sql').split('--> statement-breakpoint')) {
        await client.query(statement)
      }
    } finally {
      await client.query('rollback')
      client.release()
    }
  })
})

describe('the rollback of 0217', () => {
  const rollback = readFileSync(join(migrationsFolder, 'down', '0217_invoice_mailbox.sql'), 'utf8')
  const forward = readFileSync(join(migrationsFolder, '0217_invoice_mailbox.sql'), 'utf8')
  const gone = async () => {
    const client = await admin.connect()

    try {
      await client.query('begin; set local role opengewerk_owner')
      await client.query(rollback)

      const { rowCount } = await client.query(
        "select 1 from information_schema.tables where table_name in ('invoice_mailboxes', 'mailbox_files')",
      )

      // And can be applied once more, with the kind of secret it adds.
      for (const statement of forward.split('--> statement-breakpoint')) {
        await client.query(statement)
      }

      return rowCount === 0
    } finally {
      await client.query('rollback')
      client.release()
    }
  }

  it('takes the mailbox with its login, and stops while a file waits', async () => {
    await save().expect(204)
    expect(await gone()).toBe(true)
    mails = [{ uid: 10, source: mailWith([paper()]) }]
    await pass()
    await expect(gone()).rejects.toThrow(/die Rücknahme von 0217 bricht ab/)
  })
})
