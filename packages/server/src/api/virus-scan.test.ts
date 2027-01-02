import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { addDays, type RoleKey, type TenantId } from '@opengewerk/domain'
import { Database, type FileScanner, FileStore, newId } from '@opengewerk/platform-server'
import type { Pool, PoolClient } from 'pg'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import {
  findingLine,
  infectedFileTasks,
  infectedFileTaskTitle,
  infectedTellingLimits,
} from '../files/infected.js'
import { tasks } from '../database/schema/tasks.js'
import { jpegPicture } from '../documents/test-pictures.js'
import { runDeadlineCycle } from '../deadlines/engine.js'
import { tellInfectedFile } from '../notifications/infected-file.js'
import { removeMailServer } from '../mail/server-settings.js'
import { infectedFileByMail } from '../notifications/notify.js'
import { pushInfectedFile } from '../notifications/push.js'
import { infectedFilePush } from '../notifications/templates.js'
import { pushes as pushStoreOf } from '../push/outbox.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { type Somebody, testIdentities as identities } from './test-identity.js'

/**
 * The virus scan of the files of a business (#340), with a scanner that finds
 * every file holding the word VIRUS: a file it refuses is not stored, and
 * whoever leads the business gets a task, once per file.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }

const people = {
  chefin: { name: 'Christa Chefin', roles: ['owner'], blocked: false },
  zweite: { name: 'Zora Zweite', roles: ['owner'], blocked: false },
  alt: { name: 'Albert Alt', roles: ['owner'], blocked: true },
  max: { name: 'Max Monteur', roles: ['technician'], blocked: false },
} as const

type Person = keyof typeof people

const scanner: FileScanner = {
  switchedOn: true,
  scan: (bytes) =>
    Promise.resolve(
      Buffer.from(bytes).toString('latin1').includes('VIRUS')
        ? { state: 'infected', signature: 'Probe-Signatur' }
        : { state: 'clean' },
    ),
  available: () => Promise.resolve(true),
}

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string

function as(person: Person): string {
  return JSON.stringify({
    userId: person,
    tenantId: north.id,
    roles: [...people[person].roles] as RoleKey[],
  } satisfies Somebody)
}

function hashOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function upload(bytes: Buffer, who: Person = 'max') {
  return request(app.getHttpServer())
    .put(`/files/${hashOf(bytes)}`)
    .set('x-test-identity', as(who))
    .set('Content-Type', 'application/octet-stream')
    .set('X-Media-Type', 'image/jpeg')
    .send(bytes)
}

/**
 * Noon of today in Berlin, the clock running on from there: a test that asks
 * for the day twice cannot have midnight fall between (CodeRabbit on #1302).
 * Real time goes on, so that deadlines and waits are what they are.
 */
function fromNoon() {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date(`${todayInGermany()}T11:00:00Z`))
}

async function tasksAbout(bytes: Buffer, hash = hashOf(bytes)) {
  const { rows } = await admin.query<{ assignee_user_id: string; notes: string }>(
    `select assignee_user_id, notes from tasks
      where title = $1 and notes like $2 order by assignee_user_id`,
    [infectedFileTaskTitle, `%${hash}%`],
  )

  return rows
}

/** Whether the bytes have a row, or lie in the store at all. */
async function storedFile(bytes: Buffer): Promise<boolean> {
  const hash = hashOf(bytes)
  const { rows } = await admin.query('select 1 from files where sha256 = $1', [hash])

  return rows.length > 0 || existsSync(join(storageRoot, hash.slice(0, 2), hash.slice(2, 4), hash))
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2)', [north.id, north.name])
  await shipRoles(admin, north.id)
  // A mail server set up: without one, no mail of a finding is written.
  await admin.query(
    `insert into mail_settings (tenant_id, host, port, security, from_address)
     values ($1, 'mail.example.de', 587, 'starttls', 'buero@nord.example')`,
    [north.id],
  )

  for (const [userId, person] of Object.entries(people)) {
    await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
      userId,
      person.name,
      `${userId}@example.de`,
    ])
    await admin.query(
      'insert into memberships (tenant_id, user_id, roles, blocked_at) values ($1, $2, $3, $4)',
      [north.id, userId, [...person.roles], person.blocked ? new Date() : null],
    )
  }

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-virus-scan-'))
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, { files: new FileStore(storageRoot), scanner }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')
})

afterAll(async () => {
  // Each step whatever came before failed: one that was never made throws,
  // and the next still runs.
  const steps = [
    () => app.close(),
    () => database.close(),
    () => admin.end(),
    () => {
      rmSync(storageRoot, { recursive: true, force: true })
    },
  ]

  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      console.error('Cleaning up after the virus scan tests failed:', error)
    }
  }
})

