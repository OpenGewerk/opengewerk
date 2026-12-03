import { and, asc, eq, inArray, lte, ne, sql } from 'drizzle-orm'

import type { TenantTransaction } from '../database/database.js'
import { holdTenantWrites } from '../database/write-order.js'
import type { MailOutboxTable, OutboxMessage } from '../database/schema/mail-outbox.js'
import type { MailDeliveryError } from './transport.js'

/**
 * How long a message waits after each failed attempt, in minutes.
 *
 * Quick at first, because most failures are a server restarting, then
 * patient: from the fifth attempt on every three hours. Twenty attempts cover
 * about 46 hours, not quite two days and so not a whole weekend with the
 * mail server down.
 */
export const retryMinutes: readonly number[] = [1, 5, 15, 60, 180]

/** After this many attempts a message is given up on. It stays, as `failed`. */
export const maximumAttempts = 20

/**
 * How long a claimed message is left alone before it counts as not sent.
 *
 * A message is claimed in one short transaction and sent in another that
 * holds its one row against a deletion while the mail server takes its time
 * (`holdWaiting`). Should the process die in between, the claim runs out and
 * the message goes out on the next pass. It may then arrive twice, which
 * beats never.
 */
export const claimMinutes = 10

function minutesAfter(now: Date, minutes: number): Date {
  return new Date(now.getTime() + minutes * 60_000)
}

/** The wait before the next attempt, after this many attempts so far. */
export function retryDelay(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), retryMinutes.length) - 1

  return retryMinutes[index] ?? 180
}

/** The messages of the outbox of one application, claimed, marked and given up on. */
export interface MailOutboxStore<Message extends OutboxMessage = OutboxMessage> {
  /**
   * Takes the messages that are due and marks them as being sent.
   *
   * The write locks of the tenant come first (`holdTenantWrites`), as with
   * every logged change: a deletion holds them while it empties the outbox,
   * and a pass that locked a row of it before would wait for them with the
   * deletion waiting for the row (opengewerk#1172). Two passes that claim at
   * once therefore wait for each other, and the second finds nothing due
   * once the first has claimed. Nothing due takes no lock at all.
   *
   * `skip locked` lets a pass go past a row that is being sent: it is held
   * (`holdWaiting`) until it is out, and a pass does not wait for that.
   *
   * `now` may be a clock, asked again once the locks are held: a long change
   * of the tenant can hold them a while, and a claim counted from before the
   * wait could have run out by the time it is written, so that the next pass
   * takes the message again the moment this one commits.
   */
  claimDue(
    tx: TenantTransaction,
    now: Date | (() => Date),
    limit?: number,
  ): Promise<readonly Message[]>
  /**
   * Holds a claimed message to the end of the transaction, if it still waits
   * as it was claimed, and says whether it does.
   *
   * The message is sent in that transaction. A deletion that empties it
   * meanwhile waits until it is out, unless the connection to the database
   * ends while it is sent and lets the row go; one that emptied it after the
   * claim leaves nothing to send (GHSA-rwx6-q8x4-7q47).
   *
   * As it was claimed means its attempt and the time its claim set for the
   * next one. An application moves that time, if only by a microsecond, when
   * something the message rests on changed after the pass asked about it:
   * such a message is not held, and the pass that claims it once the claim
   * runs out asks again (GHSA-p46h-gvvf-m75x).
   */
  holdWaiting(
    tx: TenantTransaction,
    message: Pick<Message, 'id' | 'attempts' | 'nextAttemptAt'>,
  ): Promise<boolean>
  /**
   * The message went out. A deletion that emptied it meanwhile stays as the
   * deletion left it; anything else that gave it up while it went, the mail
   * server removed for one, gives way to what happened (GHSA-rwx6-q8x4-7q47).
   * Only for the attempt that sent it: one claimed after it, once its claim
   * ran out, made a link of its own for an invitation and sends again, so
   * that the link that works arrives, if twice.
   *
   * Like the claim and every mark below, it takes the write locks of the
   * tenant before the row, so that it never holds the row a deletion wants
   * while waiting for the locks the deletion holds (opengewerk#1172).
   */
  markSent(
    tx: TenantTransaction,
    message: Pick<Message, 'id' | 'attempts'>,
    now: Date,
  ): Promise<void>
  /**
   * The message did not go out this time.
   *
   * It waits and is tried again, unless the answer was one that will not
   * change or it has been tried often enough. Either way the row stays, with
   * what went wrong, so that a message nobody received is a message somebody
   * can find. `overtaken` when the row is no longer this attempt's: a
   * deletion gave it up, another pass claimed it again once its claim ran
   * out, or the application moved its next attempt to have it asked again
   * (`holdWaiting`). Nothing is written then, and the pass counts and says
   * nothing.
   */
  markFailed(
    tx: TenantTransaction,
    row: Pick<Message, 'id' | 'attempts' | 'nextAttemptAt'>,
    failure: MailDeliveryError,
    now: Date,
  ): Promise<'retry' | 'failed' | 'overtaken'>
  /**
   * Gives up on every message of this tenant that is still waiting, with the
   * reason. For a tenant that removed its mail server: what was waiting would
   * otherwise go out whenever a server is set up again, weeks later perhaps,
   * about things long done.
   */
  giveUpPending(tx: TenantTransaction, reason: string, now: Date): Promise<void>
}

