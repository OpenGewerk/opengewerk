import { type BilledAmount, currentContent } from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, isNull, ne, or } from 'drizzle-orm'

import {
  documents,
  documentSnapshots,
  paymentAllocations,
  payments,
} from '../database/schema/index.js'

/** What an invoice still asks for at a rate, net, tax and gross. */
export interface LeftAtRate {
  readonly net: number
  readonly tax: number
  readonly gross: number
}

/**
 * What an invoice still asks for (#330): what it billed, less the
 * Rechnungskorrekturen issued on it, each as it was frozen, and less the cash
 * discount granted on it (#329), which no release gives back. In all and at
 * each rate. A correction takes back no more than this when it is issued, and
 * reckons its tax against it (#1250). `except` leaves one correction out, the
 * one being reckoned. `withDiscount: false` leaves the cash discount out: it
 * is a payment, and the draft of a correction, which anyone who writes
 * documents may make and print, says nothing about payments (#1251).
 */
export async function leftOfInvoice(
  tx: TenantTransaction,
  invoiceId: string,
  except?: string,
  { withDiscount = true }: { readonly withDiscount?: boolean } = {},
): Promise<{
  readonly asked: number
  readonly discount: number
  readonly byRate: ReadonlyMap<string, LeftAtRate>
}> {
  const frozen = await tx
    .select({ content: documentSnapshots.content })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(
      and(
        or(
          eq(documents.id, invoiceId as never),
          and(
            eq(documents.predecessorDocumentId, invoiceId as never),
            eq(documents.kind, 'credit_note'),
            eq(documents.status, 'issued'),
            ...(except === undefined ? [] : [ne(documents.id, except as never)]),
          ),
        ),
        isNull(documents.deletedAt),
      ),
    )
  const grantedRows = !withDiscount
    ? []
    : await tx
        .select({
          cents: paymentAllocations.discountCents,
          split: paymentAllocations.discountSplit,
        })
        .from(paymentAllocations)
        .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
        .where(
          and(
            eq(paymentAllocations.documentId, invoiceId as never),
            eq(paymentAllocations.kind, 'invoice'),
            isNull(payments.reversedAt),
          ),
        )
  const byRate = new Map<string, LeftAtRate>()
  const add = (
    entry: { rate: string; netCents: number; taxCents: number; grossCents: number },
    sign: number,
  ) => {
    const there = byRate.get(entry.rate) ?? { net: 0, tax: 0, gross: 0 }

    byRate.set(entry.rate, {
      net: there.net + sign * entry.netCents,
      tax: there.tax + sign * entry.taxCents,
      gross: there.gross + sign * entry.grossCents,
    })
  }

  for (const row of frozen) {
    for (const entry of currentContent(row.content).billed.byRate) {
      add(entry, 1)
    }
  }

  // Less, at each rate, the part of a cash discount granted at it.
  for (const row of grantedRows) {
    for (const entry of (row.split as BilledAmount | null)?.byRate ?? []) {
      add(entry, -1)
    }
  }

  return {
    asked: frozen.reduce((sum, row) => sum + currentContent(row.content).billed.grossCents, 0),
    discount: grantedRows.reduce((sum, row) => sum + row.cents, 0),
    byRate,
  }
}
