import { and, eq, isNull, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { holdToTimeLeft } from '../database/time-left.js'
import {
  authPasskeys,
  authSessions,
  authTwoFactors,
  authUsers,
  memberPasskeys,
  secondFactorChanges,
} from '../schema.js'
import { closeNoted, noteClosingOfRevoked } from './closings.js'
import { revokeCredentials } from './credentials.js'
import type { SecondFactorChange } from './notices.js'
import { tenantsIn, tenantsOf } from './passkeys.js'
import { longEnough, sayBusy, waitAtMost } from './wait-at-most.js'

/**
 * A second factor guards the second factor (N6 of the security audit).
 *
 * An account with a passkey and no app signs in with the password alone as
 * well, and such a session carries no second factor. From there it could set
 * up the app, confirm with the password alone, add a passkey after that
 * confirmation and delete the passkeys the account has: each a way for
 * whoever has the password to a session that leading roles and the area of
 * the instance accept, past the passkey that was the second factor. So on an
 * account that has a second factor, of either kind, setting one up, deleting a
 * passkey and confirming with the password ask a session that carries it.
 * Decided by Moritz on 29.10.2026.
 *
 * Whoever has lost the only one gets every second factor of the account taken
 * away, by whoever leads the tenant they work in (`resetSecondFactorOf`) or on
 * the command line of the server, and sets up a new one afterwards, as an
 * account that never had one does.
 */

/** The answer to a session without the second factor its account has. */
export const secondFactorSessionRequired =
  'Dieses Konto hat einen zweiten Faktor, und diese Anmeldung kam ohne ihn. Bitte abmelden ' +
  'und wieder anmelden, mit dem Code aus der App oder mit einem Passkey.'

/**
 * Whether the account has a second factor of either kind, the app or a
 * passkey. The key of the account is named with its table: drizzle leaves the
 * table off a column when a query reads one table only, and inside the
 * subquery a bare `id` would be the passkey's own.
 */
const setUp = sql<boolean>`(${authUsers.twoFactorEnabled} is true or exists (
  select 1 from auth_passkeys where auth_passkeys.user_id = auth_users.id))`

/** The reason each change is written into the log with, and which says what it was. */
const reasons: Readonly<Record<SecondFactorChange, string>> = {
  app: 'second-factor.app',
  reset: 'second-factor.reset',
}

/**
 * Whether the session lacks the second factor its account has. A session that
 * is not the account's, or is gone, lacks it as well.
 */
export async function lacksSecondFactor(
  database: Database,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const [row] = await database.forInstance(
    (tx) =>
      tx
        .select({ carries: authSessions.secondFactor, setUp })
        .from(authSessions)
        .innerJoin(authUsers, eq(authUsers.id, authSessions.userId))
        .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, userId)))
        .limit(1),
    userId,
  )

  return !row || (row.setUp && !row.carries)
}

/** Whether the account has a second factor of either kind. */
export async function hasSecondFactorSetUp(database: Database, userId: string): Promise<boolean> {
  return database.forInstance((tx) => isSetUp(tx, userId), userId)
}

async function isSetUp(tx: TenantTransaction, userId: string): Promise<boolean> {
  const [row] = await tx.select({ setUp }).from(authUsers).where(eq(authUsers.id, userId)).limit(1)

  return row?.setUp === true
}

/**
 * Writes a change its person made to the second factor into every tenant the
 * account works in, blocked or not: one transaction per tenant, as for a new
 * password. A tenant that fails stops the rest and throws.
 */
export async function recordSecondFactorChange(
  database: Database,
  userId: string,
  change: SecondFactorChange,
): Promise<void> {
  for (const tenantId of await tenantsOf(database, userId)) {
    await database.forTenant({ tenantId, userId, reason: reasons[change] }, (tx) =>
      tx.insert(secondFactorChanges).values({ tenantId, userId }),
    )
  }
}

/** Whose second factor is gone, for the message about it. */
export interface ResetAccount {
  readonly name: string
  readonly email: string
}

