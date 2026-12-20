import type { MayAnswer } from '@opengewerk/platform-server'
import { and, inArray, sql } from 'drizzle-orm'

import { memberships, tenantRoles } from '../database/schema/index.js'
import type { DeadlineRow } from './engine.js'

export const incomingPaymentKind = 'incoming_invoice.payment'

/** Payment deadlines follow the rights of the roles the candidate currently holds. */
export const mayAnswerDeadline: MayAnswer<DeadlineRow> = async (tx, questions) => {
  const candidates = [
    ...new Set(
      questions.flatMap(({ deadline, userIds }) =>
        deadline.kind === incomingPaymentKind ? userIds : [],
      ),
    ),
  ]
  const readers =
    candidates.length === 0
      ? []
      : await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              inArray(memberships.userId, candidates),
              sql`exists (
                select 1 from ${tenantRoles}
                 where ${tenantRoles.tenantId} = ${memberships.tenantId}
                   and ${tenantRoles.key} = any(${memberships.roles})
                   and 'incoming_invoice.read' = any(${tenantRoles.rights})
              )`,
            ),
          )
  const allowed = new Set(readers.map(({ userId }) => userId))

  return questions.map(
    ({ deadline, userIds }) =>
      new Set(
        deadline.kind === incomingPaymentKind ? userIds.filter((id) => allowed.has(id)) : userIds,
      ),
  )
}
