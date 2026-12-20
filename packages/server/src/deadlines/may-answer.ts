import { erasureKinds, erasureKindWords, isAllowed, type Permission } from '@opengewerk/domain'
import type { MayAnswer, TenantTransaction } from '@opengewerk/platform-server'
import { memberships, tenantRoles } from '@opengewerk/platform-server/schema'
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm'

import { deadlines, tasks } from '../database/schema/index.js'
import type { DeadlineRow } from './engine.js'
import { deadlineKinds } from './registry.js'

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

/** The kinds of deadlines somebody with these rights sees nothing of. */
export function kindsHiddenFrom(identity: { readonly rights: readonly Permission[] }): string[] {
  return [...rightOfKind].filter(([, right]) => !isAllowed(identity, right)).map(([kind]) => kind)
}

/**
 * The tasks these kinds of deadlines made, as a condition on `tasks`: a task
 * names what its deadline is about, so it is hidden from whom the deadline is.
 * One whose deadline moved on hangs on none, and is known by its title and
 * that nobody wrote it.
 */
export function tasksOfKinds(kinds: readonly string[]): SQL {
  const titles = kinds.flatMap((key) => {
    const [before = ''] = (deadlineKinds.kind(key)?.taskTitle ?? '').split('{')

    return before === '' ? [] : [sql`starts_with(${tasks.title}, ${before})`]
  })

  return sql`(exists (
    select 1 from ${deadlines}
     where ${deadlines.taskId} = ${tasks.id} and ${inArray(deadlines.kind, [...kinds])}
  ) or (${tasks.createdBy} is null and (${or(...titles) ?? sql`false`})))`
}

/** The rights of people of this business, by their roles. */
export async function rightsOf(
  tx: TenantTransaction,
  people: readonly string[],
): Promise<ReadonlyMap<string, readonly Permission[]>> {
  const rights = new Map<string, readonly Permission[]>()
  const rows =
    people.length === 0
      ? []
      : await tx
          .select({ userId: memberships.userId, rights: tenantRoles.rights })
          .from(memberships)
          .innerJoin(
            tenantRoles,
            and(
              eq(tenantRoles.tenantId, memberships.tenantId),
              sql`${tenantRoles.key} = any(${memberships.roles})`,
            ),
          )
          .where(inArray(memberships.userId, [...people]))

  for (const row of rows) {
    rights.set(row.userId, [...(rights.get(row.userId) ?? []), ...(row.rights as Permission[])])
  }

  return rights
}

/**
 * Who of the people named may answer for a deadline (#338): its reminder makes
 * a task or a mail that names what the deadline is about, the supplier and the
 * number of an invoice for one, and a task reaches the device of whoever it is
 * for, so it goes to nobody who may not read that. A task handed on by hand,
 * or left with somebody whose role changed, is held back by `tasksOfKinds`.
 */
export const mayAnswer: MayAnswer<DeadlineRow> = async (tx, asked) => {
  const rights = await rightsOf(tx, [
    ...new Set(
      asked.flatMap(({ deadline, userIds }) => (rightOfKind.has(deadline.kind) ? userIds : [])),
    ),
  ])

  return asked.map(({ deadline, userIds }) => {
    const right = rightOfKind.get(deadline.kind)

    return new Set(
      right === undefined
        ? userIds
        : userIds.filter((userId) => isAllowed({ rights: rights.get(userId) ?? [] }, right)),
    )
  })
}