/**
 * The store over the outbox an application made with `mailOutboxSchema`.
 *
 * Only the columns every outbox has are touched, so the statements are the
 * same whatever the kinds are called and whatever the application keeps
 * beside them; a claimed message comes back whole, with those columns too.
 */
export function mailOutboxStore<Message extends OutboxMessage>(table: {
  readonly $inferSelect: Message
}): MailOutboxStore<Message> {
  const outbox = table as unknown as MailOutboxTable

  return {
    async claimDue(tx, now, limit = 20) {
      const clock = typeof now === 'function' ? now : () => now
      const isDue = (at: Date) => and(eq(outbox.status, 'pending'), lte(outbox.nextAttemptAt, at))
      // Nothing due waits for nothing: the locks below wait for every logged
      // change of the tenant, a long one too.
      const [anyDue] = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(isDue(clock()))
        .limit(1)

      if (anyDue === undefined) {
        return []
      }

      await holdTenantWrites(tx)

      // The time after the wait, for what is due and for the claim.
      const at = clock()
      const due = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(isDue(at))
        .orderBy(asc(outbox.nextAttemptAt), asc(outbox.createdAt))
        .limit(limit)
        .for('update', { skipLocked: true })

      if (due.length === 0) {
        return []
      }

      const claimed = await tx
        .update(outbox)
        .set({
          attempts: sql`${outbox.attempts} + 1`,
          nextAttemptAt: minutesAfter(at, claimMinutes),
          updatedAt: at,
        })
        .where(
          inArray(
            outbox.id,
            due.map((row) => row.id),
          ),
        )
        .returning()

      return claimed as unknown as readonly Message[]
    },

    async holdWaiting(tx, message) {
      const [held] = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(
            eq(outbox.id, message.id),
            eq(outbox.status, 'pending'),
            eq(outbox.attempts, message.attempts),
            eq(outbox.nextAttemptAt, message.nextAttemptAt),
          ),
        )
        .for('share')

      return held !== undefined
    },

    async markSent(tx, message, now) {
      await holdTenantWrites(tx)
      await tx
        .update(outbox)
        .set({ status: 'sent', sentAt: now, lastError: null, updatedAt: now })
        // A deletion empties the address; nothing else does. An attempt
        // claimed after this one keeps the row: it sends what it made.
        .where(
          and(
            eq(outbox.id, message.id),
            ne(outbox.recipientAddress, ''),
            eq(outbox.attempts, message.attempts),
          ),
        )
    },

    async markFailed(tx, row, failure, now) {
      const givenUp = failure.permanent || row.attempts >= maximumAttempts
      const reason = [failure.code, failure.message].filter(Boolean).join(': ').slice(0, 1000)

      await holdTenantWrites(tx)
      const written = await tx
        .update(outbox)
        .set({
          status: givenUp ? 'failed' : 'pending',
          lastError: reason,
          nextAttemptAt: givenUp ? now : minutesAfter(now, retryDelay(row.attempts)),
          updatedAt: now,
        })
        // A deletion that gave the message up meanwhile stays, and so does an
        // attempt claimed after this one once its claim ran out: a failure
        // that comes late is only that of its own attempt. One moved to be
        // asked again waits for that, and its next claim, as it is.
        .where(
          and(
            eq(outbox.id, row.id),
            eq(outbox.status, 'pending'),
            eq(outbox.attempts, row.attempts),
            eq(outbox.nextAttemptAt, row.nextAttemptAt),
          ),
        )
        .returning({ id: outbox.id })

      if (written.length === 0) {
        return 'overtaken'
      }

      return givenUp ? 'failed' : 'retry'
    },

    async giveUpPending(tx, reason, now) {
      await holdTenantWrites(tx)
      await tx
        .update(outbox)
        .set({ status: 'failed', lastError: reason, nextAttemptAt: now, updatedAt: now })
        .where(eq(outbox.status, 'pending'))
    },
  }
}
