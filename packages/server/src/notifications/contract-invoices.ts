import type { TenantId } from '@opengewerk/domain'
import type { Database } from '@opengewerk/platform-server'
import { and, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm'

import { attachmentFor } from '../api/document-mail.controller.js'
import {
  customerDunning,
  customers,
  documents,
  mailOutbox,
  maintenanceContracts,
} from '../database/schema/index.js'
import { frozenContent } from '../documents/content.js'
import type { Notification } from './notify.js'

/** How far back an invoice issued by itself is still sent: a week of a mail server gone. */
const issuedWithinDays = 7

/**
 * The recurring invoices of maintenance contracts that were issued by
 * themselves (#295) and have no message yet: each goes to the customer's
 * address as if the office had pressed "Per E-Mail senden", without a sender
 * from the business. The attachment is the one the office would get, the
 * e-invoice where the customer is a business that needs it.
 *
 * An invoice whose customer has no address, or whose e-invoice the law
 * requires and which still lacks something, is not sent; the office sees it
 * among the documents and sends it once it can. Nor is one to a customer
 * deleted since (#1065).
 */
export async function contractInvoicesToSend(
  database: Database,
  tenantId: TenantId,
  now: Date,
): Promise<readonly Extract<Notification, { readonly kind: 'document' }>[]> {
  const since = new Date(now.getTime() - issuedWithinDays * 86_400_000)

  return database.forTenant({ tenantId, reason: 'notification' }, async (tx) => {
    const rows = await tx
      .select({ id: documents.id, email: customers.email, name: customers.name })
      .from(documents)
      .innerJoin(maintenanceContracts, eq(maintenanceContracts.id, documents.maintenanceContractId))
      .innerJoin(customers, eq(customers.id, documents.customerId))
      .where(
        and(
          eq(documents.kind, 'recurring_invoice'),
          eq(documents.status, 'issued'),
          isNull(documents.issuedBy),
          isNull(documents.deletedAt),
          eq(maintenanceContracts.issueByItself, true),
          isNotNull(customers.email),
          isNull(customers.deletedAt),
          gte(documents.issuedAt, since),
          sql`not exists (
            select 1 from ${mailOutbox}
             where ${mailOutbox.tenantId} = ${documents.tenantId}
               and ${mailOutbox.cause} = 'document:' || ${documents.id}::text || ':contract'
          )`,
        ),
      )

    const wanted: Extract<Notification, { readonly kind: 'document' }>[] = []

    for (const row of rows) {
      const content = await frozenContent(tx, row.id)

      if (content === null || row.email === null) {
        continue
      }

      try {
        wanted.push({
          kind: 'document',
          documentId: row.id,
          request: 'contract',
          to: { address: row.email, name: row.name },
          attachment: await attachmentFor(tx, content),
          requestedBy: null,
        })
      } catch {
        // The e-invoice the law requires lacks something: not sent by itself.
      }
    }

    return wanted
  })
}

/**
 * The reminders the Mahnwesen wrote and issued by themselves (#328) and that
 * have no message yet: each goes to the customer's address as the recurring
 * invoice of a contract does, with its PDF. One whose customer has no address,
 * or was deleted since, waits among the documents for the office.
 */
export async function remindersToSend(
  database: Database,
  tenantId: TenantId,
  now: Date,
): Promise<readonly Extract<Notification, { readonly kind: 'document' }>[]> {
  const since = new Date(now.getTime() - issuedWithinDays * 86_400_000)

  return database.forTenant({ tenantId, reason: 'notification' }, async (tx) => {
    const rows = await tx
      .select({ id: documents.id, email: customers.email, name: customers.name })
      .from(documents)
      .innerJoin(customers, eq(customers.id, documents.customerId))
      // Only while the customer is still dunned by itself: one taken back
      // into the office's hands since gets his reminders from the office.
      .innerJoin(
        customerDunning,
        and(
          eq(customerDunning.customerId, documents.customerId),
          eq(customerDunning.mode, 'automatic'),
        ),
      )
      .where(
        and(
          eq(documents.kind, 'dunning_notice'),
          eq(documents.status, 'issued'),
          isNull(documents.issuedBy),
          isNull(documents.deletedAt),
          isNotNull(customers.email),
          isNull(customers.deletedAt),
          gte(documents.issuedAt, since),
          // Nor one the office sent by hand meanwhile, or that waits to go;
          // one whose mail failed may go again.
          sql`not exists (
            select 1 from ${mailOutbox}
             where ${mailOutbox.tenantId} = ${documents.tenantId}
               and (${mailOutbox.cause} = 'document:' || ${documents.id}::text || ':dunning'
                    or (${mailOutbox.documentId} = ${documents.id} and ${mailOutbox.status} <> 'failed'))
          )`,
        ),
      )

    const wanted: Extract<Notification, { readonly kind: 'document' }>[] = []

    for (const row of rows) {
      const content = await frozenContent(tx, row.id)

      if (content === null || row.email === null) {
        continue
      }

      try {
        wanted.push({
          kind: 'document',
          documentId: row.id,
          request: 'dunning',
          to: { address: row.email, name: row.name },
          attachment: await attachmentFor(tx, content),
          requestedBy: null,
        })
      } catch {
        // Its attachment cannot be made: the office sends it once it can.
      }
    }

    return wanted
  })
}
