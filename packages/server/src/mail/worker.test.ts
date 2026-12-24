import type { CustomerId, IsoDate, TaskId, TenantId } from '@opengewerk/domain'
import {
  claimMinutes,
  Database,
  MailDeliveryError,
  type MailTransport,
  newId,
  type OutgoingMail,
  SecretKey,
  smtpTransport,
} from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  aMailServer,
  asSomebodyElse,
  fakeSmtpServer,
  testKey,
} from '@opengewerk/platform-server/testing'

import { customers, mailOutbox, tasks } from '../database/schema/index.js'
import { taskDue } from '../notifications/notify.js'
import { restrictCustomer } from '../privacy/customer-erasure.js'
import {
  applicationDatabaseUrl,
  connect,
  outboxInsertWaits,
  resetToMigrated,
  sessionWaitsForALock,
} from '../database/test-database.js'
import {
  deletedCustomerMail,
  reassignedCustomerMail,
  restrictedCustomerMail,
} from './attachments.js'
import { maximumAttempts, outbox } from './outbox.js'
import { saveMailServer } from './server-settings.js'
import { type MailJob, runMailCycle } from './worker.js'

/**
 * The job that turns due tasks into messages and messages into mail, #81.
 *
 * What it has to hold: a message is written once, on the morning a task is
 * due, to the person responsible and nobody else, and it survives a mail
 * server that does not answer. That last one is the acceptance the issue asks
 * a test for, and it is the reason the outbox exists at all.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
/** A business that has set up no mail server. */
const west = newId<'tenant'>() as TenantId

const people = {
  britta: { name: 'Britta Büro', tenant: north, roles: ['office'] },
  max: { name: 'Max Monteur', tenant: north, roles: ['technician'] },
  gerd: { name: 'Gerd Gesperrt', tenant: north, roles: ['technician'] },
  susi: { name: 'Susi Süd', tenant: south, roles: ['owner'] },
  wera: { name: 'Wera West', tenant: west, roles: ['owner'] },
} as const

type Person = keyof typeof people

/**
 * Thursday the 24th, half past six in Berlin, which is half past four in UTC.
 *
 * Years ahead on purpose. The job runs on this clock, but a message in the
 * outbox gets `next_attempt_at` from the database, which runs on the real
 * one, so the job only finds a message due while its clock is ahead of the
 * database's. Until #191 the date was 2026-09-24, two days out when it was
 * written: on that very morning the job fell behind, and nine tests found
 * nothing to send.
 */
const morning = new Date('2037-09-24T04:30:00Z')
const before6 = new Date('2037-09-24T03:30:00Z')
const today = '2037-09-24'
const tomorrow = '2037-09-25'

function minutesLater(from: Date, minutes: number): Date {
  return new Date(from.getTime() + minutes * 60_000)
}

let admin: Pool
let database: Database

/** A transport that keeps what it was given and fails when told to. */
function recording() {
  const sent: OutgoingMail[] = []
  let calls = 0
  let failure: MailDeliveryError | null = null

  const transport: MailTransport = {
    send: (mail) => {
      calls += 1

      if (failure) {
        return Promise.reject(failure)
      }

      sent.push(mail)

      return Promise.resolve()
    },
    verify: () => Promise.resolve(),
    close: () => undefined,
  }

  return {
    transport,
    sent,
    calls: () => calls,
    fail: (next: MailDeliveryError | null) => {
      failure = next
    },
  }
}

function job(transport: MailTransport, now: Date): MailJob {
  return {
    database,
    connect: () => transport,
    key: testKey,
    origin: 'https://opengewerk.example.de',
    now: () => now,
  }
}

async function aTask(
  person: Person,
  over: { title?: string; dueOn?: string; status?: 'open' | 'done' } = {},
): Promise<TaskId> {
  const id = newId<'task'>() as TaskId
  const tenantId = people[person].tenant

  await database.forTenant({ tenantId, userId: 'britta' }, (tx) =>
    tx.insert(tasks).values({
      id,
      tenantId,
      title: over.title ?? 'Material für den Zählerschrank bestellen',
      dueOn: over.dueOn ?? today,
      assigneeUserId: person,
      status: over.status ?? 'open',
    }),
  )

  return id
}

async function messages(tenantId: TenantId = north) {
  return database.forTenant({ tenantId }, (tx) => tx.select().from(mailOutbox))
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4), ($5, $6)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
    west,
    'Elektro West',
  ])
  await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
  await aMailServer(admin, south, { from: 'buero@sued.example.de' })
  await admin.query(
    'insert into letterheads (tenant_id, company_name, email) values ($1, $2, $3)',
    [north, 'Elektro Nord GmbH', 'buero@nord.example.de'],
  )

  for (const [userId, person] of Object.entries(people)) {
    await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
      userId,
      person.name,
      `${userId}@example.de`,
    ])
    await admin.query('insert into memberships (tenant_id, user_id, roles) values ($1, $2, $3)', [
      person.tenant,
      userId,
      [...person.roles],
    ])
  }

  database = Database.connect(applicationDatabaseUrl())
})