/**
 * Takes every second factor of an account away: the app with its recovery
 * codes, and every passkey, which every tenant then holds as removed. The
 * account is signed out on every device. The password stays; the account
 * signs in with it and sets up a new second factor where a role asks for one.
 *
 * All of it is one transaction (opengewerk#1377): the factors, the sessions,
 * the change in the log of every tenant the account works in and the passkeys
 * those had on record. Taken one after the other, a failure in between left
 * the rest undone for good: the sessions of a lost device stayed, or a tenant
 * went on holding a passkey that was gone, and asking again found no factor to
 * take away. A failure now leaves everything as it was, the log included, and
 * the same request again does all of it.
 *
 * Answers with who is to be told, by the name and the address the account had
 * when its factor went, and with null where there was nothing to take away.
 * The stretches of work of those sessions close after that (`closings.ts`).
 */
export async function removeSecondFactor(
  database: Database,
  userId: string,
  {
    actor = userId,
    stillAllowed,
    wait = waitAtMost,
  }: {
    /** Whoever does it, the account itself where left out. */
    readonly actor?: string
    /**
     * Throws where whoever does it may not any more. Asked once the tenants are
     * read that learn of it: one the account came to since they asked is either
     * not among them or seen here.
     */
    readonly stillAllowed?: (tx: TenantTransaction) => Promise<void>
    /**
     * How long the answer waits for the stretches: a person does so for seconds,
     * a command that ends with its answer until they are closed.
     */
    readonly wait?: (closing: Promise<void>, until: Date) => Promise<void>
  } = {},
): Promise<ResetAccount | null> {
  // For the stretches at the end. The logs below have a time of their own, from
  // when the account is held.
  const answered = longEnough()
  const revoked = await database
    .forInstanceAndTenant(
      reasons.reset,
      async ({ tx, enter }) => {
        // The account first of all, as whoever deletes a passkey takes it, and
        // the question under it: of two at once the second finds nothing left.
        // An address confirmed until then is the one to write to.
        const [account] = await tx
          .select({ name: authUsers.name, email: authUsers.email })
          .from(authUsers)
          .where(eq(authUsers.id, userId))
          .for('no key update')

        if (!account || !(await isSetUp(tx, userId))) {
          return null
        }

        // No session is kept: every device that was signed in may be the lost one.
        // One that is choosing a tenant is waited for, which gives up after
        // seconds, and without an end here: a lost device that chose without
        // pause would keep the reset away.
        const ended = await revokeCredentials(tx, userId)
        // In the name of whoever reset it (opengewerk#1048).
        const closing = await noteClosingOfRevoked(tx, userId, ended, reasons.reset, actor)

        await tx.delete(authTwoFactors).where(eq(authTwoFactors.userId, userId))
        await tx.delete(authPasskeys).where(eq(authPasskeys.userId, userId))
        await tx
          .update(authUsers)
          .set({ twoFactorEnabled: false, updatedAt: new Date() })
          .where(eq(authUsers.id, userId))

        // Asked once the account is held: a tenant it came to while this waited
        // has its passkeys on record as well. By their key and not by when the
        // person joined: each holds the lock of its log until the end, and two of
        // these at once take them in one order.
        const tenants = [...(await tenantsIn(tx, userId))].sort()

        await stillAllowed?.(tx)

        // The account and its sessions are held while this waits for the logs,
        // and a new password needs both: logs that are busy for minutes do not
        // keep somebody from shutting out who has the old one. For all of them
        // together, however many there are.
        const until = longEnough()

        for (const tenantId of tenants) {
          await enter(tenantId, actor)
          await holdToTimeLeft(tx, until)
          // The passkeys before the entry for the reset: whoever renames one holds
          // its row and then waits for the log, which the entry takes. Both at the
          // moment the credentials went and not when the transaction began: a
          // tenant it came to while this waited did not lose one before that.
          await tx
            .update(memberPasskeys)
            .set({ removedAt: ended.at, updatedAt: ended.at })
            .where(
              and(
                eq(memberPasskeys.tenantId, tenantId),
                eq(memberPasskeys.userId, userId),
                isNull(memberPasskeys.removedAt),
              ),
            )
          await holdToTimeLeft(tx, until)
          await tx.insert(secondFactorChanges).values({ tenantId, userId, changedAt: ended.at })
        }

        return { account, closing }
      },
      // Whoever resets it comes with each tenant; outside of them only the
      // account itself sees where it works.
      userId,
    )
    .catch(sayBusy)

  if (!revoked) {
    return null
  }

  // Done is done from here on, however busy the logs are.
  await wait(closeNoted(database, revoked.closing), answered)

  return revoked.account
}
