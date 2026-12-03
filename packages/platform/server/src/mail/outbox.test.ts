import type { TenantId } from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type ProbeFoundation, probeFoundation } from '../authentication/probe-application.js'
import { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { standingInLine } from '../database/test-database.js'
import { holdTenantWrites } from '../database/write-order.js'
import { probeMailOutbox } from '../database/probe-schema.js'
import {
  claimMinutes,
  mailOutboxStore,
  maximumAttempts,
  retryDelay,
  retryMinutes,
} from './outbox.js'
import { MailDeliveryError } from './transport.js'

/**
 * The outbox of the mail as the foundation keeps it, on the outbox of an
 * application that is nobody's: the probe application tells people about
 * parcels and visits, and keeps the number of a parcel in a column of its
 * own. Which kinds there are and what else a row carries is the
 * application's; when a message is due, how often it is tried and when it is
 * given up on is the same for every one.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Mandant Nord' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Mandant Süd' }

const outbox = mailOutboxStore(probeMailOutbox)

let foundation: ProbeFoundation
let admin: Pool
let database: Database

const actor = (tenantId: TenantId = north.id) => ({ tenantId, reason: 'mail' })

/** A message about a parcel, written the way a cause writes it. */
async function aMessage(
  over: {
    readonly tenantId?: TenantId
    readonly cause?: string
    readonly nextAttemptAt?: Date
    readonly parcelNumber?: string
    readonly attempts?: number
  } = {},
) {
  const tenantId = over.tenantId ?? north.id

  const [row] = await database.forTenant(actor(tenantId), (tx) =>
    tx
      .insert(probeMailOutbox)
      .values({
        tenantId,
        kind: 'parcel_waiting',
        cause: over.cause ?? `parcel:${newId<'parcel'>()}`,
        parcelNumber: over.parcelNumber ?? 'P-0001',
        senderName: 'Mandant Nord',
        recipientAddress: 'empfang@nord.example.de',
        subject: 'Ein Paket wartet',
        body: 'Am Empfang wartet ein Paket.',
        ...(over.nextAttemptAt ? { nextAttemptAt: over.nextAttemptAt } : {}),
        ...(over.attempts === undefined ? {} : { attempts: over.attempts }),
      })
      .returning(),
  )

  if (!row) {
    throw new Error('No message was written.')
  }

  return row
}

async function stateOf(id: string) {
  const { rows } = await admin.query<{
    status: string
    attempts: number
    next_attempt_at: Date
    last_error: string | null
    sent_at: Date | null
  }>(
    'select status, attempts, next_attempt_at, last_error, sent_at from mail_outbox where id = $1',
    [id],
  )

  return rows[0]
}

const minutes = (count: number) => count * 60_000

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north, south])
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
}, 60_000)

beforeEach(async () => {
  await admin.query('delete from mail_outbox')
})

afterAll(async () => {
  await database.close()
  await admin.end()
  foundation.remove()
})