describe('a file the virus scanner refuses', () => {
  it('is not stored, and every owner still at work gets one task about it', async () => {
    const photo = Buffer.from('JPEG mit VIRUS darin')
    const answer = await upload(photo).expect(422)

    expect((answer.body as { message: string }).message).toContain('Probe-Signatur')
    expect(await storedFile(photo)).toBe(false)

    const tasks = await tasksAbout(photo)

    expect(tasks.map((task) => task.assignee_user_id)).toEqual(['chefin', 'zweite'])
    expect(tasks[0]?.notes).toContain('- Max Monteur: Probe-Signatur')
    expect(tasks[0]?.notes).toContain('Probe-Signatur')

    // The same bytes from another device leave no second task.
    await upload(photo, 'chefin').expect(422)
    expect(await tasksAbout(photo)).toHaveLength(2)
  })

  it('is not taken as the logo of the letterhead either', async () => {
    const logo = Buffer.concat([png, Buffer.from('VIRUS')])

    await request(app.getHttpServer())
      .put('/settings/letterhead/logo')
      .set('x-test-identity', as('chefin'))
      .set('content-type', 'image/png')
      .send(logo)
      .expect(422)

    expect(await storedFile(logo)).toBe(false)
    expect(await tasksAbout(logo)).toHaveLength(2)
  })
})

describe('a letter paper the virus scanner refuses (#1411)', () => {
  it('is not kept either, and says what was found', async () => {
    const paper = Buffer.concat([jpegPicture(), Buffer.from('VIRUS')])
    const answer = await request(app.getHttpServer())
      .put('/settings/letterhead/paper/draft')
      .set('x-test-identity', as('chefin'))
      .set('content-type', 'image/jpeg')
      .send(paper)
      .expect(422)

    expect((answer.body as { message: string }).message).toContain('Probe-Signatur')
    expect(await storedFile(paper)).toBe(false)
    expect(await tasksAbout(paper)).toHaveLength(2)
  })
})

describe('a delivery of a supplier the virus scanner refuses', () => {
  it('is not stored either', async () => {
    const { rows } = await admin.query<{ id: string }>(
      `insert into suppliers (tenant_id, name) values ($1, 'Hansa Elektro') returning id`,
      [north.id],
    )
    const delivery = Buffer.from('DATANORM mit VIRUS')

    await request(app.getHttpServer())
      .put(`/suppliers/${String(rows[0]?.id)}/imports/files/${hashOf(delivery)}`)
      .set('x-test-identity', as('chefin'))
      .set('Content-Type', 'application/octet-stream')
      .send(delivery)
      .expect(422)

    expect(await storedFile(delivery)).toBe(false)
    expect(await tasksAbout(delivery)).toHaveLength(2)
  })
})

describe('a file the virus scanner passes', () => {
  it('is stored, and nobody gets a task', async () => {
    const photo = Buffer.from('JPEG ohne Befund')

    await upload(photo).expect(200)
    expect(await storedFile(photo)).toBe(true)
    expect(await tasksAbout(photo)).toEqual([])
  })
})

