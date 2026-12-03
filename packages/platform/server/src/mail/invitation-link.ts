import { invitationPath } from '@opengewerk/platform-domain'
import { and, eq, sql } from 'drizzle-orm'

import { stillOpen } from '../authentication/administration.js'
import { mintToken } from '../authentication/invitation.js'
import type { Database, TenantTransaction } from '../database/database.js'
import type { OutboxMessage } from '../database/schema/mail-outbox.js'
import { invitations } from '../database/schema/memberships.js'
import { holdTenantWrites } from '../database/write-order.js'
import { MailDeliveryError } from './transport.js'

/**
 * Where the link stands in the text of a message about an invitation, written
 * by the application into its text and replaced by the job as the message
 * goes out. The row never holds a working link.
 */
export const invitationLinkPlaceholder = '{{link}}'

/**
 * Where the link of an invitation comes from, made as its message goes out.
 * `hold`, when given, has to hold the message for the link to be made: the
 * job hands in that it still waits as this attempt claimed it.
 */
export type InvitationLinkSource = (
  message: Pick<OutboxMessage, 'tenantId' | 'invitationId'>,
  hold?: (tx: TenantTransaction) => Promise<boolean>,
) => Promise<string>

/**
 * The link of an invitation, made at the moment its message goes out.
 *
 * A new token each time: its hash replaces the one the invitation carried,
 * and the token itself goes into the message and nowhere else. Should a
 * message go out and the job fail before it could say so, the next attempt
 * makes another token, and only the newest link works. The person then has
 * two mails and one working link, which is the price of never having a
 * working link in the database. An attempt overtaken by a later one, after
 * its claim ran out, makes none: the token is replaced only while `hold`
 * finds the message as the attempt claimed it, and the attempt that sends
 * the message made its own. The invitation first, as every other writer of
 * it locks it before its first logged change: calling it back, inviting the
 * address again, taking it up. Then the write locks of the tenant, which a
 * claim takes as well, so that none comes between the question and the
 * write, which would leave the token to the attempt it overtook; and they
 * come before every lock on the outbox, since the token is a logged change.
 *
 * An invitation that is no longer open, called back, used or run out, gives
 * no link, and the message is given up on with the reason.
 */
export function invitationLinks(database: Database, origin: string): InvitationLinkSource {
  return async (message, hold) => {
    if (message.invitationId === null) {
      throw new MailDeliveryError('Der Nachricht fehlt die Einladung.', 'EINVITATION', null)
    }

    const invitationId = message.invitationId
    const { token, hash } = mintToken()

    const updated = await database.forTenant(
      { tenantId: message.tenantId, reason: 'mail' },
      async (tx) => {
        if (hold) {
          await tx
            .select({ id: invitations.id })
            .from(invitations)
            .where(eq(invitations.id, invitationId))
            .for('no key update')
          await holdTenantWrites(tx)

          if (!(await hold(tx))) {
            return null
          }
        }

        return (
          tx
            .update(invitations)
            .set({ tokenHash: hash, updatedAt: new Date() })
            // Open as of now, after the waits for the locks, not as of the
            // start of the transaction.
            .where(and(eq(invitations.id, invitationId), stillOpen(sql`clock_timestamp()`)))
            .returning({ id: invitations.id })
        )
      },
    )

    if (updated === null) {
      throw new MailDeliveryError(
        'Die Nachricht wartet nicht mehr auf diesen Versuch.',
        'EOVERTAKEN',
        null,
      )
    }

    if (updated.length === 0) {
      throw new MailDeliveryError(
        'Die Einladung ist nicht mehr offen: zurückgezogen, schon benutzt oder abgelaufen.',
        'EINVITATION',
        null,
      )
    }

    return `${origin}${invitationPath}/${token}`
  }
}
