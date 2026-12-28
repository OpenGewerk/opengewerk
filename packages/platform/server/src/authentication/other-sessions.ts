import { and, eq, gt, not, or } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { authSessions } from '../schema.js'
import { closeNoted, noteClosingOfRevoked } from './closings.js'
import { revokeCredentials, theSession } from './credentials.js'
import { holdAccount } from './hold-account.js'
import { longEnough, waitAtMost } from './wait-at-most.js'

/**
 * Ends every session of an account apart from the one named, as a new
 * password does, and closes what each of them had open in a tenant, as
 * cutting off one device does.
 *
 * For the moments the account gives up a factor: a passkey deleted, the
 * recovery codes renewed. A session is given its second factor when it is
 * written and does not say which passkey or which code gave it, so one
 * opened with the factor that is gone would otherwise keep that second
 * factor for as long as it is used, and every role that asks for one with
 * it.
 *
 * The rows go first, so that the sessions stop whatever happens next; the
 * stretches of work are closed after (`closeNoted`): a session that had run
 * out ends as run out, an access past its end with itself, and a close that
 * fails is left to the pass with its note. A log that is busy holds the answer
 * up for seconds and no longer. The count of the credentials goes up with them
 * (`credentials.ts`), so that a sign in with the factor that is gone, written a
 * moment later, is refused as well.
 */
export async function endOtherSessions(
  database: Database,
  userId: string,
  keep: string,
  reason: string,
): Promise<void> {
  const until = longEnough()
  const closing = await database.forInstance(
    async (tx) =>
      noteClosingOfRevoked(
        tx,
        userId,
        await revokeCredentials(tx, userId, theSession(keep)),
        reason,
      ),
    userId,
  )

  await waitAtMost(closeNoted(database, closing), until)
}

/**
 * Ends the sessions a factor may have opened that went at `gone` or before,
 * where whoever took it away stopped before they did, and says whether there
 * were any. What was signed in after `gone` stays. The session that took the
 * factor away stayed as well, and goes where a later one asks again: nothing on
 * it says that it was the one.
 *
 * The person waits until `until`, which whoever asked first has begun already.
 */
export async function endSessionsFromBefore(
  database: Database,
  userId: string,
  gone: Date,
  keep: string,
  reason: string,
  until = longEnough(),
): Promise<boolean> {
  const staying = or(theSession(keep), gt(authSessions.createdAt, gone))
  const ended = await database.forInstance(async (tx) => {
    // Before it looks: of two at once the second finds nothing left, and does
    // not break off a sign in under way by taking the credentials back again
    // (CodeRabbit on #1396).
    await holdAccount(tx, userId)

    const [left] = await tx
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(and(eq(authSessions.userId, userId), staying && not(staying)))
      .limit(1)

    if (left === undefined) {
      return null
    }

    const revoked = await revokeCredentials(tx, userId, staying)

    return { closing: await noteClosingOfRevoked(tx, userId, revoked, reason) }
  }, userId)

  if (ended === null) {
    return false
  }

  await waitAtMost(closeNoted(database, ended.closing), until)

  return true
}