beforeEach(async () => {
  // Every test starts without messages and without tasks. Both tables are
  // cleared as the superuser, past the rule that keeps a message forever.
  await admin.query('delete from mail_outbox')
  await admin.query('delete from tasks')
  await admin.query('update memberships set blocked_at = null, last_day = null')
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

describe('a task due today', () => {
  it('is told to nobody before six in the morning', async () => {
    await aTask('britta')
    const post = recording()

    expect(await runMailCycle(job(post.transport, before6))).toMatchObject({
      written: 0,
      sent: 0,
    })
    expect(await messages()).toHaveLength(0)
  })

  it('reaches the person responsible that morning, sent in the same pass', async () => {
    await aTask('britta')
    const post = recording()

    expect(await runMailCycle(job(post.transport, morning))).toMatchObject({
      written: 1,
      sent: 1,
    })

    const [mail] = post.sent

    expect(mail?.to).toEqual({ name: 'Britta Büro', address: 'britta@example.de' })
    expect(mail?.from).toEqual({ name: 'Elektro Nord GmbH', address: 'rechnung@nord.example.de' })
    expect(mail?.replyTo).toBe('buero@nord.example.de')
    expect(mail?.subject).toBe('Heute fällig: Material für den Zählerschrank bestellen')
    expect(mail?.text).toContain('heute, am 24.09.2037, ist diese Aufgabe fällig:')
    expect(mail?.text).toContain('https://opengewerk.example.de/aufgaben')

    const [row] = await messages()

    expect(row?.status).toBe('sent')
    expect(row?.sentAt?.toISOString()).toBe(morning.toISOString())
    expect(row?.cause).toMatch(/^task_due:.+:2037-09-24$/)
  })

  it('is written for no task a deletion empties while it is written (GHSA-vjv2-xvpr-pp34)', async () => {
    const id = await aTask('britta')
    const deleting = await admin.connect()

    try {
      // A deletion under way: it empties the task and holds the counter of
      // the business until it ends.
      await deleting.query('begin')
      await deleting.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                set_config('app.reason', 'Gelöscht', true)`,
        [north],
      )
      await deleting.query(
        `update tasks set title = 'Gelöscht', deleted_at = now() where id = $1`,
        [id],
      )

      const writing = taskDue(
        database,
        north,
        { kind: 'task_due', taskId: id, dueOn: today as IsoDate },
        { origin: 'https://opengewerk.example.de' },
      )

      // It read the task before the deletion ended, and waits to write.
      await outboxInsertWaits(admin)

      await deleting.query('commit')

      expect(await writing).toEqual([])
    } finally {
      // Ends the transaction also when a check above failed; after the commit
      // it only warns.
      await deleting.query('rollback')
      deleting.release()
    }

    expect(await messages()).toHaveLength(0)
  })

  it('is written once, however often the job comes by', async () => {
    await aTask('britta')
    const post = recording()

    await runMailCycle(job(post.transport, morning))
    expect(await runMailCycle(job(post.transport, minutesLater(morning, 1)))).toMatchObject({
      written: 0,
      sent: 0,
    })
    expect(await messages()).toHaveLength(1)
    expect(post.sent).toHaveLength(1)
  })

  it('is left alone when it is done, gone, due another day or with somebody shut out', async () => {
    await aTask('britta', { status: 'done' })
    await aTask('britta', { dueOn: tomorrow })
    await aTask('gerd')
    const gone = await aTask('max')

    await admin.query("update memberships set blocked_at = now() where user_id = 'gerd'")
    await admin.query('update tasks set deleted_at = now() where id = $1', [gone])

    const post = recording()

    expect(await runMailCycle(job(post.transport, morning))).toMatchObject({ written: 0 })
    expect(post.sent).toHaveLength(0)
  })

  it('is left alone for somebody past the last day of the access, without a block', async () => {
    await aTask('gerd')
    await admin.query("update memberships set last_day = current_date - 2 where user_id = 'gerd'")

    const post = recording()

    expect(await runMailCycle(job(post.transport, morning))).toMatchObject({ written: 0 })
    expect(post.sent).toHaveLength(0)
  })

  it('gets a new message when it is moved to another day', async () => {
    const id = await aTask('britta')
    const post = recording()

    await runMailCycle(job(post.transport, morning))
    await database.forTenant({ tenantId: north, userId: 'britta' }, (tx) =>
      tx.update(tasks).set({ dueOn: tomorrow }).where(eq(tasks.id, id)),
    )

    const nextMorning = minutesLater(morning, 24 * 60)

    expect(await runMailCycle(job(post.transport, nextMorning))).toMatchObject({
      written: 1,
      sent: 1,
    })
    expect(post.sent.map((mail) => mail.text.includes('25.09.2037'))).toEqual([false, true])
  })

  it('stays in its own business', async () => {
    await aTask('britta')
    await aTask('susi', { title: 'Wartung Notbeleuchtung' })
    const post = recording()

    await runMailCycle(job(post.transport, morning))

    expect((await messages(north)).map((row) => row.recipientAddress)).toEqual([
      'britta@example.de',
    ])
    expect((await messages(south)).map((row) => row.recipientAddress)).toEqual(['susi@example.de'])
    expect((await messages(south))[0]?.senderName).toBe('Elektro Süd GmbH')
  })
})

describe('a mail server that does not answer', () => {
  it('loses no message, and each one goes out once it is back', async () => {
    await aTask('britta')
    await aTask('max', { title: 'Prüfprotokoll nachreichen' })
    const post = recording()

    post.fail(new MailDeliveryError('Greeting never received', 'ETIMEDOUT', null))

    expect(await runMailCycle(job(post.transport, morning))).toMatchObject({
      written: 2,
      sent: 0,
      retried: 2,
    })
    // One attempt, and the second message is put back with the same answer
    // instead of waiting for the same timeout again.
    expect(post.calls()).toBe(1)

    for (const row of await messages()) {
      expect(row.status).toBe('pending')
      expect(row.attempts).toBe(1)
      expect(row.lastError).toContain('ETIMEDOUT')
      expect(row.nextAttemptAt.toISOString()).toBe(minutesLater(morning, 1).toISOString())
    }

    // Not due again yet, so not tried again yet.
    await runMailCycle(job(post.transport, morning))
    expect(post.calls()).toBe(1)

    post.fail(null)

    expect(await runMailCycle(job(post.transport, minutesLater(morning, 2)))).toMatchObject({
      sent: 2,
    })
    expect((await messages()).map((row) => row.status)).toEqual(['sent', 'sent'])

    await runMailCycle(job(post.transport, minutesLater(morning, 30)))
    expect(post.sent).toHaveLength(2)
  })

  it('waits longer after every attempt', async () => {
    await aTask('britta')
    const post = recording()

    post.fail(new MailDeliveryError('Connection closed', 'ECONNECTION', null))

    let now = morning
    const waits: number[] = []

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await runMailCycle(job(post.transport, now))

      const [row] = await messages()
      const next = row?.nextAttemptAt ?? now

      waits.push((next.getTime() - now.getTime()) / 60_000)
      now = next
    }

    expect(waits).toEqual([1, 5, 15, 60, 180])
  })

  it('gives up after the last attempt and keeps the message', async () => {
    await aTask('britta')
    const post = recording()

    post.fail(new MailDeliveryError('Connection closed', 'ECONNECTION', null))
    await runMailCycle(job(post.transport, morning))
    await admin.query('update mail_outbox set attempts = $1, next_attempt_at = $2', [
      maximumAttempts - 1,
      morning,
    ])

    expect(await runMailCycle(job(post.transport, minutesLater(morning, 5)))).toMatchObject({
      failed: 1,
    })

    const [row] = await messages()

    expect(row?.status).toBe('failed')
    expect(row?.lastError).toContain('Connection closed')
  })
})

describe('a message the server refuses for good', () => {
  it('is not tried again, and stays with the reason', async () => {
    await aTask('britta')
    const post = recording()

    post.fail(
      new MailDeliveryError('550 5.1.1 Recipient address rejected: User unknown', 'EENVELOPE', 550),
    )

    expect(await runMailCycle(job(post.transport, morning))).toMatchObject({ failed: 1 })

    const [row] = await messages()

    expect(row?.status).toBe('failed')
    expect(row?.lastError).toContain('User unknown')

    post.fail(null)
    await runMailCycle(job(post.transport, minutesLater(morning, 60)))
    expect(post.sent).toHaveLength(0)
  })
})

describe('the way out', () => {
  /**
   * The whole path of a login: saved in the office, sealed into `secrets`,
   * opened by the job and handed to the server, which takes it or not.
   */
  it('is a real SMTP conversation with the login of the business, end to end', async () => {
    await aTask('britta')
    const server = await fakeSmtpServer({ credentials: { user: 'rechnung', password: 'richtig' } })
    const owner = { userId: 'britta', tenantId: north }

    await saveMailServer(database, owner, testKey, {
      host: '127.0.0.1',
      port: server.port,
      security: 'none',
      username: 'rechnung',
      password: 'richtig',
      fromAddress: 'rechnung@nord.example.de',
      signature: null,
    })

    const through: MailJob = {
      ...job(recording().transport, morning),
      connect: (configuration) =>
        smtpTransport(configuration, { connection: 2_000, greeting: 2_000, socket: 5_000 }),
    }

    try {
      expect(await runMailCycle(through)).toMatchObject({ sent: 1 })
      expect(server.received.map((mail) => [mail.from, mail.to])).toEqual([
        ['rechnung@nord.example.de', ['britta@example.de']],
      ])
      expect(server.received[0]?.data).toContain('https://opengewerk.example.de/aufgaben')
    } finally {
      await server.close()
      await admin.query("delete from secrets where purpose = 'smtp_password'")
      await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
    }
  })
})

describe('a business', () => {
  it('without a mail server is passed over, and nothing is written for it', async () => {
    await aTask('wera', { title: 'Angebot für die Wallbox nachfassen' })
    const post = recording()

    await runMailCycle(job(post.transport, morning))

    expect(await messages(west)).toEqual([])
    expect(post.sent.map((mail) => mail.to.address)).not.toContain('wera@example.de')
  })

  it('goes out from its own address', async () => {
    await aTask('britta')
    await aTask('susi', { title: 'Wartung Notbeleuchtung' })
    const post = recording()

    await runMailCycle(job(post.transport, morning))

    expect(
      post.sent
        .map((mail) => [mail.to.address, mail.from.address])
        .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? '')),
    ).toEqual([
      ['britta@example.de', 'rechnung@nord.example.de'],
      ['susi@example.de', 'buero@sued.example.de'],
    ])
  })

  /**
   * SESSION_SECRET was changed, and the password sealed under the old one no
   * longer opens. What is due is still written, and waits: every try would
   * count against the message with an answer that cannot change.
   */
  it('whose password no longer opens keeps its messages waiting, untried', async () => {
    await aTask('susi', { title: 'Wartung Notbeleuchtung' })
    await admin.query("update mail_settings set username = 'rechnung' where tenant_id = $1", [
      south,
    ])
    await admin.query(
      "insert into secrets (tenant_id, purpose, sealed) values ($1, 'smtp_password', $2)",
      [south, SecretKey.from('ein anderes Geheimnis').seal(`${south}:smtp_password`, 'geheim')],
    )

    const post = recording()

    try {
      await runMailCycle(job(post.transport, morning))

      const [waiting] = await messages(south)

      expect(waiting?.status).toBe('pending')
      expect(waiting?.attempts).toBe(0)
      expect(post.calls()).toBe(0)
    } finally {
      await admin.query('delete from secrets where tenant_id = $1', [south])
      await aMailServer(admin, south, { from: 'buero@sued.example.de' })
    }
  })

  it('signs a message nobody sent by hand without the line that names the sender', async () => {
    await aMailServer(admin, north, {
      from: 'rechnung@nord.example.de',
      signature: 'Viele Grüße\n\nIhr Ansprechpartner: {benutzer}\n\n{briefkopf}',
    })
    await aTask('britta')
    const post = recording()

    try {
      await runMailCycle(job(post.transport, morning))

      const text = post.sent[0]?.text ?? ''

      expect(text).toContain('-- \nViele Grüße\n\nElektro Nord GmbH\nbuero@nord.example.de')
      expect(text).not.toContain('Ansprechpartner')
      expect(text).not.toContain('{')
    } finally {
      await aMailServer(admin, north, { from: 'rechnung@nord.example.de' })
    }
  })
})

/**
 * A message waiting in the outbox of the north, about something deleted
 * later. A confirmation of an appointment carries a file, which the pass makes
 * after its claim.
 */
async function aWaitingMail(
  kind: 'task_due' | 'appointment_confirmation' = 'task_due',
): Promise<string> {
  const [row] = await database.forTenant({ tenantId: north, reason: 'notification' }, (tx) =>
    tx
      .insert(mailOutbox)
      .values({
        tenantId: north,
        kind,
        cause: `${kind}:${newId()}`,
        senderName: 'Elektro Nord GmbH',
        recipientAddress: 'britta@example.de',
        recipientName: 'Britta Büro',
        subject: 'Heute fällig: Zähler bei Familie Berg tauschen',
        body: 'Kunde: Familie Berg',
        // Due, to the millisecond, as a claim sets it: a mark finds the row
        // by the next attempt it read, which a `Date` holds no finer.
        nextAttemptAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: mailOutbox.id }),
  )

  return row!.id
}

/** What a deletion of the customer leaves of a message. */
const emptying = `update mail_outbox set recipient_address = '', recipient_name = null, subject = '', body = '',
    status = 'failed', last_error = 'Kunde gelöscht' where id = $1`

describe('a message and the deletion of what it names', () => {
  it('is claimed after a deletion that empties it, without the two waiting for each other (opengewerk#1172)', async () => {
    const id = await aWaitingMail()
    const deleting = await admin.connect()

    try {
      // A deletion holds the write locks of the business from its first
      // logged change, and empties the outbox after.
      await deleting.query('begin')
      await deleting.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                set_config('app.reason', 'Gelöscht', true)`,
        [north],
      )
      await deleting.query('select public.file_naming_lock($1)', [north])

      // A claim that fails says so here, not after the test.
      const claiming = database
        .forTenant({ tenantId: north, reason: 'mail' }, (tx) => outbox.claimDue(tx, morning))
        .catch((error: unknown) => ({ failed: error }))

      await sessionWaitsForALock(admin)
      await deleting.query(emptying, [id])
      await deleting.query('commit')

      expect(await claiming).toEqual([])
    } finally {
      await deleting.query('rollback').catch(() => undefined)
      deleting.release()
    }
  })

  // A deletion holds the write locks of the business from its first logged
  // change and empties the outbox after; a mark comes between the two.
  for (const [name, mark] of [
    [
      'is marked sent',
      (tx: Parameters<typeof outbox.markSent>[0], id: string) =>
        // The attempt the row has, as below.
        outbox.markSent(tx, { id: id as never, attempts: 0 }, morning),
    ],
    [
      'is marked failed',
      async (tx: Parameters<typeof outbox.markSent>[0], id: string) => {
        // The attempt and next attempt the row has: what keeps the
        // deletion's mark is its status, not an attempt claimed after this
        // one. The deletion leaves the next attempt as it is.
        const [row] = await tx
          .select({ nextAttemptAt: mailOutbox.nextAttemptAt })
          .from(mailOutbox)
          .where(eq(mailOutbox.id, id as never))

        return outbox.markFailed(
          tx,
          { id: id as never, attempts: 0, nextAttemptAt: row!.nextAttemptAt },
          new MailDeliveryError('Der Server antwortet nicht.', 'ECONNECTION', null),
          morning,
        )
      },
    ],
    [
      'is given up with its server',
      (tx: Parameters<typeof outbox.markSent>[0]) =>
        outbox.giveUpPending(tx, 'Der Mailserver wurde entfernt.', morning),
    ],
  ] as const) {
    it(`${name} beside a deletion, without the two waiting for each other (opengewerk#1172)`, async () => {
      const id = await aWaitingMail()
      const deleting = await admin.connect()
      let marking: Promise<{ error: unknown } | null> | null = null

      try {
        await deleting.query('begin')
        await deleting.query(
          `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                  set_config('app.reason', 'Gelöscht', true)`,
          [north],
        )
        await deleting.query('select public.file_naming_lock($1)', [north])

        marking = database
          .forTenant({ tenantId: north, reason: 'mail' }, async (tx) => {
            await mark(tx, id)
          })
          .then(
            () => null,
            (error: unknown) => ({ error }),
          )

        await sessionWaitsForALock(admin)
        await deleting.query(emptying, [id])
        await deleting.query('commit')

        const failed = await marking

        if (failed) {
          throw failed.error
        }
      } finally {
        // Ends the transaction and gives the connection back whatever went
        // wrong above, and lets the mark end before the test does.
        await deleting.query('rollback').catch(() => undefined)
        deleting.release()
        await marking
      }

      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [id])).rows,
      ).toEqual([{ status: 'failed', last_error: 'Kunde gelöscht' }])
    })
  }

  it('sends nothing a deletion emptied after the claim (GHSA-rwx6-q8x4-7q47)', async () => {
    const id = await aWaitingMail('appointment_confirmation')
    const post = recording()

    // The deletion comes in while the pass makes the mail, after its claim.
    const report = await runMailCycle({
      ...job(post.transport, morning),
      attachments: async () => {
        await admin.query(emptying, [id])

        return []
      },
    })

    expect(post.sent).toEqual([])
    expect(report.sent).toBe(0)
    expect(
      (await admin.query('select status, last_error from mail_outbox where id = $1', [id])).rows,
    ).toEqual([{ status: 'failed', last_error: 'Kunde gelöscht' }])
  })

  it('is out before a deletion that comes while it is sent, and stays given up (GHSA-rwx6-q8x4-7q47)', async () => {
    const id = await aWaitingMail()
    let deletion: Promise<unknown> = Promise.resolve()
    const sent: OutgoingMail[] = []
    const transport: MailTransport = {
      send: async (mail) => {
        // The deletion begins while the mail goes out, and waits for it.
        deletion = admin.query(emptying, [id])
        await sessionWaitsForALock(admin, 'update mail_outbox%')
        sent.push(mail)
      },
      verify: () => Promise.resolve(),
      close: () => undefined,
    }

    await runMailCycle(job(transport, morning))
    await deletion

    expect(sent).toHaveLength(1)
    expect(
      (await admin.query('select status, last_error from mail_outbox where id = $1', [id])).rows,
    ).toEqual([{ status: 'failed', last_error: 'Kunde gelöscht' }])
  })
})

