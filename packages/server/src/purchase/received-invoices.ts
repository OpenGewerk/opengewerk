import {
  invoiceFindings,
  type InvoiceFinding,
  numberKeyOf,
  sellerKeyOf,
} from '@opengewerk/domain/received-invoice'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import type { TenantId } from '@opengewerk/domain'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'

import { incomingInvoices } from '../database/schema/incoming-invoices.js'
import { receivedInvoices } from '../database/schema/received-invoices.js'
import { type ReadFile, schemaFindings } from './receive-invoice.js'

type Row = typeof receivedInvoices.$inferSelect

/** A received invoice as the list shows it. */
export interface ReceivedInvoiceRow {
  readonly id: string
  readonly fileName: string
  readonly container: Row['container']
  readonly syntax: Row['syntax']
  readonly type: string | null
  readonly number: string | null
  readonly sellerName: string | null
  readonly issuedOn: string | null
  readonly dueOn: string | null
  readonly currency: string | null
  readonly grossCents: number | null
  readonly payableCents: number | null
  /** How many things the rules found; what they are, the invoice itself says. */
  readonly findingCount: number
  readonly receivedAt: Date
  /** The account that took it in; the screen knows its name. */
  readonly createdBy: string | null
}

/** One other invoice of the same seller with the same number. */
export interface SameNumber {
  readonly id: string
  readonly issuedOn: string | null
  readonly grossCents: number | null
  readonly currency: string | null
  readonly receivedAt: Date
}

const listed = {
  id: receivedInvoices.id,
  fileName: receivedInvoices.fileName,
  container: receivedInvoices.container,
  syntax: receivedInvoices.syntax,
  type: receivedInvoices.type,
  number: receivedInvoices.number,
  sellerName: receivedInvoices.sellerName,
  issuedOn: receivedInvoices.issuedOn,
  dueOn: receivedInvoices.dueOn,
  currency: receivedInvoices.currency,
  grossCents: receivedInvoices.grossCents,
  payableCents: receivedInvoices.payableCents,
  // The last of a cut list stands for the ones it counts.
  findingCount: sql<number>`jsonb_array_length(${receivedInvoices.findings})
    + coalesce((${receivedInvoices.findings} -> -1 ->> 'more')::int - 1, 0)`,
  receivedAt: receivedInvoices.receivedAt,
  createdBy: receivedInvoices.createdBy,
} as const

/** How many invoices a page of the list holds. */
export const receivedInvoicesPerPage = 50

/** A value for a column, shortened where a file writes more than anybody reads. */
const within = (text: string | null, most: number): string | null =>
  text === null ? null : [...text].slice(0, most).join('')

/**
 * Takes an invoice in. The same file a second time finds the first, which says
 * so; the unique key over the file makes that hold for two uploads at once.
 */
export async function keepReceivedInvoice(
  tx: TenantTransaction,
  tenantId: TenantId,
  file: { readonly sha256: string; readonly name: string },
  read: ReadFile,
): Promise<{ readonly id: string; readonly already: boolean }> {
  const { invoice } = read
  const [written] = await tx
    .insert(receivedInvoices)
    .values({
      tenantId,
      fileSha256: file.sha256,
      fileName: file.name,
      container: read.container,
      syntax: invoice.syntax,
      type: within(invoice.type, 20),
      number: within(invoice.number, 200),
      numberKey: within(numberKeyOf(invoice.number), 200),
      sellerName: within(invoice.seller.name, 300),
      sellerKey: within(sellerKeyOf(invoice.seller), 300),
      issuedOn: invoice.issuedOn,
      dueOn: invoice.dueOn,
      currency: within(invoice.currency, 20),
      grossCents: invoice.totals.grossCents,
      payableCents: invoice.totals.payableCents,
      findings: findingsToKeep([
        ...schemaFindings(read.xml, invoice.specification),
        ...invoiceFindings(invoice),
      ]),
    })
    .onConflictDoNothing({ target: [receivedInvoices.tenantId, receivedInvoices.fileSha256] })
    .returning({ id: receivedInvoices.id })

  if (written) {
    return { id: written.id, already: false }
  }

  const [there] = await tx
    .select({ id: receivedInvoices.id })
    .from(receivedInvoices)
    .where(eq(receivedInvoices.fileSha256, file.sha256))

  if (!there) {
    throw new Error(`The invoice ${file.sha256} was taken in and is not readable afterwards.`)
  }

  return { id: there.id, already: true }
}

/** The most findings an invoice keeps: one with ten thousand bad lines says the same ten thousand times. */
export const mostFindings = 100

function findingsToKeep(findings: readonly InvoiceFinding[]): readonly InvoiceFinding[] {
  return findings.length <= mostFindings
    ? findings
    : [
        ...findings.slice(0, mostFindings),
        {
          rule: '',
          text: `Dazu ${String(findings.length - mostFindings)} weitere.`,
          more: findings.length - mostFindings,
        },
      ]
}

/** A page of what came in, the newest first, and whether there is more. */
export async function receivedInvoicesOf(
  tx: TenantTransaction,
  page: number,
): Promise<{ readonly invoices: readonly ReceivedInvoiceRow[]; readonly more: boolean }> {
  const rows = await tx
    .select(listed)
    .from(receivedInvoices)
    .orderBy(desc(receivedInvoices.receivedAt), desc(receivedInvoices.id))
    .limit(receivedInvoicesPerPage + 1)
    .offset(page * receivedInvoicesPerPage)

  return {
    invoices: rows.slice(0, receivedInvoicesPerPage),
    more: rows.length > receivedInvoicesPerPage,
  }
}

/** One invoice with the hash of its original and the others of its number. */
export async function receivedInvoice(
  tx: TenantTransaction,
  id: string,
): Promise<
  | (ReceivedInvoiceRow & {
      readonly findings: readonly InvoiceFinding[]
      readonly fileSha256: string
      readonly sameNumber: readonly SameNumber[]
      /** The invoice it was entered as (#338), while that one counts. */
      readonly incomingInvoiceId: string | null
    })
  | null
> {
  if (!isUuid(id)) {
    return null
  }

  const [row] = await tx
    .select({
      ...listed,
      findings: receivedInvoices.findings,
      fileSha256: receivedInvoices.fileSha256,
      sellerKey: receivedInvoices.sellerKey,
      numberKey: receivedInvoices.numberKey,
    })
    .from(receivedInvoices)
    .where(eq(receivedInvoices.id, id as Row['id']))

  if (!row) {
    return null
  }

  const { sellerKey, numberKey, ...shown } = row
  const sameNumber =
    sellerKey === null || numberKey === null
      ? []
      : await tx
          .select({
            id: receivedInvoices.id,
            issuedOn: receivedInvoices.issuedOn,
            grossCents: receivedInvoices.grossCents,
            currency: receivedInvoices.currency,
            receivedAt: receivedInvoices.receivedAt,
          })
          .from(receivedInvoices)
          .where(
            and(
              eq(receivedInvoices.sellerKey, sellerKey),
              eq(receivedInvoices.numberKey, numberKey),
              ne(receivedInvoices.id, row.id),
            ),
          )
          .orderBy(receivedInvoices.receivedAt)

  const [entered] = await tx
    .select({ id: incomingInvoices.id })
    .from(incomingInvoices)
    .where(
      and(
        eq(incomingInvoices.receivedInvoiceId, row.id),
        inArray(incomingInvoices.state, ['entered', 'approved']),
      ),
    )

  return { ...shown, sameNumber, incomingInvoiceId: entered?.id ?? null }
}
