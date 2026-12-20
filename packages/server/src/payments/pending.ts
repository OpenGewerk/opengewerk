import { type IsoDate, receivesPayments, type TenantId } from '@opengewerk/domain'
import { type Database, everyTenant, type TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, isNull, gte, lte } from 'drizzle-orm'

import { documents, paymentAllocations, payments } from '../database/schema/index.js'
import { bookPendingPayments, completeOldSplits } from './payments.js'

const reason = 'payment.pending'

/**
 * Books the payments recorded before #327 in every business, once, at the
 * start of the server (migration 0167), and completes those that stay outside
 * the journal. Each business and each of the two in a transaction of its own,
 * so that one that fails keeps the others from nothing; it is tried again at
 * the next start. Returns the businesses with what each booked.
 */
export async function bookPendingPaymentsEverywhere(
  database: Database,
  failed: (tenantId: TenantId, error: unknown) => void = (tenantId, error) => {
    console.error(`Die Zahlungen des Betriebs ${tenantId} ließen sich nicht nachbuchen.`, error)
  },
): Promise<ReadonlyMap<TenantId, number>> {
  const booked = new Map<TenantId, number>()
  const tried = async (tenantId: TenantId, work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      // Said and passed over: what comes after goes on, this is tried again at
      // the next start.
      failed(tenantId, error)
    }
  }

  for (const tenantId of await everyTenant(database)) {
    await tried(tenantId, () => database.forTenant({ tenantId, reason }, completeOldSplits))
    await tried(tenantId, async () => {
      const count = await database.forTenant({ tenantId, reason }, (tx) =>
        bookPendingPayments(tx, tenantId),
      )

      if (count > 0) {
        booked.set(tenantId, count)
      }
    })
  }

  return booked
}

/**
 * Whether a payment from before the journal, received until a day (and from
 * one, where given), is not
 * booked yet (`bookPendingPayments`): what is read off the journal may miss
 * it. The start of the server tries again each time, and one that keeps failing
 * says why in the log of the server.
 */
export async function paymentsPending(
  tx: TenantTransaction,
  until: IsoDate,
  from?: IsoDate,
): Promise<boolean> {
  const [waiting] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.journal, 'pending'),
        isNull(payments.reversedAt),
        lte(payments.receivedOn, until),
        from === undefined ? undefined : gte(payments.receivedOn, from),
      ),
    )
    .limit(1)

  return waiting !== undefined
}

/**
 * Whether a payment from before the chart, received until a day, has an
 * allocation without the part of its invoice it pays (`completeOldSplits`):
 * the statement of income counts receipts by that part. Only an issued
 * invoice that takes payments gets one; to another the start never gives it,
 * and nothing is missing that would come.
 */
export async function splitsPending(
  tx: TenantTransaction,
  until: IsoDate,
  from?: IsoDate,
): Promise<boolean> {
  // The kinds there are, not the rows: a limit would keep one that counts out.
  const rows = await tx
    .selectDistinct({ kind: documents.kind })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .where(
      and(
        eq(payments.journal, 'outside'),
        isNull(payments.reversedAt),
        lte(payments.receivedOn, until),
        from === undefined ? undefined : gte(payments.receivedOn, from),
        eq(paymentAllocations.kind, 'invoice'),
        isNull(paymentAllocations.split),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )

  return rows.some(({ kind }) => receivesPayments(kind))
}