describe('a message to a customer restricted or deleted on its way (GHSA-f2jx-4jhv-f898)', () => {
  /** A customer of the business and the confirmation of an appointment waiting for him. */
  async function aCustomerMail(): Promise<{ readonly customer: string; readonly mail: string }> {
    const customer = newId()

    await admin.query(
      `insert into customers (id, tenant_id, kind, name, email)
       values ($1, $2, 'private', 'Familie Berg', 'berg@example.org')`,
      [customer, north],
    )

    const [row] = await database.forTenant({ tenantId: north, reason: 'notification' }, (tx) =>
      tx
        .insert(mailOutbox)
        .values({
          tenantId: north,
          kind: 'appointment_confirmation',
          cause: `appointment_confirmation:${newId()}`,
          senderName: 'Elektro Nord GmbH',
          recipientAddress: 'berg@example.org',
          recipientName: 'Familie Berg',
          subject: 'Ihr Termin',
          body: 'Guten Tag',
          customerId: customer as never,
        })
        .returning({ id: mailOutbox.id }),
    )

    // A request for deletion, open, as it came in before.
    await asLead((lead) =>
      lead.query(
        `insert into erasure_requests (tenant_id, customer_id, received_on, channel, answer_due_on, created_by)
         values ($1, $2, current_date, 'letter', current_date, 'britta')`,
        [north, customer],
      ),
    )

    return { customer, mail: row!.id }
  }

  /** A statement in the name of whoever leads, in a transaction of its own. */
  async function asLead(work: (lead: PoolClient) => Promise<unknown>) {
    const lead = await admin.connect()

    try {
      await lead.query('begin')
      await lead.query(
        `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                set_config('app.reason', 'Löschanfrage beantwortet', true)`,
        [north],
      )
      await work(lead)
      await lead.query('commit')
    } catch (error) {
      await lead.query('rollback').catch(() => undefined)
      throw error
    } finally {
      lead.release()
    }
  }

  /** The request answered by restricting the customer, its first logged change. */
  async function restrict(customer: string) {
    await asLead((lead) =>
      lead.query(
        "update erasure_requests set status = 'restricted', restricted_at = now() where customer_id = $1",
        [customer],
      ),
    )
  }

  async function remove(customer: string) {
    await admin.query('update customers set deleted_at = now() where id = $1', [customer])
  }

  // The reason as the pass writes it when it refuses one, code first.
  const restrictedReason = `ERESTRICTED: ${restrictedCustomerMail}`
  const deletedReason = `ECUSTOMER: ${deletedCustomerMail}`
  const changes = [
    [
      'restricted on a request for deletion',
      restrict,
      restrictedReason,
      'update erasure_requests%',
    ],
    ['deleted', remove, deletedReason, 'update customers%'],
  ] as const

  // Asked before its files are made; the change comes after the question.
  it.each(changes)(
    'is not sent once its customer is %s while its files are made',
    async (_, change, reason) => {
      const { customer, mail } = await aCustomerMail()
      const post = recording()

      await runMailCycle({
        ...job(post.transport, morning),
        attachments: async () => {
          await change(customer)

          return []
        },
      })

      expect(post.sent.filter((sent) => sent.to.address === 'berg@example.org')).toEqual([])
      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [mail]))
          .rows,
      ).toEqual([{ status: 'failed', last_error: reason }])
    },
  )

  // Held while it goes out: the change waits for it, and it stays sent.
  it.each(changes)(
    'is out before its customer is %s while it is sent, and stays sent',
    async (_, change, _reason, statement) => {
      const { customer, mail } = await aCustomerMail()
      let changing: Promise<unknown> = Promise.resolve()
      const sent: OutgoingMail[] = []
      const transport: MailTransport = {
        send: async (outgoing) => {
          changing = change(customer)
          await sessionWaitsForALock(admin, statement)
          sent.push(outgoing)
        },
        verify: () => Promise.resolve(),
        close: () => undefined,
      }

      await runMailCycle({ ...job(transport, morning), attachments: () => Promise.resolve([]) })
      await changing

      expect(sent.filter((outgoing) => outgoing.to.address === 'berg@example.org')).toHaveLength(1)
      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [mail]))
          .rows,
      ).toEqual([{ status: 'sent', last_error: null }])
      // In this order (CodeRabbit): the change gives the mail up once it is
      // out and holds the write locks while it does, so the mark of the pass,
      // which takes them first, comes after it, and marks it sent all the same.
      expect(
        (
          await admin.query<{ status: string }>(
            `select new_value as status from audit_entries
              where table_name = 'mail_outbox' and record_id = $1 and field = 'status'
              order by sequence`,
            [mail],
          )
        ).rows.map((row) => row.status),
      ).toEqual(['pending', 'failed', 'sent'])
    },
  )

  // Only what still waits: a mail that went out stays as it went.
  it.each(changes)(
    'leaves a mail that went out as it is when its customer is %s',
    async (_, change) => {
      const { customer, mail } = await aCustomerMail()

      await admin.query(
        "update mail_outbox set status = 'sent', sent_at = now(), last_error = null where id = $1",
        [mail],
      )
      await change(customer)

      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [mail]))
          .rows,
      ).toEqual([{ status: 'sent', last_error: null }])
    },
  )

  // The change holds the write locks of the business before it locks a row of
  // the outbox, as a mark of the pass does: the mark holds them first here.
  it.each(changes)(
    'is given up when its customer is %s beside a mark of it, without the two waiting for each other',
    async (_, change, reason, statement) => {
      const { customer, mail } = await aCustomerMail()
      const marking = await admin.connect()
      let changing: Promise<{ readonly failed: unknown } | null> | null = null

      try {
        await marking.query('begin')
        await marking.query(
          `select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'britta', true),
                  set_config('app.reason', 'mail', true)`,
          [north],
        )
        await marking.query('select public.file_naming_lock($1)', [north])

        changing = change(customer).then(
          () => null,
          (error: unknown) => ({ failed: error }),
        )
        await sessionWaitsForALock(admin, statement)
        await marking.query('update mail_outbox set updated_at = now() where id = $1', [mail])
        await marking.query('commit')
      } finally {
        await marking.query('rollback').catch(() => undefined)
        marking.release()
        await changing
      }

      expect(await changing).toBeNull()
      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [mail]))
          .rows,
      ).toEqual([{ status: 'failed', last_error: reason }])
    },
  )

  // As the application changes them, under the rules of the business and its
  // rights on the outbox (the review): the route deletes with the statement
  // of `customer.write`, the answer to the request restricts as whoever
  // leads. The mail of another customer and one that went out stay.
  it('is given up when the application deletes or restricts its customer', async () => {
    const [deleted, restricted, other] = [newId(), newId(), newId()]
    const [ofDeleted, ofRestricted, ofOther, sentOfDeleted] = [newId(), newId(), newId(), newId()]
    const request = newId()

    await admin.query(
      `begin;
       select set_config('app.tenant_id', '${west}', true), set_config('app.user_id', 'wera', true),
              set_config('app.reason', 'Testdaten', true);
       -- Who leads West: the owner, by the role a business is given.
       insert into tenant_roles (tenant_id, key, label, rights, leads)
         values ('${west}', 'owner', 'Inhaber', '{}', true) on conflict do nothing;
       insert into customers (id, tenant_id, kind, name)
         values ('${deleted}', '${west}', 'private', 'Familie Berg'),
                ('${restricted}', '${west}', 'private', 'Familie Lind'),
                ('${other}', '${west}', 'private', 'Familie Kern');
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, subject, body,
                                customer_id, status)
         select m.id, '${west}', 'appointment_confirmation', 'appointment_confirmation:' || m.id, 'Elektro West',
                'kunde@example.org', 'Ihr Termin', 'Guten Tag', m.customer, m.status::mail_status
           from (values ('${ofDeleted}'::uuid, '${deleted}'::uuid, 'pending'),
                        ('${ofRestricted}'::uuid, '${restricted}'::uuid, 'pending'),
                        ('${ofOther}'::uuid, '${other}'::uuid, 'pending'),
                        ('${sentOfDeleted}'::uuid, '${deleted}'::uuid, 'sent')) m (id, customer, status);
       insert into erasure_requests (id, tenant_id, customer_id, received_on, channel, answer_due_on, created_by)
         values ('${request}', '${west}', '${restricted}', current_date, 'letter', current_date, 'wera');
       commit;`,
    )

    const lead = { tenantId: west, userId: 'wera' }

    await database.forTenant(lead, (tx) =>
      tx
        .update(customers)
        .set({ deletedAt: new Date() })
        .where(eq(customers.id, deleted as CustomerId)),
    )
    expect(await database.forTenant(lead, (tx) => restrictCustomer(tx, request))).toBe(true)

    const { rows } = await admin.query<{ id: string; status: string; last_error: string | null }>(
      'select id, status, last_error from mail_outbox where tenant_id = $1',
      [west],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, [row.status, row.last_error]]))).toEqual({
      [ofDeleted]: ['failed', deletedReason],
      [ofRestricted]: ['failed', restrictedReason],
      [ofOther]: ['pending', null],
      [sentOfDeleted]: ['sent', null],
    })
  })
})

