import type { TenantId } from '@opengewerk/platform-domain'
import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { authSessions } from '../database/schema/authentication.js'
import { type PushTables, pushTestKind } from '../database/schema/push.js'
import { holdTenantWrites } from '../database/write-order.js'

/**
 * How long a message waits after each failed attempt, in minutes. Shorter than
 * for mail and fewer of them: a push message is about today, and one that
 * cannot go out within the hour is not much use after it. Its `expires_at`
 * ends the trying in any case.
 */
export const pushRetryMinutes: readonly number[] = [1, 5, 15, 30, 60]

/** After this many attempts a message is given up on. */
export const pushMaximumAttempts = 6

/** How long a claimed message is left alone, as for mail. */
export const pushClaimMinutes = 10

function minutesAfter(now: Date, minutes: number): Date {
  return new Date(now.getTime() + minutes * 60_000)
}

type Tables = PushTables

/** A device that takes push messages, as its row stands. */
export type PushDevice = Tables['pushSubscriptions']['$inferSelect']

/** A push message, as its row stands. */
export type PushRow = Tables['pushOutbox']['$inferSelect']

/** A message that is due, with the device it goes to. */
export interface ClaimedPush {
  readonly message: PushRow
  readonly subscription: PushDevice
}

/** What a push message says: a title and one line, never a name or an address. */
export interface PushText {
  readonly title: string
  readonly body: string
}

/** A message waiting to be written: for whom, about what, where a tap leads and until when it is any use. */
export interface PushDraft<Entry extends string, Occasion extends string> {
  readonly kind: Occasion | typeof pushTestKind
  readonly cause: string
  readonly userId: string
  readonly text: PushText
  /** Where a tap leads, on a device of each entry. */
  readonly urls: Readonly<Record<Entry, string>>
  readonly expiresAt: Date
  /**
   * Whether the message comes whatever its person switched off: for what an
   * application decides nobody may miss. Left out, the occasion is asked of
   * the person's choices. It still goes to no device that is signed out.
   */
  readonly always?: boolean
  /**
   * Asked first in the transaction that writes the messages, before it takes
   * the write locks of the tenant (`holdTenantWrites`): the place for a row
   * held with a share lock that another transaction locks for update before
   * its first logged change, as the membership of a person is when somebody
   * is shut out. Taken after the write locks, the two would wait for each
   * other the other way round. False writes none. It reads and locks, and
   * writes nothing of its own: where it says yes and no device is reached
   * afterwards, or the occasion was switched off meanwhile, the transaction
   * ends without messages and keeps what it did. What has to stand or fall
   * with the messages belongs in `within`.
   */
  readonly before?: (tx: TenantTransaction) => Promise<boolean>
  /**
   * Asked in the transaction that writes the messages, once a device is
   * reached and before anything is written: false writes none and takes
   * back what it wrote itself. What it writes stands or falls with the
   * messages, and where every device had the message already it is taken
   * back as well, so an application can keep a mark of its own that holds
   * exactly when a message was written. It runs behind the write locks of
   * the tenant, so it locks no row another transaction may lock first
   * (`before` is for that).
   */
  readonly within?: (tx: TenantTransaction) => Promise<boolean>
  /**
   * The moment by which the writing gives up, where the message has one:
   * each of its transactions, the first read of the devices and the check of
   * their sessions included, holds its locks and statements to the time left,
   * and one with no time left writes nothing.
   */
  readonly until?: Date
}

/** Why a message did not go out, and whether waiting can help. */
export interface PushFailure {
  readonly reason: string
  readonly permanent: boolean
  /** What the push service asked to wait, in seconds, where it asked. */
  readonly afterSeconds?: number | null
}

/**
 * The devices among these whose session still exists. A device is signed in
 * with a session, and a device signed out, by itself, from another one or by a
 * new password, gets nothing more; a device without a session at all keeps
 * its messages.
 */
/** Thrown where the writing of a message has no time left before its `until`. */
export class PushTimeUp extends Error {
  constructor() {
    super('Die Nachricht hat ihre Zeit überschritten.')
  }
}

/** Holds the locks and statements of a transaction to the time left before `until`. */
async function keepTo(tx: { execute: TenantTransaction['execute'] }, until: Date | undefined) {
  if (until === undefined) {
    return
  }

  const left = Math.ceil(until.getTime() - Date.now())

  if (left <= 0) {
    throw new PushTimeUp()
  }

  await tx.execute(
    sql`select set_config('lock_timeout', ${String(left)}, true),
           set_config('statement_timeout', ${String(left)}, true)`,
  )
}