describe('the refused files of a day', () => {
  beforeEach(fromNoon)
  afterEach(() => {
    vi.useRealTimers()
  })

  it('land in one task per owner, the first twenty named and the rest counted', async () => {
    for (let index = 0; index < 25; index += 1) {
      await upload(Buffer.from(`Variante ${String(index)} mit VIRUS`)).expect(422)
    }

    const { rows } = await admin.query<{ assignee_user_id: string; notes: string }>(
      'select assignee_user_id, notes from tasks where title = $1 order by assignee_user_id',
      [infectedFileTaskTitle],
    )

    expect(rows.map((row) => row.assignee_user_id)).toEqual(['chefin', 'zweite'])
    expect(rows[0]?.notes.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(20)
    expect(rows[0]?.notes).toMatch(/Dazu \d+ weitere\.$/)
  })

  it('keep one task per owner when one was ticked off, and open it again for a new finding', async () => {
    // A day with one finding so far, ticked off.
    await admin.query('delete from tasks where title = $1', [infectedFileTaskTitle])
    await upload(Buffer.from('Der erste VIRUS des Tages')).expect(422)
    await admin.query(`update tasks set status = 'done' where title = $1`, [infectedFileTaskTitle])

    const late = Buffer.from('Nach dem Abhaken noch ein VIRUS')

    await upload(late).expect(422)

    const { rows } = await admin.query<{ assignee_user_id: string; status: string }>(
      'select assignee_user_id, status from tasks where title = $1 order by assignee_user_id',
      [infectedFileTaskTitle],
    )

    expect(rows).toEqual([
      { assignee_user_id: 'chefin', status: 'open' },
      { assignee_user_id: 'zweite', status: 'open' },
    ])

    // The same file again after the task was ticked off opens it again too,
    // and names it once.
    await admin.query(`update tasks set status = 'done' where title = $1`, [infectedFileTaskTitle])
    await upload(late).expect(422)

    const again = await admin.query<{ status: string; notes: string }>(
      'select status, notes from tasks where title = $1 order by assignee_user_id',
      [infectedFileTaskTitle],
    )

    expect(again.rows.map((row) => row.status)).toEqual(['open', 'open'])
    expect(again.rows[0]?.notes.split(hashOf(late))).toHaveLength(2)
  })
})

describe('the task about refused files', () => {
  beforeEach(fromNoon)
  afterEach(() => {
    vi.useRealTimers()
  })

  it('names each finding on one line, whatever the name of its sender holds', () => {
    const file = {
      signature: 'Probe-Signatur',
      mediaType: 'image/jpeg',
      sizeBytes: 2_000,
      sha256: 'ab'.repeat(32),
    }

    expect(findingLine('Anna\n- Werkstatt', file).split('\n')).toHaveLength(1)
    expect(findingLine('Anna\n- Werkstatt', file)).toContain('- Anna - Werkstatt: Probe-Signatur')
    expect(findingLine('Max Monteur', file)).toContain('- Max Monteur: Probe-Signatur')
    // A name without a break keeps its spaces.
    expect(findingLine('Max  Monteur', file)).toContain('- Max  Monteur: Probe-Signatur')

    // A name of many spaces costs one pass, not one for every space.
    const started = performance.now()

    findingLine(`A${' '.repeat(60_000)}B`, file)
    expect(performance.now() - started).toBeLessThan(100)
  })

  it('leaves a task somebody made by hand with the same title as it is', async () => {
    await admin.query('delete from tasks where title = $1', [infectedFileTaskTitle])

    const [made] = await database.forTenant({ tenantId: north.id, userId: 'chefin' }, (tx) =>
      tx
        .insert(tasks)
        .values({
          tenantId: north.id,
          title: infectedFileTaskTitle,
          notes: 'Von Hand.',
          dueOn: todayInGermany(),
          assigneeUserId: 'chefin',
          status: 'done',
        })
        .returning(),
    )

    await upload(Buffer.from('Ein VIRUS neben der eigenen Aufgabe')).expect(422)

    const { rows } = await admin.query<{ id: string; notes: string; status: string }>(
      'select id, notes, status from tasks where title = $1 and assignee_user_id = $2 order by created_at',
      [infectedFileTaskTitle, 'chefin'],
    )

    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.id === made?.id)).toMatchObject({
      notes: 'Von Hand.',
      status: 'done',
    })
  })

  it('names the sender "Jemand" where the name cannot be read in time, and tells it all the same', async () => {
    const before = infectedTellingLimits.databaseMs
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const sha256 = '12'.repeat(32)
    const holder = await admin.connect()

    try {
      infectedTellingLimits.databaseMs = 300
      await holder.query('begin')
      await holder.query('lock table auth_users in access exclusive mode')
      await tell(max, {
        signature: 'Probe-Signatur',
        mediaType: 'image/jpeg',
        sizeBytes: 2_000,
        sha256,
      })
    } finally {
      await holder.query('rollback')
      holder.release()
      infectedTellingLimits.databaseMs = before
    }

    const told = await tasksAbout(Buffer.alloc(0), sha256)

    expect(told).toHaveLength(2)
    expect(told.map((task) => (task as { notes: string }).notes).join('\n')).toContain(
      '- Jemand: Probe-Signatur',
    )
  })

  it('ends within its own time when the lock of the business is held, and holds nothing after', async () => {
    const before = infectedTellingLimits.databaseMs
    const key = `infected:${north.id}`
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const finding = (sha256: string) => ({
      signature: 'Probe-Signatur',
      mediaType: 'image/jpeg',
      sizeBytes: 2_000,
      sha256,
    })
    let holder: PoolClient | undefined
    let broken = false

    try {
      infectedTellingLimits.databaseMs = 300
      holder = await admin.connect()
      await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [key])

      const started = performance.now()

      // The database ends the wait for the lock, not anything before it.
      const refusal = await tell(max, finding('cd'.repeat(32))).then(
        () => null,
        (error: unknown) => error as { cause?: unknown },
      )

      expect(String(refusal?.cause)).toMatch(/lock timeout|statement timeout/)
      expect(performance.now() - started).toBeLessThan(5_000)

      await holder.query('select pg_advisory_unlock(hashtextextended($1, 0))', [key])
      // With the lock free again, the next finding is told as ever.
      await tell(max, finding('ef'.repeat(32)))
      expect(await tasksAbout(Buffer.alloc(0), 'ef'.repeat(32))).toHaveLength(2)
    } catch (error) {
      broken = true

      throw error
    } finally {
      infectedTellingLimits.databaseMs = before
      // A client whose lock is in doubt does not go back to the pool.
      holder?.release(broken)
    }
  })
})