/**
 * A message goes out on what the pass found when it asked
 * (GHSA-p46h-gvvf-m75x): a job, document or appointment given to another
 * customer after the question, or the claim of the business to the transition
 * for e-invoices, moves its next attempt, the pass does not hold it, and the
 * next pass asks again. Until then the file made meanwhile, with the details
 * of the other customer, went to the address of the first.
 */
describe('a message whose customer or ground changes on its way', () => {
  /** Two customers, a job of each, an appointment and a draft of the first, and a mail about each. */
  async function theirMails() {
    const ids = {
      first: newId(),
      second: newId(),
      job: newId(),
      otherJob: newId(),
      appointment: newId(),
      document: newId(),
      ofJob: newId(),
      ofAppointment: newId(),
      ofDocument: newId(),
      ofInvoice: newId(),
      sentOfJob: newId(),
    }

    await admin.query(
      `begin;
       select set_config('app.tenant_id', '${north}', true), set_config('app.user_id', 'britta', true),
              set_config('app.reason', 'Testdaten', true);
       insert into customers (id, tenant_id, kind, name, email)
         values ('${ids.first}', '${north}', 'private', 'Familie Berg', 'berg@example.org'),
                ('${ids.second}', '${north}', 'private', 'Familie Lind', 'lind@example.org');
       insert into jobs (id, tenant_id, customer_id, kind, status, designation)
         values ('${ids.job}', '${north}', '${ids.first}', 'service', 'active', 'Wallbox'),
                ('${ids.otherJob}', '${north}', '${ids.second}', 'service', 'active', 'Zählerschrank');
       insert into appointments (id, tenant_id, job_id, starts_at, ends_at)
         values ('${ids.appointment}', '${north}', '${ids.job}', '2037-10-01 08:00+02', '2037-10-01 10:00+02');
       insert into documents (id, tenant_id, customer_id, kind, status, document_date, subject)
         values ('${ids.document}', '${north}', '${ids.first}', 'quote', 'draft', '2037-09-01', 'Wallbox');
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, subject, body,
                                customer_id, job_id, appointment_id, document_id)
         values ('${ids.ofJob}', '${north}', 'job_instructions', 'job_instructions:${ids.ofJob}', 'Elektro Nord GmbH',
                 'berg@example.org', 'Ihr Auftrag', 'Guten Tag', '${ids.first}', '${ids.job}', null, null),
                ('${ids.ofAppointment}', '${north}', 'appointment_confirmation',
                 'appointment_confirmation:${ids.ofAppointment}', 'Elektro Nord GmbH', 'berg@example.org',
                 'Ihr Termin', 'Guten Tag', '${ids.first}', null, '${ids.appointment}', null),
                ('${ids.ofDocument}', '${north}', 'document', 'document:${ids.ofDocument}', 'Elektro Nord GmbH',
                 'berg@example.org', 'Ihr Angebot', 'Guten Tag', '${ids.first}', null, null, '${ids.document}');
       -- The same document as a PDF, which the transition for e-invoices allows.
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, subject, body,
                                customer_id, document_id, attachment)
         values ('${ids.ofInvoice}', '${north}', 'document', 'document:${ids.ofInvoice}', 'Elektro Nord GmbH',
                 'berg@example.org', 'Ihre Rechnung', 'Guten Tag', '${ids.first}', '${ids.document}', 'pdf');
       -- Out already: a change does not touch it.
       insert into mail_outbox (id, tenant_id, kind, cause, sender_name, recipient_address, subject, body,
                                customer_id, job_id, status, sent_at)
         values ('${ids.sentOfJob}', '${north}', 'job_instructions', 'job_instructions:${ids.sentOfJob}',
                 'Elektro Nord GmbH', 'berg@example.org', 'Ihr Auftrag', 'Guten Tag', '${ids.first}', '${ids.job}',
                 'sent', now());
       commit;`,
    )

    return ids
  }

  type Mails = Awaited<ReturnType<typeof theirMails>>

  const changes: readonly (readonly [
    string,
    (mails: Mails) => string,
    (mails: Mails) => readonly string[],
  ])[] = [
    [
      'a job given to another customer',
      (m) => `update jobs set customer_id = '${m.second}' where id = '${m.job}'`,
      (m) => [m.ofJob, m.ofAppointment],
    ],
    [
      'a document given to another customer',
      (m) => `update documents set customer_id = '${m.second}' where id = '${m.document}'`,
      (m) => [m.ofDocument, m.ofInvoice],
    ],
    [
      'an appointment moved to a job of another customer',
      (m) => `update appointments set job_id = '${m.otherJob}' where id = '${m.appointment}'`,
      (m) => [m.ofAppointment],
    ],
    [
      'the claim of the business to the transition for e-invoices',
      () => `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
               values ('${north}', 'e_invoice.transition_claimed', '2037-01-01', 'flag', 1)`,
      (m) => [m.ofInvoice],
    ],
    [
      'another setting of the business',
      () => `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
               values ('${north}', 'customer_reminder.mail', '2037-01-01', 'flag', 1)`,
      () => [],
    ],
  ]

  // Each change made in a transaction that is taken back.
  it.each(changes)('is asked again only where it rests on %s', async (_, change, asked) => {
    const mails = await theirMails()
    const claimed = await database.forTenant({ tenantId: north, reason: 'mail' }, (tx) =>
      outbox.claimDue(tx, morning),
    )
    const client = await admin.connect()

    const nextAttempts = async () =>
      new Map(
        // As text: a move by a microsecond is below what a `Date` holds.
        (
          await client.query<{ id: string; at: string }>(
            'select id, next_attempt_at::text as at from mail_outbox where tenant_id = $1',
            [north],
          )
        ).rows.map((row) => [row.id, row.at]),
      )

    try {
      await client.query('begin')

      const before = await nextAttempts()

      await client.query(change(mails))

      const after = await nextAttempts()
      const moved = [...after].filter(([id, at]) => before.get(id) !== at).map(([id]) => id)

      expect(claimed).toHaveLength(4)
      expect(before.size).toBe(5)
      expect(moved.sort()).toEqual([...asked(mails)].sort())
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  // To the end: given to another customer while its files are made, the mail
  // is not sent, and the next pass refuses it.
  it('is not sent once its job goes to another customer while its files are made', async () => {
    const mails = await theirMails()
    const post = recording()

    await admin.query('delete from mail_outbox where id <> $1', [mails.ofAppointment])
    await runMailCycle({
      ...job(post.transport, morning),
      attachments: async () => {
        await admin.query('update jobs set customer_id = $1 where id = $2', [
          mails.second,
          mails.job,
        ])

        return []
      },
    })

    expect(post.sent).toEqual([])
    expect(
      (await admin.query('select status from mail_outbox where id = $1', [mails.ofAppointment]))
        .rows,
    ).toEqual([{ status: 'pending' }])

    await runMailCycle({
      // Once the claim of the first pass ran out.
      ...job(post.transport, minutesLater(morning, claimMinutes + 1)),
      attachments: () => Promise.resolve([]),
    })

    expect(post.sent).toEqual([])
    expect(
      (
        await admin.query('select status, last_error from mail_outbox where id = $1', [
          mails.ofAppointment,
        ])
      ).rows,
    ).toEqual([{ status: 'failed', last_error: `ECUSTOMER: ${reassignedCustomerMail}` }])
  })
})

describe('a message out while its mail server is removed', () => {
  it('is marked sent, not given up with the server (GHSA-rwx6-q8x4-7q47)', async () => {
    const id = await aWaitingMail()
    let removal: Promise<unknown> = Promise.resolve()
    const transport: MailTransport = {
      send: async () => {
        // The office removes the server while the mail goes out.
        removal = asSomebodyElse(() =>
          database.forTenant({ tenantId: north, reason: 'mail' }, (tx) =>
            outbox.giveUpPending(tx, 'Der Mailserver wurde entfernt.', morning),
          ),
        )
        await sessionWaitsForALock(admin, 'update "mail_outbox"%')
      },
      verify: () => Promise.resolve(),
      close: () => undefined,
    }

    await runMailCycle(job(transport, morning))
    await removal

    expect(
      (await admin.query('select status, last_error from mail_outbox where id = $1', [id])).rows,
    ).toEqual([{ status: 'sent', last_error: null }])
  })
})

describe('a message the server refuses while a deletion waits for it', () => {
  // Once to be tried again, once for good: either way the deletion's mark
  // stays, and the pass neither counts the message nor names its address.
  it.each([
    ['for now', new MailDeliveryError('Der Server antwortet nicht.', 'ECONNECTION', null)],
    ['for good', new MailDeliveryError('Postfach unbekannt', 'EENVELOPE', 550)],
  ])(
    '%s stays given up by the deletion, not waiting again (GHSA-rwx6-q8x4-7q47)',
    async (_, refusal) => {
      const id = await aWaitingMail()
      let deletion: Promise<unknown> = Promise.resolve()
      let waited: Promise<unknown> = Promise.resolve()
      const transport: MailTransport = {
        send: async () => {
          deletion = admin.query(emptying, [id])
          // Kept outside the send: a deletion that does not wait would fail
          // the send here, and the pass take that for the refusal below.
          waited = sessionWaitsForALock(admin, 'update mail_outbox%')
          await waited.catch(() => undefined)

          throw refusal
        },
        verify: () => Promise.resolve(),
        close: () => undefined,
      }
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

      try {
        expect(await runMailCycle(job(transport, morning))).toMatchObject({
          sent: 0,
          retried: 0,
          failed: 0,
        })
        await deletion
        // The deletion waited for the message while it was being sent.
        await waited

        expect(warned.mock.calls.flat().join(' ')).not.toContain('nicht mehr versucht')
        expect(warned.mock.calls.flat().join(' ')).not.toContain('britta@example.de')
      } finally {
        warned.mockRestore()
      }

      expect(
        (await admin.query('select status, last_error from mail_outbox where id = $1', [id])).rows,
      ).toEqual([{ status: 'failed', last_error: 'Kunde gelöscht' }])
    },
  )
})