describe('a message in the outbox', () => {
  it('is claimed when it is due, whole, with what the application keeps beside it', async () => {
    const now = new Date()
    const due = await aMessage({
      parcelNumber: 'P-0042',
      nextAttemptAt: new Date(now.getTime() - 1),
    })
    await aMessage({ nextAttemptAt: new Date(now.getTime() + minutes(1)) })

    const claimed = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))

    expect(claimed.map((message) => message.id)).toEqual([due.id])
    expect(claimed[0]).toMatchObject({ kind: 'parcel_waiting', parcelNumber: 'P-0042' })
    expect(claimed[0]?.attempts).toBe(1)
    // Left alone for the length of a claim, so that a pass which dies between
    // claiming and sending loses nothing.
    expect(claimed[0]?.nextAttemptAt.getTime()).toBe(now.getTime() + minutes(claimMinutes))
  })

  it('is claimed oldest first, and no more than asked for', async () => {
    const now = new Date()
    const first = await aMessage({ nextAttemptAt: new Date(now.getTime() - minutes(3)) })
    const second = await aMessage({ nextAttemptAt: new Date(now.getTime() - minutes(2)) })
    await aMessage({ nextAttemptAt: new Date(now.getTime() - minutes(1)) })

    const claimed = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, now, 2))

    expect(claimed.map((message) => message.id)).toEqual([first.id, second.id])
  })

  it('is claimed by one pass only, the other waiting for its claim and finding it no longer due', async () => {
    const now = new Date()
    const message = await aMessage({ nextAttemptAt: new Date(now.getTime() - 1) })

    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let claimedOnce = () => {}
    const firstHasClaimed = new Promise<void>((resolve) => {
      claimedOnce = resolve
    })

    const first = database.forTenant(actor(), async (tx) => {
      const rows = await outbox.claimDue(tx, now)
      claimedOnce()
      await held

      return rows
    })

    // A first claim that fails says so instead of leaving the test waiting.
    await Promise.race([firstHasClaimed, first])

    // The claim holds the write locks of the tenant first, as every logged
    // change does (opengewerk#1172): the second waits for the first to end.
    const second = database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))

    try {
      // Let go only once PostgreSQL says the second waits for a lock: one that
      // had not reached the database yet would pass a timer all the same.
      await standingInLine(admin, 1)
    } finally {
      // Both transactions end, whatever the second did.
      release()
      await Promise.allSettled([first, second])
    }

    expect((await first).map((row) => row.id)).toEqual([message.id])
    expect(await second).toEqual([])
  })

  it('is looked for without waiting for a logged change of the tenant while none is due', async () => {
    const now = new Date()
    // Due only in a minute, and nothing else waits.
    await aMessage({ nextAttemptAt: new Date(now.getTime() + 60_000) })

    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change, a catalog taken over perhaps: it holds the write
    // locks of the tenant until it ends.
    const changing = database.forTenant(actor(), async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    const claim = database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))
    let waited: readonly string[] | 'waiting'

    try {
      waited = await Promise.race([
        claim.then((rows) => rows.map((row) => row.id)),
        new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
      ])
    } finally {
      // Both transactions end, whatever the claim did.
      release()
      await Promise.allSettled([changing, claim])
    }

    expect(waited).toEqual([])
  })

  it('counts its claim from after it waited for the write locks of the tenant', async () => {
    const start = new Date()
    const message = await aMessage({ nextAttemptAt: new Date(start.getTime() - 1) })
    let time = start

    let release = () => {}
    const ended = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const holdingWrites = new Promise<void>((resolve) => {
      heldOnce = resolve
    })

    // A long logged change: it holds the write locks of the tenant until it ends.
    const changing = database.forTenant(actor(), async (tx) => {
      await holdTenantWrites(tx)
      heldOnce()
      await ended
    })

    // A change that fails says so instead of leaving the test waiting.
    await Promise.race([holdingWrites, changing])

    const claim = database.forTenant(actor(), (tx) => outbox.claimDue(tx, () => time))

    try {
      await standingInLine(admin, 1)
      // The claim waited longer than a claim lasts.
      time = new Date(start.getTime() + (claimMinutes + 5) * 60_000)
    } finally {
      // Both transactions end, whatever the claim did.
      release()
      await Promise.allSettled([changing, claim])
    }

    const [claimed] = await claim

    expect(claimed?.id).toBe(message.id)
    expect(claimed?.nextAttemptAt).toEqual(new Date(time.getTime() + claimMinutes * 60_000))
  })

  it('is passed by without waiting while it is being sent', async () => {
    const now = new Date()
    const message = await aMessage({ nextAttemptAt: new Date(now.getTime() - 1) })

    let release = () => {}
    const sent = new Promise<void>((resolve) => {
      release = resolve
    })
    let heldOnce = () => {}
    const sending = new Promise<boolean>((resolve) => {
      heldOnce = () => resolve(true)
    })

    // Held as the pass holds it while the mail server takes its time.
    const holding = database.forTenant(actor(), async (tx) => {
      const held = await outbox.holdWaiting(tx, message)
      heldOnce()
      await sent

      return held
    })

    // Holding that fails says so instead of leaving the test waiting.
    await Promise.race([sending, holding])

    // A slow mail server holds up no other pass: the held row is skipped.
    const second = database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))
    let waited: readonly string[] | 'waiting'

    try {
      waited = await Promise.race([
        second.then((rows) => rows.map((row) => row.id)),
        new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 2_000)),
      ])
    } finally {
      // Both transactions end, whatever the second did.
      release()
      await Promise.allSettled([holding, second])
    }

    expect(waited).toEqual([])
    expect(await holding).toBe(true)
  })

  it('is claimed only in its own tenant', async () => {
    const now = new Date()
    await aMessage({ tenantId: south.id, nextAttemptAt: new Date(now.getTime() - 1) })

    const claimed = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))

    expect(claimed).toEqual([])
  })

  it('is sent once marked so, and its last error goes', async () => {
    const message = await aMessage()
    const now = new Date()
    await admin.query(`update mail_outbox set last_error = 'ETIMEDOUT: war weg' where id = $1`, [
      message.id,
    ])

    await database.forTenant(actor(), (tx) => outbox.markSent(tx, message, now))

    expect(await stateOf(message.id)).toMatchObject({
      status: 'sent',
      last_error: null,
      sent_at: now,
    })
  })

  it('is not marked sent by an attempt claimed before the one it waits for', async () => {
    // Claimed a fifth time once the claim of the fourth ran out, after the
    // fourth had sent: the fifth made a link of its own and sends again.
    const message = await aMessage({ attempts: 5 })
    const before = await stateOf(message.id)

    await database.forTenant(actor(), (tx) =>
      outbox.markSent(tx, { id: message.id, attempts: 4 }, new Date()),
    )

    expect(await stateOf(message.id)).toEqual(before)
  })

  // An application moves the next attempt when something the message rests on
  // changed after the pass asked about it (GHSA-p46h-gvvf-m75x): the pass does
  // not hold it, and the next one asks again and holds what it claimed.
  it('is not held once its next attempt moved after the claim, and is claimed again', async () => {
    const now = new Date()
    const message = await aMessage({ nextAttemptAt: new Date(now.getTime() - 1) })
    const [claimed] = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, now))

    expect(claimed?.id).toBe(message.id)
    await admin.query('update mail_outbox set next_attempt_at = now() where id = $1', [message.id])

    const hold = (held: typeof claimed) =>
      database.forTenant(actor(), (tx) => outbox.holdWaiting(tx, held!))

    expect(await hold(claimed)).toBe(false)

    const later = new Date(now.getTime() + 60_000)
    const [again] = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, later))

    expect(again?.id).toBe(message.id)
    expect(await hold(again)).toBe(true)
  })
})