describe('a refused file told by mail and by push (#1299)', () => {
  beforeEach(fromNoon)
  afterEach(() => {
    vi.useRealTimers()
  })

  let count = 0
  /** A new file with a finding each time, so that no two are the same bytes. */
  const infected = () => Buffer.from(`VIRUS Probe ${String((count += 1))}`)

  async function device(person: Person): Promise<void> {
    await admin.query(
      `insert into push_subscriptions (tenant_id, user_id, entry, label, endpoint, p256dh, auth)
       values ($1, $2, 'office', 'Rechner', $3, 'p', 'a')`,
      [north.id, person, `https://push.example.com/${person}/${newId()}`],
    )
  }

  async function mails() {
    const { rows } = await admin.query<{ to: string; subject: string; body: string }>(
      `select recipient_address as to, subject, body from mail_outbox
        where kind = 'infected_file' order by recipient_address`,
    )

    return rows
  }

  async function pushes() {
    const { rows } = await admin.query<{ user: string; title: string; body: string }>(
      `select s.user_id as user, o.title, o.body from push_outbox o
         join push_subscriptions s on s.id = o.subscription_id
        where o.kind = 'infected_file' order by s.user_id`,
    )

    return rows
  }

  beforeEach(async () => {
    await admin.query('delete from infected_file_marks')
    await admin.query('delete from push_outbox')
    await admin.query('delete from push_opt_outs')
    await admin.query('delete from push_subscriptions')
    await admin.query(`delete from mail_outbox where kind = 'infected_file'`)
    // The mail names the first finding of today's task: one of an earlier
    // test would stand in for the finding of this one.
    await admin.query('delete from tasks where title = $1', [infectedFileTaskTitle])

    for (const person of Object.keys(people) as Person[]) {
      await device(person)
    }
  })

  it('goes once a day to every owner still at work, the mail with the finding, the push without', async () => {
    const first = infected()

    await upload(first).expect(422)
    await upload(infected()).expect(422)

    const written = await mails()

    expect(written.map((mail) => mail.to)).toEqual(['chefin@example.de', 'zweite@example.de'])
    expect(written[0]?.subject).toBe('Datei mit Schadsoftware abgewiesen')
    // Who sent it, what was found and the checksum, as the task names it.
    expect(written[0]?.body).toContain('Max Monteur: Probe-Signatur')
    expect(written[0]?.body).toContain(`Prüfsumme ${hashOf(first)}`)

    const rung = await pushes()

    // Only that a file was refused, the same words for both: no sender, no
    // signature and no checksum, neither in the title nor in the text.
    expect(rung).toEqual([
      { user: 'chefin', ...infectedFilePush() },
      { user: 'zweite', ...infectedFilePush() },
    ])
    expect(rung.map((message) => `${message.title} ${message.body}`).join(' ')).not.toMatch(
      /Max|Probe-Signatur|Prüfsumme/,
    )
  })

  it('rings the devices while the mail of the same finding still waits for a lock', async () => {
    // What only the mail reads, held by a transaction that has not committed:
    // the mail waits for it, the push must not.
    const holder = await admin.connect()
    const before = infectedTellingLimits.databaseMs

    try {
      infectedTellingLimits.databaseMs = 3_000
      await holder.query('begin')
      await holder.query('lock table mail_settings in access exclusive mode')
      const locked = (await holder.query<{ at: Date }>('select clock_timestamp() as at')).rows[0]
        ?.at

      await upload(infected()).expect(422)

      // Every push written well before the mails give up, the second owner's
      // too: a push that waited for a mail, its own or another owner's, would
      // be written only once that one's time ran out.
      const { rows } = await admin.query<{ after: number }>(
        `select extract(epoch from max(created_at) - $1::timestamptz)::float as after
           from push_outbox where kind = 'infected_file'`,
        [locked],
      )

      expect(rows[0]?.after).toBeLessThan(infectedTellingLimits.databaseMs / 2_000)
      // And both owners rung, not only the first.
      expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
    } finally {
      await holder.query('rollback')
      holder.release()
      // Past its deadline every telling of the finding has ended, written or
      // given up, so that none lands in the next test.
      await new Promise((resolve) => setTimeout(resolve, 3_500))
      infectedTellingLimits.databaseMs = before
    }
  })

  it('sends no mail of a finding whose mail server is removed while it is written', async () => {
    // The mail read the settings and waits for the membership where it is
    // written; the removal starts meanwhile. Behind the lock of the settings
    // one of the two comes first: the mail, and the removal gives it up, or
    // the removal, and the mail asks again and writes none.
    const member = await admin.connect()
    const pid = Number((await member.query('select pg_backend_pid() as pid')).rows[0]?.pid)

    try {
      await member.query('begin')
      await member.query(
        `select 1 from memberships where tenant_id = $1 and user_id = 'chefin' for update`,
        [north.id],
      )

      const mailing = infectedFileByMail(
        database,
        north.id,
        { kind: 'infected_file', userId: 'chefin', day: todayInGermany(), finding: '- x' },
        { origin: '' },
      )

      await waitingBehind(pid)
      const removing = removeMailServer(database, { tenantId: north.id, userId: 'chefin' })

      // The removal waits for the mail, which holds the lock of the settings.
      await new Promise((resolve) => setTimeout(resolve, 200))
      await member.query('rollback')
      await mailing
      await removing

      const { rows } = await admin.query<{ status: string }>(
        `select status from mail_outbox where kind = 'infected_file'`,
      )

      // Here the mail came first, and the removal gave it up: none waits to go out.
      expect(rows).toEqual([{ status: 'failed' }])
    } finally {
      await member.query('rollback').catch(() => undefined)
      member.release()
      await admin.query(
        `insert into mail_settings (tenant_id, host, port, security, from_address)
         values ($1, 'mail.example.de', 587, 'starttls', 'buero@nord.example')
         on conflict do nothing`,
        [north.id],
      )
    }
  })

  it('writes no mail where its mail server was removed first, and asks again behind the lock', async () => {
    // The removal holds the lock of the settings and has deleted them; the
    // mail read them before and waits behind the lock where it writes.
    const holder = await admin.connect()
    const pid = Number((await holder.query('select pg_backend_pid() as pid')).rows[0]?.pid)

    try {
      await holder.query('begin')
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `mail-settings:${north.id}`,
      ])
      await holder.query('delete from mail_settings where tenant_id = $1', [north.id])

      const mailing = infectedFileByMail(
        database,
        north.id,
        { kind: 'infected_file', userId: 'chefin', day: todayInGermany(), finding: '- x' },
        { origin: '' },
      )

      await waitingBehind(pid)
      await holder.query('commit')

      expect(await mailing).toEqual([])
      expect(
        (await admin.query(`select 1 from mail_outbox where kind = 'infected_file'`)).rows,
      ).toEqual([])
    } finally {
      await holder.query('rollback').catch(() => undefined)
      holder.release()
      await admin.query(
        `insert into mail_settings (tenant_id, host, port, security, from_address)
         values ($1, 'mail.example.de', 587, 'starttls', 'buero@nord.example')
         on conflict do nothing`,
        [north.id],
      )
    }
  })

  it('writes no mail where the business has no mail server, and still rings the devices', async () => {
    await admin.query('delete from mail_settings where tenant_id = $1', [north.id])

    try {
      await upload(infected()).expect(422)

      expect(await mails()).toEqual([])
      expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
    } finally {
      await admin.query(
        `insert into mail_settings (tenant_id, host, port, security, from_address)
         values ($1, 'mail.example.de', 587, 'starttls', 'buero@nord.example')`,
        [north.id],
      )
    }
  })

  it('rings no device a second time the same day, though it was signed in again', async () => {
    await upload(infected()).expect(422)
    // The devices removed and taken on again: their messages go with them.
    await admin.query('delete from push_subscriptions')
    await device('chefin')
    await upload(infected()).expect(422)

    expect(await pushes()).toEqual([])
  })

  it('rings no device a second time where the mail of the day was not written', async () => {
    await upload(infected()).expect(422)
    await admin.query(`delete from mail_outbox where kind = 'infected_file'`)
    await admin.query('delete from push_subscriptions')
    await device('chefin')
    await upload(infected()).expect(422)

    expect((await mails()).map((mail) => mail.to)).toEqual([
      'chefin@example.de',
      'zweite@example.de',
    ])
    expect(await pushes()).toEqual([])
  })

  it('rings a device signed in later that day where none was before', async () => {
    await admin.query(`delete from push_subscriptions where user_id = 'chefin'`)
    await upload(infected()).expect(422)
    await device('chefin')
    await upload(infected()).expect(422)

    expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
  })

  it('rings once the occasion is switched on again the same day', async () => {
    await admin.query(
      `insert into push_opt_outs (tenant_id, user_id, occasion) values ($1, 'chefin', 'infected_file')`,
      [north.id],
    )
    await upload(infected()).expect(422)

    expect((await pushes()).map((message) => message.user)).toEqual(['zweite'])

    await admin.query('delete from push_opt_outs')
    await upload(infected()).expect(422)

    expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
  })

  it('tries the push again with the next finding where it could not be written', async () => {
    const failing = vi
      .spyOn(pushStoreOf, 'write')
      .mockRejectedValueOnce(new Error('Die Datenbank antwortet nicht.'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      await upload(infected()).expect(422)
      // One of the two could not be written, and has no message yet.
      expect(await pushes()).toHaveLength(1)
      await upload(infected()).expect(422)
    } finally {
      failing.mockRestore()
      logged.mockRestore()
    }

    // The next finding wrote it, and the other one was not rung twice.
    expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
  })

  it('is told again with the first finding of the next day', async () => {
    const before = infected()
    const after = infected()

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      // A minute before and a minute after midnight in Germany.
      vi.setSystemTime(new Date('2026-12-15T22:59:00Z'))
      await upload(before).expect(422)
      vi.setSystemTime(new Date('2026-12-15T23:01:00Z'))
      await upload(after).expect(422)
    } finally {
      vi.useRealTimers()
    }

    const written = await mails()

    expect(written.map((mail) => mail.to)).toEqual([
      'chefin@example.de',
      'chefin@example.de',
      'zweite@example.de',
      'zweite@example.de',
    ])
    // Each day's mail names that day's finding and not the other's (CodeRabbit).
    for (const [day, mine, other] of [
      ['15.12.2026', before, after],
      ['16.12.2026', after, before],
    ] as const) {
      const ofDay = written.filter((mail) => mail.body.includes(day))

      expect(ofDay).toHaveLength(2)
      expect(ofDay.every((mail) => mail.body.includes(hashOf(mine)))).toBe(true)
      expect(ofDay.some((mail) => mail.body.includes(hashOf(other)))).toBe(false)
    }
    expect((await pushes()).map((message) => message.user)).toEqual([
      'chefin',
      'chefin',
      'zweite',
      'zweite',
    ])
  })

  it('is told by mail and by push where the task could not be written', async () => {
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const failing = vi
      .spyOn(database, 'forTenant')
      .mockRejectedValueOnce(new Error('Die Sperre des Betriebs ist belegt.'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      await expect(
        tell(max, {
          signature: 'Probe-Signatur',
          mediaType: 'image/jpeg',
          sizeBytes: 12,
          sha256: 'e'.repeat(64),
        }),
      ).rejects.toThrow('Die Sperre des Betriebs ist belegt.')
      // The cause stands in the log, not only that the telling took long.
      expect(String(logged.mock.calls[0]?.[0])).toContain('Aufgabe zu einem Fund')
    } finally {
      failing.mockRestore()
      logged.mockRestore()
    }

    expect((await mails()).map((mail) => mail.to)).toEqual([
      'chefin@example.de',
      'zweite@example.de',
    ])
    expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
  })

  it('tells nobody who no longer leads the business when the message is written', async () => {
    // Shut out between the task and the message: told neither way.
    await tellInfectedFile(
      database,
      north.id,
      { userId: 'alt', day: todayInGermany(), finding: '- Max Monteur: Probe-Signatur' },
      '',
    )

    expect(await mails()).toEqual([])
    expect(await pushes()).toEqual([])
  })

  it('asks who leads on the day the message is written, not on the day of the finding', async () => {
    // A finding of yesterday, told today to an owner whose last day was
    // yesterday: no longer at work, told neither way (CodeRabbit on #1302).
    const yesterday = addDays(todayInGermany(), -1)

    await admin.query(`update memberships set last_day = $1 where user_id = 'chefin'`, [yesterday])

    try {
      await tellInfectedFile(
        database,
        north.id,
        { userId: 'chefin', day: yesterday, finding: '- Max Monteur: Probe-Signatur' },
        '',
      )

      expect(await mails()).toEqual([])
      expect(await pushes()).toEqual([])
    } finally {
      await admin.query(`update memberships set last_day = null where user_id = 'chefin'`)
    }
  })

  /** Until a session waits for a lock the session `pid` holds, ten seconds at most. */
  async function waitingBehind(pid: number): Promise<void> {
    const deadline = Date.now() + 10_000

    for (;;) {
      const { rows } = await admin.query<{ waiting: number }>(
        `select count(*)::int as waiting from pg_stat_activity
          where wait_event_type = 'Lock' and $1 = any(pg_blocking_pids(pid))`,
        [pid],
      )

      if ((rows[0]?.waiting ?? 0) > 0) {
        return
      }

      if (Date.now() > deadline) {
        throw new Error('Der Push wartete nicht auf die gesperrte Mitgliedschaft.')
      }

      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  it('keeps to the limits of telling a finding while the write locks of the business are held', async () => {
    // The task, the mail and the push each end within the limit rather than
    // hold a connection for as long as the locks are held (security review
    // of #1302). Told again with the next finding once they are free.
    const before = infectedTellingLimits.databaseMs
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const finding = (sha256: string) => ({
      signature: 'Probe-Signatur',
      mediaType: 'image/jpeg',
      sizeBytes: 2_000,
      sha256,
    })
    const holder = await admin.connect()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      infectedTellingLimits.databaseMs = 300
      await holder.query('begin')
      await holder.query(`select set_config('app.tenant_id', $1, true)`, [north.id])
      await holder.query('select public.file_naming_lock($1::uuid)', [north.id])

      const started = performance.now()

      await tell(max, finding('ab'.repeat(32))).catch(() => undefined)

      // The task within its limit, then the mails and pushes of every owner
      // side by side, each within its own: two limits one after the other,
      // and a second for the work around them.
      expect(performance.now() - started).toBeLessThan(2 * infectedTellingLimits.databaseMs + 1_000)
      expect(await mails()).toEqual([])
      expect(await pushes()).toEqual([])
    } finally {
      infectedTellingLimits.databaseMs = before
      try {
        await holder.query('rollback')
      } finally {
        holder.release()
        logged.mockRestore()
      }
    }

    await tell(max, finding('ba'.repeat(32)))

    expect((await mails()).map((mail) => mail.to)).toEqual([
      'chefin@example.de',
      'zweite@example.de',
    ])
    expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
  })

  it('is told by mail and by push while the lock of the findings is held past its time', async () => {
    // The real timeout of the database, not an error of a test: the task
    // gives up, the mail and the push go out all the same (CodeRabbit).
    const before = infectedTellingLimits.databaseMs
    const key = `infected:${north.id}`
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const hash = 'c7'.repeat(32)
    const holder = await admin.connect()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      infectedTellingLimits.databaseMs = 300
      await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [key])

      const refusal = await tell(max, {
        signature: 'Probe-Signatur',
        mediaType: 'image/jpeg',
        sizeBytes: 2_000,
        sha256: hash,
      }).then(
        () => null,
        (error: unknown) => error as { cause?: unknown },
      )

      expect(String(refusal?.cause)).toMatch(/lock timeout|statement timeout/)
      // Still held: no task, but both owners told both ways.
      expect(await tasksAbout(Buffer.alloc(0), hash)).toEqual([])
      expect((await mails()).map((mail) => mail.to)).toEqual([
        'chefin@example.de',
        'zweite@example.de',
      ])
      expect((await pushes()).map((message) => message.user)).toEqual(['chefin', 'zweite'])
    } finally {
      infectedTellingLimits.databaseMs = before
      try {
        await holder.query('select pg_advisory_unlock(hashtextextended($1, 0))', [key])
      } finally {
        holder.release()
        logged.mockRestore()
      }
    }
  })

  it('rings no device for a finding of a day that is over, and leaves no mark', async () => {
    const yesterday = addDays(todayInGermany(), -1)

    expect(
      await pushInfectedFile(
        database,
        north.id,
        { kind: 'infected_file', userId: 'chefin', day: yesterday, finding: '- x' },
        { now: new Date() },
      ),
    ).toEqual([])
    expect(await pushes()).toEqual([])
    expect((await admin.query('select 1 from infected_file_marks')).rows).toEqual([])
  })

  it('lets the push go stale at the end of the day of the finding', async () => {
    const today = todayInGermany()

    await pushInfectedFile(
      database,
      north.id,
      { kind: 'infected_file', userId: 'chefin', day: today, finding: '- x' },
      { now: new Date() },
    )

    const { rows } = await admin.query<{ expires: Date }>(
      `select expires_at as expires from push_outbox where kind = 'infected_file'`,
    )

    // Midnight in Berlin after the day, worked out from the offset the
    // clock of Berlin has then, not from the code under test (CodeRabbit).
    const next = addDays(today, 1)
    const offset = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Berlin',
      timeZoneName: 'shortOffset',
    })
      .formatToParts(new Date(`${next}T00:00:00Z`))
      .find((part) => part.type === 'timeZoneName')
      ?.value.replace('GMT', '')
    const hours = Number(offset ?? '0')
    const expected = new Date(Date.parse(`${next}T00:00:00Z`) - hours * 3_600_000)

    expect(rows.map((row) => row.expires.toISOString())).toEqual([expected.toISOString()])
  })

  it('gives up where two waits, each within the limit, add up past it', async () => {
    // The membership held for a while, then the write locks of the business:
    // each wait shorter than the limit, both together longer (CodeRabbit).
    const before = infectedTellingLimits.databaseMs
    const member = await admin.connect()
    const writes = await admin.connect()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let result = 'pending'

    try {
      infectedTellingLimits.databaseMs = 1_000
      await member.query('begin')
      await member.query(
        `select 1 from memberships where tenant_id = $1 and user_id = 'chefin' for update`,
        [north.id],
      )
      await writes.query('begin')
      await writes.query(`select set_config('app.tenant_id', $1, true)`, [north.id])
      await writes.query('select public.file_naming_lock($1::uuid)', [north.id])

      const pushing = pushInfectedFile(
        database,
        north.id,
        { kind: 'infected_file', userId: 'chefin', day: todayInGermany(), finding: '- x' },
        { now: new Date() },
      ).then(
        (ids) => (result = `push ${String(ids.length)}`),
        () => (result = 'gave up'),
      )

      const [memberPid, writesPid] = await Promise.all(
        [member, writes].map(async (client) =>
          Number((await client.query('select pg_backend_pid() as pid')).rows[0].pid),
        ),
      )

      // Behind the membership first, then, once it is free and still within
      // the limit, behind the write locks: the second wait is what runs out.
      await waitingBehind(memberPid ?? 0)
      await new Promise((resolve) => setTimeout(resolve, 700))
      await member.query('rollback')
      await waitingBehind(writesPid ?? 0)
      expect(result).toBe('pending')
      await new Promise((resolve) => setTimeout(resolve, 700))
      await writes.query('rollback')
      await pushing
    } finally {
      infectedTellingLimits.databaseMs = before
      await member.query('rollback').catch(() => undefined)
      await writes.query('rollback').catch(() => undefined)
      member.release()
      writes.release()
      logged.mockRestore()
    }

    expect(result).toBe('gave up')
    expect(await pushes()).toEqual([])
    expect((await admin.query('select 1 from infected_file_marks')).rows).toEqual([])
  })

  it('takes its locks in the order of shutting an owner out, and waits rather than deadlocks', async () => {
    // As `setBlocked` does it: every lead held for update, then one changed,
    // which takes the write locks of the business behind it (security review
    // of #1302). The push waits for the membership and goes out afterwards.
    const client = await admin.connect()
    const log: string[] = []
    let pushing: Promise<unknown> = Promise.resolve()

    try {
      await client.query('begin')
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid')
      await client.query(
        `select user_id from memberships where tenant_id = $1 and roles && '{owner}' order by user_id for update`,
        [north.id],
      )

      pushing = pushInfectedFile(
        database,
        north.id,
        { kind: 'infected_file', userId: 'chefin', day: todayInGermany(), finding: '- x' },
        { now: new Date() },
      ).then(
        (ids) => log.push(`push ${String(ids.length)}`),
        (error: { cause?: { code?: string } }) =>
          log.push(`push failed ${error.cause?.code ?? '?'}`),
      )

      // Until the push stands in line behind this transaction, not for a
      // while: only then are both in the race the order decides (CodeRabbit).
      await waitingBehind(rows[0]?.pid ?? 0)
      await client.query(
        `update memberships set blocked_at = now() where tenant_id = $1 and user_id = 'zweite'`,
        [north.id],
      )
      await client.query('rollback')
      log.push('blocked')
    } finally {
      // Let go of the memberships on every way out, also where waiting
      // failed, and only then of the connection; the push may finish then.
      try {
        await client.query('rollback')
      } finally {
        client.release()
      }
      await pushing
    }

    // Both through, in whichever order their answers come back.
    expect([...log].sort()).toEqual(['blocked', 'push 1'])
  })

  it('lets the task give up where its two waits, each within the limit, add up past it', async () => {
    // The lock of the findings, then the row of today's task: each wait
    // shorter than the limit, both together longer (CodeRabbit).
    const before = infectedTellingLimits.databaseMs
    const tell = infectedFileTasks(database, '')
    const max = { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never
    const finding = (sha256: string) => ({
      signature: 'Probe-Signatur',
      mediaType: 'image/jpeg',
      sizeBytes: 2_000,
      sha256,
    })

    // Today's task of the owner, to be held below.
    await tell(max, finding('d1'.repeat(32)))

    const findings = await admin.connect()
    const task = await admin.connect()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let result = 'pending'

    try {
      infectedTellingLimits.databaseMs = 1_000
      await findings.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        `infected:${north.id}`,
      ])
      await task.query('begin')
      await task.query(
        `select 1 from tasks where title = $1 and assignee_user_id = 'chefin' for update`,
        [infectedFileTaskTitle],
      )

      const telling = tell(max, finding('d2'.repeat(32))).then(
        () => (result = 'written'),
        () => (result = 'gave up'),
      )

      const [findingsPid, taskPid] = await Promise.all(
        [findings, task].map(async (client) =>
          Number((await client.query('select pg_backend_pid() as pid')).rows[0].pid),
        ),
      )

      // Behind the lock of the findings first, then, once it is free and
      // still within the limit, behind the row of the task: the second wait
      // is what runs out.
      await waitingBehind(findingsPid ?? 0)
      await new Promise((resolve) => setTimeout(resolve, 700))
      await findings.query('select pg_advisory_unlock(hashtextextended($1, 0))', [
        `infected:${north.id}`,
      ])
      await waitingBehind(taskPid ?? 0)
      expect(result).toBe('pending')
      await new Promise((resolve) => setTimeout(resolve, 700))
      await task.query('rollback')
      await telling
    } finally {
      infectedTellingLimits.databaseMs = before
      await task.query('rollback').catch(() => undefined)
      await findings.query('select pg_advisory_unlock_all()').catch(() => undefined)
      findings.release()
      task.release()
      logged.mockRestore()
    }

    expect(result).toBe('gave up')
    expect(await tasksAbout(Buffer.alloc(0), 'd2'.repeat(32))).toEqual([])
  })

  it('names the finding the server read in the mail, not a line of the notes of the task of the day', async () => {
    // Today's task holds a line a device may have written into its notes; the
    // next finding writes the mail, and it names what the server read
    // (CodeRabbit on #1302).
    const first =
      '- Erika Erste: Erste-Signatur in einer Datei (image/jpeg, 2 kB), Prüfsumme ' +
      'e1'.repeat(32)

    await admin.query(
      `insert into tasks (tenant_id, title, notes, due_on, assignee_user_id)
       values ($1, $2, $3, $4, 'chefin')`,
      [north.id, infectedFileTaskTitle, `Intro\n\n${first}`, todayInGermany()],
    )

    try {
      await infectedFileTasks(database, '')(
        { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never,
        {
          signature: 'Zweite-Signatur',
          mediaType: 'image/jpeg',
          sizeBytes: 2_000,
          sha256: 'e2'.repeat(32),
        },
      )

      const toChefin = (await mails()).find((mail) => mail.to === 'chefin@example.de')

      // The notes are what a device may change: their line goes into no mail.
      expect(toChefin?.body).toContain('Zweite-Signatur')
      expect(toChefin?.body).not.toContain('Erste-Signatur')
    } finally {
      await admin.query(`delete from tasks where title = $1`, [infectedFileTaskTitle])
    }
  })

  it('names the finding the server read also where the task could not be written', async () => {
    const first =
      '- Erika Erste: Erste-Signatur in einer Datei (image/jpeg, 2 kB), Prüfsumme ' +
      'f1'.repeat(32)

    await admin.query(
      `insert into tasks (tenant_id, title, notes, due_on, assignee_user_id)
       values ($1, $2, $3, $4, 'chefin')`,
      [north.id, infectedFileTaskTitle, `Intro\n\n${first}`, todayInGermany()],
    )

    const failing = vi
      .spyOn(database, 'forTenant')
      .mockRejectedValueOnce(new Error('Die Sperre des Betriebs ist belegt.'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      await infectedFileTasks(database, '')(
        { userId: 'max', tenantId: north.id, roles: [...people.max.roles] } as never,
        {
          signature: 'Zweite-Signatur',
          mediaType: 'image/jpeg',
          sizeBytes: 2_000,
          sha256: 'f2'.repeat(32),
        },
      ).catch(() => undefined)
    } finally {
      failing.mockRestore()
      logged.mockRestore()
    }

    const toChefin = (await mails()).find((mail) => mail.to === 'chefin@example.de')

    expect(toChefin?.body).toContain('Zweite-Signatur')
    expect(toChefin?.body).not.toContain('Erste-Signatur')
  })

  it('rings no device of an owner whose last day was yesterday, for a finding of today', async () => {
    // A finding of today, so that only the last day keeps the push from
    // going out, not the day of the finding (CodeRabbit).
    const yesterday = addDays(todayInGermany(), -1)

    await admin.query(`update memberships set last_day = $1 where user_id = 'chefin'`, [yesterday])

    try {
      await tellInfectedFile(
        database,
        north.id,
        { userId: 'chefin', day: todayInGermany(), finding: '- Max Monteur: Probe-Signatur' },
        '',
      )

      expect(await mails()).toEqual([])
      expect(await pushes()).toEqual([])
      expect((await admin.query('select 1 from infected_file_marks')).rows).toEqual([])
    } finally {
      await admin.query(`update memberships set last_day = null where user_id = 'chefin'`)
    }
  })

  it('lets the marks of the days before go with the pass over every business', async () => {
    const today = todayInGermany()

    await admin.query(
      `insert into infected_file_marks (tenant_id, user_id, day)
       values ($1, 'chefin', '2026-01-02'), ($1, 'zweite', $2)`,
      [north.id, today],
    )
    await runDeadlineCycle({ database })

    const { rows } = await admin.query<{ user: string; day: string }>(
      'select user_id as user, day::text as day from infected_file_marks',
    )

    expect(rows).toEqual([{ user: 'zweite', day: today }])
  })
})