export async function signedIn<Device extends Pick<PushDevice, 'sessionId'>>(
  database: Database,
  devices: readonly Device[],
  now: Date,
  until?: Date,
): Promise<readonly Device[]> {
  const sessionIds = devices.flatMap((device) => (device.sessionId ? [device.sessionId] : []))
  const alive =
    sessionIds.length === 0
      ? new Set<string>()
      : new Set(
          (
            await database.forInstance(async (tx) => {
              await keepTo(tx, until)

              return tx
                .select({ id: authSessions.id })
                .from(authSessions)
                .where(and(inArray(authSessions.id, sessionIds), gt(authSessions.expiresAt, now)))
            })
          ).map((row) => row.id),
        )

  return devices.filter((device) => device.sessionId === null || alive.has(device.sessionId))
}

/** The devices and messages of push of one application, written, claimed, marked and taken off. */
export interface PushStore<Entry extends string = string, Occasion extends string = string> {
  /** The tables, for the routes of push. */
  readonly tables: PushTables<Entry, Occasion>
  /**
   * Writes one message per device of the person, unless the person switched
   * the occasion off or has no device that is still signed in. A draft that
   * says `always` is written whatever was switched off. Once per cause and
   * device, like a mail once per cause. Returns the messages it wrote.
   */
  write(
    database: Database,
    tenantId: TenantId,
    draft: PushDraft<Entry, Occasion>,
    now: Date,
  ): Promise<readonly string[]>
  /** Whether anybody in this tenant takes push at all. */
  anyDevice(tx: TenantTransaction): Promise<boolean>
  /**
   * Takes off the devices of this tenant whose session no longer exists. The
   * browser still holds its subscription, but nobody is signed in there any
   * more, and a message would tell whoever picks the telephone up next what
   * is due. Returns how many.
   */
  forgetSignedOut(database: Database, tenantId: TenantId, now: Date): Promise<number>
  /** Takes a device off, and its messages with it. */
  forget(tx: TenantTransaction, subscriptionId: PushDevice['id']): Promise<void>
  /**
   * Whether a claimed message still waits as this attempt claimed it: a
   * device taken off or handed on to somebody else took it with it.
   */
  stillWaiting(tx: TenantTransaction, message: Pick<PushRow, 'id' | 'attempts'>): Promise<boolean>
  /**
   * Takes the messages that are due and not expired and marks them as being
   * sent, `skip locked` as for mail, so that two passes side by side send
   * nothing twice. `only` narrows it to messages just written, for a test
   * message a route sends at once. `now` may be a clock, asked again once
   * the write locks are held, as for mail.
   */
  claimDue(
    tx: TenantTransaction,
    now: Date | (() => Date),
    only?: readonly string[],
    limit?: number,
  ): Promise<readonly ClaimedPush[]>
  /**
   * Gives up on the messages that were not sent in time: a reminder of
   * something due yesterday says nothing any more. The rows stay, with why.
   */
  giveUpLate(tx: TenantTransaction, now: Date): Promise<number>
  /** The message went out. */
  markSent(tx: TenantTransaction, id: PushRow['id'], now: Date): Promise<void>
  /**
   * The message did not go out this time. It waits and is tried again, unless
   * the answer will not change, it has been tried often enough or it would
   * come too late; then it stays as `failed`, with the reason.
   */
  markFailed(
    tx: TenantTransaction,
    row: Pick<PushRow, 'id' | 'attempts' | 'expiresAt'>,
    failure: PushFailure,
    now: Date,
  ): Promise<'retry' | 'failed' | 'overtaken'>
}

/**
 * The store over the tables an application made with `pushSchema`. The
 * statements are the same whatever its entries and occasions are called.
 */
