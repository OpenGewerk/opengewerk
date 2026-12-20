import { erasureKinds, erasureKindWords, isAllowed, type Permission } from '@opengewerk/domain'
import type { MayAnswer } from '@opengewerk/platform-server'
import { memberships, tenantRoles } from '@opengewerk/platform-server/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'

import type { DeadlineRow } from './engine.js'

/** The deadline of an invoice a business has to pay. */
export const incomingPaymentKind = 'incoming_invoice.payment'

/**
 * The right a deadline asks for beyond reading deadlines, by kind. A deadline
 * of the deletion concept says what falls due to whoever may read its kind and
 * to nobody else (#846): a sickness due is a health datum, and the file and
 * the years of a person are for whoever reads the files.
 */
export const rightOfKind: ReadonlyMap<string, Permission> = new Map([
  ...erasureKinds.map(
    (kind) => [erasureKindWords[kind].deadline, erasureKindWords[kind].read] as const,
  ),
  // A request for access is for whoever may give access (#318).
  ['privacy.access_request', 'privacy.access'],
  // A request for deletion is for whoever records the requests (GHSA-pp52-55hm-2pv7).
  ['privacy.erasure_request', 'customer.write'],
  // Whether an invoice is paid is for whoever may read payments (#327).
  ['invoice.overdue', 'payment.read'],
  // What the business owes is for whoever may read the invoices it gets (#338).
  [incomingPaymentKind, 'incoming_invoice.read'],
])

/**
 * Who of the people named may answer for a deadline (#338): its reminder makes
 * a task or a mail that names what the deadline is about, the supplier and the
 * number of an invoice for one, and a task reaches the device of whoever it is
 * for, so it goes to nobody who may not read that. Handed on by hand, or left
 * with somebody whose role changed, the exchange holds a task of a payment back.
 */
export const mayAnswer: MayAnswer<DeadlineRow> = async (tx, asked) => {
  const people = [
    ...new Set(
      asked.flatMap(({ deadline, userIds }) => (rightOfKind.has(deadline.kind) ? userIds : [])),
    ),
  ]
  const rights = new Map<string, readonly Permission[]>()

  if (people.length > 0) {
    const rows = await tx
      .select({ userId: memberships.userId, rights: tenantRoles.rights })
      .from(memberships)
      .innerJoin(
        tenantRoles,
        and(
          eq(tenantRoles.tenantId, memberships.tenantId),
          sql`${tenantRoles.key} = any(${memberships.roles})`,
        ),
      )
      .where(inArray(memberships.userId, people))

    for (const row of rows) {
      rights.set(row.userId, [...(rights.get(row.userId) ?? []), ...(row.rights as Permission[])])
    }
  }

  return asked.map(({ deadline, userIds }) => {
    const right = rightOfKind.get(deadline.kind)

    return new Set(
      right === undefined
        ? userIds
        : userIds.filter((userId) => isAllowed({ rights: rights.get(userId) ?? [] }, right)),
    )
  })
}