describe('a message that did not go out', () => {
  /**
   * The next attempt a claim sets: a time of the clock of the pass, to the
   * millisecond, which is what the pass holds and marks a message with.
   */
  const claimed = () => new Date(Date.now() + claimMinutes * 60_000)

  it('waits longer after every attempt, quick at first and then patient', () => {
    expect(retryMinutes).toEqual([1, 5, 15, 60, 180])
    expect([1, 2, 3, 4, 5, 6, 19].map(retryDelay)).toEqual([1, 5, 15, 60, 180, 180, 180])
  })

  it('is tried again after its wait, with the reason it failed', async () => {
    const message = await aMessage({ attempts: 3, nextAttemptAt: claimed() })
    const now = new Date()
    const failure = new MailDeliveryError('Verbindung abgebrochen', 'ECONNECTION', null)

    const outcome = await database.forTenant(actor(), (tx) =>
      outbox.markFailed(tx, { ...message, attempts: 3 }, failure, now),
    )

    expect(outcome).toBe('retry')
    expect(await stateOf(message.id)).toMatchObject({
      status: 'pending',
      last_error: 'ECONNECTION: Verbindung abgebrochen',
      next_attempt_at: new Date(now.getTime() + minutes(15)),
    })
  })

  it('is given up on after an answer that will not change, and stays with it', async () => {
    const message = await aMessage({ attempts: 1, nextAttemptAt: claimed() })
    const now = new Date()
    const refused = new MailDeliveryError('Postfach unbekannt', 'EENVELOPE', 550)

    const outcome = await database.forTenant(actor(), (tx) =>
      outbox.markFailed(tx, { ...message, attempts: 1 }, refused, now),
    )

    expect(outcome).toBe('failed')
    expect(await stateOf(message.id)).toMatchObject({
      status: 'failed',
      last_error: 'EENVELOPE: Postfach unbekannt',
    })
  })

  it('is given up on after the last attempt', async () => {
    const message = await aMessage({ attempts: maximumAttempts - 1, nextAttemptAt: claimed() })
    const failure = new MailDeliveryError('Zeit abgelaufen', 'ETIMEDOUT', null)

    const before = await database.forTenant(actor(), (tx) =>
      outbox.markFailed(tx, { ...message, attempts: maximumAttempts - 1 }, failure, new Date()),
    )
    const waiting = await stateOf(message.id)
    await admin.query('update mail_outbox set attempts = $2 where id = $1', [
      message.id,
      maximumAttempts,
    ])
    // Claimed once more, as the retry set it.
    const last = await database.forTenant(actor(), (tx) =>
      outbox.markFailed(
        tx,
        { ...message, attempts: maximumAttempts, nextAttemptAt: waiting?.next_attempt_at as Date },
        failure,
        new Date(),
      ),
    )

    expect([before, last]).toEqual(['retry', 'failed'])
    expect(waiting?.status).toBe('pending')
    expect((await stateOf(message.id))?.status).toBe('failed')
  })

  it('keeps a later attempt as it is when the failure of an earlier one comes late', async () => {
    // Claimed a fifth time once the claim of the fourth ran out, while the
    // fourth was still under way.
    const message = await aMessage({ attempts: 5, nextAttemptAt: claimed() })
    const refused = new MailDeliveryError('Postfach unbekannt', 'EENVELOPE', 550)
    const before = await stateOf(message.id)

    expect(
      await database.forTenant(actor(), (tx) =>
        outbox.markFailed(tx, { ...message, attempts: 4 }, refused, new Date()),
      ),
    ).toBe('overtaken')
    expect(await stateOf(message.id)).toEqual(before)
  })

  it('keeps no more of a reason than fits', async () => {
    const message = await aMessage({ attempts: 1, nextAttemptAt: claimed() })
    const failure = new MailDeliveryError('x'.repeat(2_000), null, null)

    await database.forTenant(actor(), (tx) =>
      outbox.markFailed(tx, { ...message, attempts: 1 }, failure, new Date()),
    )

    expect((await stateOf(message.id))?.last_error).toHaveLength(1_000)
  })

  // Moved by the application to be asked again (GHSA-p46h-gvvf-m75x): the
  // failure of the attempt it was claimed for writes nothing, not even the
  // last one, and the claim after it asks again.
  it('stays as it is when its next attempt moved after the claim, the last attempt too', async () => {
    const message = await aMessage({ attempts: maximumAttempts, nextAttemptAt: claimed() })

    await admin.query(
      "update mail_outbox set next_attempt_at = next_attempt_at + interval '1 microsecond' where id = $1",
      [message.id],
    )

    const before = await stateOf(message.id)
    const refused = new MailDeliveryError(
      'Die Nachricht wartet nicht mehr auf diesen Versuch.',
      'EOVERTAKEN',
      null,
    )

    expect(
      await database.forTenant(actor(), (tx) =>
        outbox.markFailed(tx, message, refused, new Date()),
      ),
    ).toBe('overtaken')
    expect(await stateOf(message.id)).toEqual(before)

    // Past its last attempt, the claim after it takes it all the same and
    // the pass asks again (CodeRabbit): nothing leaves it waiting for good.
    const after = new Date(message.nextAttemptAt.getTime() + 60_000)
    const [again] = await database.forTenant(actor(), (tx) => outbox.claimDue(tx, after))

    expect(again?.id).toBe(message.id)
    expect(again?.attempts).toBe(maximumAttempts + 1)
  })
})

describe('the messages of a tenant that removed its mail server', () => {
  it('are given up on while waiting, with the reason, and nothing else is touched', async () => {
    const waiting = await aMessage()
    const sent = await aMessage()
    const elsewhere = await aMessage({ tenantId: south.id })
    const now = new Date()
    await database.forTenant(actor(), (tx) => outbox.markSent(tx, sent, now))

    await database.forTenant(actor(), (tx) =>
      outbox.giveUpPending(tx, 'Der Mailserver wurde entfernt.', now),
    )

    expect(await stateOf(waiting.id)).toMatchObject({
      status: 'failed',
      last_error: 'Der Mailserver wurde entfernt.',
    })
    expect((await stateOf(sent.id))?.status).toBe('sent')
    expect((await stateOf(elsewhere.id))?.status).toBe('pending')
  })
})