export function pushStore<const Entry extends string, const Occasion extends string>(
  tables: PushTables<Entry, Occasion>,
): PushStore<Entry, Occasion> {
  const { pushSubscriptions, pushOptOuts, pushOutbox } = tables as unknown as Tables

  async function forget(tx: TenantTransaction, subscriptionId: PushDevice['id']) {
    // The device first, as the deletion of a person holds it before its first
    // logged change (`holdPerson`). Then the write locks of the tenant: the
    // messages of the device go with it, through the key, before the deletion
    // is logged, and a pass over them holds the locks first.
    const [held] = await tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.id, subscriptionId))
      .for('no key update')

    // Taken off already, by another pass perhaps: nothing to wait for.
    if (held === undefined) {
      return
    }

    await holdTenantWrites(tx)
    await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.id, subscriptionId))
  }

  return {
    tables,

    async write(database, tenantId, draft, now) {
      const actor = { tenantId, reason: 'notification' }
      const devices = await database.forTenant(actor, async (tx) => {
        await keepTo(tx, draft.until)

        if (draft.kind !== pushTestKind && draft.always !== true) {
          const [off] = await tx
            .select({ id: pushOptOuts.id })
            .from(pushOptOuts)
            .where(and(eq(pushOptOuts.userId, draft.userId), eq(pushOptOuts.occasion, draft.kind)))

          if (off) {
            return []
          }
        }

        return tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, draft.userId))
      })
      const live = await signedIn(database, devices, now, draft.until)

      if (live.length === 0) {
        return []
      }

      const urls = draft.urls as Readonly<Record<string, string>>
      // Thrown when the application says no, so that its own writes go too.
      const declined = new Error('declined')
      const written = await database
        .forTenant(actor, async (tx) => {
          await keepTo(tx, draft.until)

          if (draft.before !== undefined && !(await draft.before(tx))) {
            throw declined
          }

          // The write locks of the tenant next: the key of each message waits
          // for a device being taken off, and taking one off holds the locks
          // before it. A device taken off since it was read
          // gets nothing.
          await holdTenantWrites(tx)

          // With the entry each has now: signed up again meanwhile, a device
          // may open the application elsewhere.
          const still = await tx
            .select({ id: pushSubscriptions.id, entry: pushSubscriptions.entry })
            .from(pushSubscriptions)
            .where(
              inArray(
                pushSubscriptions.id,
                live.map((device) => device.id),
              ),
            )
          const entries = new Map(still.map((device) => [device.id, device.entry]))
          const reached = live.filter((device) => entries.has(device.id))

          if (reached.length === 0) {
            return []
          }

          // Asked again behind the write locks: switched off since the first
          // read, the occasion writes nothing.
          if (draft.kind !== pushTestKind && draft.always !== true) {
            const [off] = await tx
              .select({ id: pushOptOuts.id })
              .from(pushOptOuts)
              .where(
                and(eq(pushOptOuts.userId, draft.userId), eq(pushOptOuts.occasion, draft.kind)),
              )

            if (off) {
              return []
            }
          }

          if (draft.within !== undefined && !(await draft.within(tx))) {
            throw declined
          }

          const rows = await tx
            .insert(pushOutbox)
            .values(
              reached.map((device) => ({
                tenantId,
                kind: draft.kind,
                cause: draft.cause,
                subscriptionId: device.id,
                title: draft.text.title,
                body: draft.text.body,
                url: urls[entries.get(device.id) ?? device.entry] ?? '/',
                expiresAt: draft.expiresAt,
              })),
            )
            .onConflictDoNothing({
              target: [pushOutbox.tenantId, pushOutbox.cause, pushOutbox.subscriptionId],
            })
            .returning({ id: pushOutbox.id })

          // Every device had the message already: what `within` wrote goes
          // too, so that it holds exactly when a message was written.
          if (draft.within !== undefined && rows.length === 0) {
            throw declined
          }

          return rows
        })
        .catch((error: unknown) => {
          if (error === declined) {
            return []
          }

          throw error
        })

      return written.map((row) => row.id)
    },

    async anyDevice(tx) {
      const [device] = await tx
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .limit(1)

      return device !== undefined
    },

    async forgetSignedOut(database, tenantId, now) {
      const actor = { tenantId, reason: 'push' }
      const bound = await database.forTenant(actor, (tx) =>
        tx.select().from(pushSubscriptions).where(isNotNull(pushSubscriptions.sessionId)),
      )

      if (bound.length === 0) {
        return 0
      }

      const alive = new Set((await signedIn(database, bound, now)).map((device) => device.id))
      const gone = bound.filter((device) => !alive.has(device.id))

      for (const device of gone) {
        await database.forTenant(actor, (tx) => forget(tx, device.id))
      }

      return gone.length
    },

    forget,

    async stillWaiting(tx, message) {
      const [still] = await tx
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(
          and(
            eq(pushOutbox.id, message.id),
            eq(pushOutbox.status, 'pending'),
            eq(pushOutbox.attempts, message.attempts),
          ),
        )

      return still !== undefined
    },

    async claimDue(tx, now, only, limit = 50) {
      const clock = typeof now === 'function' ? now : () => now
      const isDue = (at: Date) =>
        and(
          eq(pushOutbox.status, 'pending'),
          gt(pushOutbox.expiresAt, at),
          // Messages just written are due whatever the clock of the database
          // put into `next_attempt_at`, which runs apart from this one, as
          // long as no pass claimed them meanwhile: the claim of one that
          // did is not taken from it.
          only
            ? and(inArray(pushOutbox.id, only as PushRow['id'][]), eq(pushOutbox.attempts, 0))
            : lte(pushOutbox.nextAttemptAt, at),
        )
      // Nothing due waits for nothing; else the write locks of the tenant
      // come before the rows, as with every logged change.
      const [anyDue] = await tx
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(isDue(clock()))
        .limit(1)

      if (anyDue === undefined) {
        return []
      }

      await holdTenantWrites(tx)

      // The time after the wait, for what is due and for the claim: one
      // counted from before it could have run out as it is written.
      const at = clock()
      const due = await tx
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(isDue(at))
        .orderBy(asc(pushOutbox.nextAttemptAt), asc(pushOutbox.createdAt))
        .limit(limit)
        .for('update', { skipLocked: true })

      if (due.length === 0) {
        return []
      }

      const claimed = await tx
        .update(pushOutbox)
        .set({
          attempts: sql`${pushOutbox.attempts} + 1`,
          nextAttemptAt: minutesAfter(at, pushClaimMinutes),
          updatedAt: at,
        })
        .where(
          inArray(
            pushOutbox.id,
            due.map((row) => row.id),
          ),
        )
        .returning()

      const devices = await tx
        .select()
        .from(pushSubscriptions)
        .where(
          inArray(
            pushSubscriptions.id,
            claimed.map((row) => row.subscriptionId),
          ),
        )
      const byId = new Map(devices.map((device) => [device.id, device]))

      return claimed.flatMap((message) => {
        const subscription = byId.get(message.subscriptionId)

        return subscription ? [{ message, subscription }] : []
      })
    },

    async giveUpLate(tx, now) {
      const isLate = and(eq(pushOutbox.status, 'pending'), lte(pushOutbox.expiresAt, now))
      // Nothing late waits for nothing, as with a claim.
      const [anyLate] = await tx
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(isLate)
        .limit(1)

      if (anyLate === undefined) {
        return 0
      }

      await holdTenantWrites(tx)
      const given = await tx
        .update(pushOutbox)
        .set({
          status: 'failed',
          lastError: 'Nicht rechtzeitig zugestellt, die Nachricht wäre zu spät gekommen.',
          updatedAt: now,
        })
        .where(isLate)
        .returning({ id: pushOutbox.id })

      return given.length
    },

    async markSent(tx, id, now) {
      await holdTenantWrites(tx)
      await tx
        .update(pushOutbox)
        .set({ status: 'sent', sentAt: now, lastError: null, updatedAt: now })
        .where(eq(pushOutbox.id, id))
    },

    async markFailed(tx, row, failure, now) {
      const index = Math.min(Math.max(row.attempts, 1), pushRetryMinutes.length) - 1
      const waited = failure.afterSeconds
        ? Math.max(failure.afterSeconds / 60, pushRetryMinutes[index] ?? 60)
        : (pushRetryMinutes[index] ?? 60)
      const next = minutesAfter(now, waited)
      // Not before it runs out, and not at all where the wait a push service
      // names reaches past any date (GHSA-v35c-q5rf-w293): such a date is
      // invalid and compares as neither before nor after.
      const givenUp =
        failure.permanent || row.attempts >= pushMaximumAttempts || !(next < row.expiresAt)

      await holdTenantWrites(tx)
      // Only for the attempt that failed: one claimed after it, once its
      // claim ran out, may have sent the message meanwhile.
      const marked = await tx
        .update(pushOutbox)
        .set({
          status: givenUp ? 'failed' : 'pending',
          lastError: failure.reason.slice(0, 1000),
          nextAttemptAt: givenUp ? now : next,
          updatedAt: now,
        })
        .where(
          and(
            eq(pushOutbox.id, row.id),
            eq(pushOutbox.status, 'pending'),
            eq(pushOutbox.attempts, row.attempts),
          ),
        )
        .returning({ id: pushOutbox.id })

      if (marked.length === 0) {
        return 'overtaken'
      }

      return givenUp ? 'failed' : 'retry'
    },
  }
}
