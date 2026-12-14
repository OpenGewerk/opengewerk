import type { IsoDate } from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, inArray } from 'drizzle-orm'

import { mailOutbox } from '../database/schema/index.js'
import { todayInGermany } from '../today.js'

function dayOf(at: Date): IsoDate {
  return todayInGermany(at)
}

/**
 * The day each document reached its customer, as far as OpenGewerk knows:
 * the first mail with it that went out.
 */
export async function firstSentOn(
  tx: TenantTransaction,
  documentIds: readonly string[],
): Promise<Map<string, IsoDate>> {
  const found = new Map<string, IsoDate>()

  if (documentIds.length === 0) {
    return found
  }

  const rows = await tx
    .select({ documentId: mailOutbox.documentId, sentAt: mailOutbox.sentAt })
    .from(mailOutbox)
    .where(
      and(
        inArray(mailOutbox.documentId, [...documentIds] as never[]),
        eq(mailOutbox.kind, 'document'),
        eq(mailOutbox.status, 'sent'),
      ),
    )

  for (const row of rows) {
    if (row.documentId === null || row.sentAt === null) {
      continue
    }

    const day = dayOf(row.sentAt)
    const before = found.get(row.documentId)

    if (before === undefined || day < before) {
      found.set(row.documentId, day)
    }
  }

  return found
}
