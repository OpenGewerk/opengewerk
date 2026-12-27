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

/** How better-auth keeps the links to a new password, for its `storeIdentifier`. */
export const keptResetLinks = {
  [plainPrefix]: {
    hash: (identifier: string) =>
      Promise.resolve(`${keptPrefix}${hashToken(identifier.slice(plainPrefix.length))}`),
  },
}

/** What the open links to a new password are called, those from before the hash included. */
export const openPasswordResets = 'reset-password%'
