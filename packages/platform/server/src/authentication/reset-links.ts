import { and, eq } from 'drizzle-orm'

import type { Database } from '../database/database.js'
import { authUsers, authVerifications } from '../schema.js'
import { holdAccount } from './hold-account.js'
import { hashToken } from './invitation.js'

/**
 * The open links to a new password, as better-auth keeps them (#1415).
 *
 * better-auth names one by this prefix and the value of the link. What is kept
 * is the hash of the value, as with an invitation.
 *
 * The prefix has to change with it: better-auth looks a value up a second time
 * by its plain name, for the links from before the setting, and the two must
 * not be taken for each other.
 */
const plainPrefix = 'reset-password:'
const keptPrefix = 'reset-password-hash:'

const keptAs = (token: string) => `${keptPrefix}${hashToken(token)}`

/** How better-auth keeps the links to a new password, for its `storeIdentifier`. */
export const keptResetLinks = {
  [plainPrefix]: {
    hash: (identifier: string) => Promise.resolve(keptAs(identifier.slice(plainPrefix.length))),
  },
}

/** What the open links to a new password are called, those from before the hash included. */
export const openPasswordResets = 'reset-password%'

/**
 * Whether a link just written may go to the address it was asked for. Where
 * the account has another one by now, the link goes and the answer is no.
 *
 * better-auth reads the account first and writes the link after, and a new
 * address confirmed in between ends only the links it sees. Asked with the
 * account held, once the link is written: either the new address stands
 * already, or whoever confirms it comes after and finds the link.
 */
export function mayGoTo(
  database: Database,
  account: { readonly id: string; readonly email: string },
  token: string,
): Promise<boolean> {
  return database.forInstance(async (tx) => {
    await holdAccount(tx, account.id)

    const [now] = await tx
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, account.id))

    if (now?.email === account.email) {
      return true
    }

    await tx
      .delete(authVerifications)
      .where(
        and(
          eq(authVerifications.value, account.id),
          eq(authVerifications.identifier, keptAs(token)),
        ),
      )

    return false
  }, account.id)
}
