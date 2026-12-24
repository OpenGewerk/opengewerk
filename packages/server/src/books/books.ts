import {
  type DocumentKind,
  inquiryTextProblem,
  type InquiryState,
  type InquirySubject,
  inquirySubjects,
  invoiceKinds,
  type IsoDate,
  stateAfterAnswer,
  type TenantId,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { memberships } from '@opengewerk/platform-server/schema'
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'

import {
  customers,
  documents,
  documentSnapshots,
  incomingInvoices,
  inquiries,
  inquiryAnswers,
  suppliers,
} from '../database/schema/index.js'
import { customerErased, customerRestricted, notRestricted } from '../privacy/customer-erasure.js'
import { isLogged } from './access-log.js'

/**
 * The documents behind the books and the questions about them (#326,
 * Feature-Gliederung 4.8). For whoever reads the journal without the rest of
 * the business: the tax adviser holds nothing on a device, and gets each
 * list and each document from the server.
 */

/** Something the request cannot have, with the sentence that says why. */
export class BooksRefused extends Error {}

export interface BookDocument {
  readonly id: string
  readonly kind: DocumentKind
  readonly number: string
  readonly documentDate: IsoDate
  readonly recipient: string
  readonly grossCents: number
  /**
   * Whether its customer is restricted on a request for deletion (Art. 18
   * DSGVO). The number stays, or one would be missing; whose it is and the
   * document itself are not shown any more.
   */
  readonly restricted: boolean
  /** The questions about it that nobody closed. */
  readonly inquiries: number
}

export const booksPageSize = 50

/** An issued invoice of the business: neither a draft nor a quote is in the books. */
const ofTheBooks = and(
  isNull(documents.deletedAt),
  isNotNull(documents.number),
  inArray(documents.kind, [...invoiceKinds]),
)

/** The issued invoices of the business, the newest first, as they were issued. */
export async function bookDocuments(
  tx: TenantTransaction,
  page: number,
): Promise<{ readonly documents: readonly BookDocument[]; readonly more: boolean }> {
  const rows = await readBooks(tx, ofTheBooks)
    .limit(booksPageSize + 1)
    .offset(page * booksPageSize)

  return { documents: rows.slice(0, booksPageSize).map(asShown), more: rows.length > booksPageSize }
}

/** One of them, or null where it is none of the books or of another business. */
export async function bookDocument(
  tx: TenantTransaction,
  id: string,
): Promise<BookDocument | null> {
  const [found] = isUuid(id)
    ? await readBooks(tx, and(eq(documents.id, id as never), ofTheBooks))
    : []

  return found === undefined ? null : asShown(found)
}

function readBooks(tx: TenantTransaction, which: SQL | undefined) {
  return tx
    .select({
      id: documents.id,
      kind: documents.kind,
      number: documents.number,
      documentDate: documents.documentDate,
      // Out of what was frozen: the name of the day it was issued, and the
      // whole of it, also where a final invoice asks for what is left.
      recipient: sql<string>`case when ${notRestricted(sql`${documents.customerId}`)}
        then coalesce(${documentSnapshots.content} -> 'recipient' ->> 'name', '') else '' end`,
      grossCents: sql<string>`coalesce((${documentSnapshots.content} -> 'totals' ->> 'grossCents')::bigint, 0)`,
      restricted: sql<boolean>`not (${notRestricted(sql`${documents.customerId}`)})`,
      // None where the customer is restricted: nobody sees or closes those any more.
      inquiries: sql<number>`(select count(*) from inquiries i
        where i.document_id = ${documents.id} and i.state <> 'closed'
          and ${notRestricted(sql`${documents.customerId}`)})::int`,
    })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(which)
    .orderBy(desc(documents.documentDate), desc(documents.number), desc(documents.id))
}

function asShown(row: Awaited<ReturnType<typeof readBooks>>[number]): BookDocument {
  return {
    ...row,
    number: row.number ?? '',
    documentDate: row.documentDate as IsoDate,
    grossCents: Number(row.grossCents),
  }
}

/**
 * Why nothing may be written about a document, or null. Holds its customer to
 * the end of the transaction: a deletion that runs is waited for, and one
 * that comes finds what was written.
 */
async function documentProblem(tx: TenantTransaction, id: string): Promise<string | null> {
  const [held] = isUuid(id)
    ? await tx
        .select({ customerId: customers.id })
        .from(documents)
        .innerJoin(customers, eq(customers.id, documents.customerId))
        .where(and(eq(documents.id, id as never), ofTheBooks))
        .for('share', { of: customers })
    : []

  if (held === undefined) {
    return 'Diesen Beleg gibt es nicht.'
  }

  // Then the document, as a payment takes the two: what is written names it,
  // and would otherwise wait for it with the counter of the business in hand.
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.id, id as never))
    .for('key share')

  return (await customerRestricted(tx, held.customerId)) ||
    (await customerErased(tx, held.customerId))
    ? 'Der Kunde dieses Belegs ist gesperrt oder gelöscht. Dazu wird nichts mehr geschrieben.'
    : null
}

/** The accounts of the firm: whoever of it writes, it is one side of a question. */
async function firmOf(tx: TenantTransaction, tenantId: TenantId): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ userId: memberships.userId, roles: memberships.roles })
    .from(memberships)
    .where(eq(memberships.tenantId, tenantId))

  return new Set(rows.filter((row) => isLogged(row.roles)).map((row) => row.userId))
}

function sameSide(firm: ReadonlySet<string>, one: string, other: string): boolean {
  return one === other || (firm.has(one) && firm.has(other))
}

/**
 * Whether this person closes the question of that one: the firm its own, the
 * business its own. Wider than `sameSide`, so that no question stays open for
 * good once whoever asked it is away, or works for the other side by now.
 */
function closes(firm: ReadonlySet<string>, who: string, askedBy: string): boolean {
  return firm.has(who) === firm.has(askedBy)
}

export interface InquiryView {
  readonly id: string
  readonly subject: InquirySubject
  readonly subjectId: string
  /** The document by its number, and whose it is. */
  readonly about: string
  readonly body: string
  readonly state: InquiryState
  readonly askedBy: string
  readonly askedAt: string
  /** Whether the reader asked it, or somebody of the same firm: what they write adds to it. */
  readonly mine: boolean
  /** Whether the reader may close it: somebody of the side that asked. */
  readonly closable: boolean
  readonly answers: readonly {
    readonly id: string
    readonly body: string
    readonly writtenBy: string
    readonly writtenAt: string
  }[]
}

/** How many of all the questions the list shows. */
export const inquiriesShown = 200

/** The questions, those nobody closed or all of them, or those about one document. */
export async function inquiriesOf(
  tx: TenantTransaction,
  reader: Writer,
  which: { readonly subjectId?: string | undefined; readonly all: boolean },
): Promise<readonly InquiryView[]> {
  if (which.subjectId !== undefined && !isUuid(which.subjectId)) {
    return []
  }

  const found = tx
    .select({
      id: inquiries.id,
      documentId: inquiries.documentId,
      incomingInvoiceId: inquiries.incomingInvoiceId,
      body: inquiries.body,
      state: inquiries.state,
      askedBy: inquiries.createdBy,
      askedAt: inquiries.createdAt,
      documentNumber: documents.number,
      invoiceNumber: incomingInvoices.number,
      supplier: suppliers.name,
    })
    .from(inquiries)
    .leftJoin(documents, eq(documents.id, inquiries.documentId))
    .leftJoin(incomingInvoices, eq(incomingInvoices.id, inquiries.incomingInvoiceId))
    .leftJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
    .where(
      and(
        which.all ? undefined : sql`${inquiries.state} <> 'closed'`,
        // Of a restricted customer nothing is told any more (Art. 18 DSGVO).
        or(isNull(documents.id), notRestricted(sql`${documents.customerId}`)),
        which.subjectId === undefined
          ? undefined
          : sql`${which.subjectId}::uuid in (${inquiries.documentId}, ${inquiries.incomingInvoiceId})`,
      ),
    )
    .orderBy(desc(inquiries.createdAt), desc(inquiries.id))
  // Of all there ever were the newest; what is open or about one document is whole.
  const rows = await (which.all && which.subjectId === undefined
    ? found.limit(inquiriesShown)
    : found)
  const answers =
    rows.length === 0
      ? []
      : await tx
          .select()
          .from(inquiryAnswers)
          .where(
            inArray(
              inquiryAnswers.inquiryId,
              rows.map((row) => row.id),
            ),
          )
          .orderBy(asc(inquiryAnswers.createdAt), asc(inquiryAnswers.id))

  const firm = rows.length === 0 ? new Set<string>() : await firmOf(tx, reader.tenantId)
  const answersTo = new Map<string, (typeof answers)[number][]>()

  for (const answer of answers) {
    const before = answersTo.get(answer.inquiryId)

    if (before === undefined) {
      answersTo.set(answer.inquiryId, [answer])
    } else {
      before.push(answer)
    }
  }

  return rows.map((row) => ({
    id: row.id,
    mine: sameSide(firm, row.askedBy, reader.userId),
    closable: closes(firm, reader.userId, row.askedBy),
    subject: row.documentId === null ? 'incoming_invoice' : 'document',
    subjectId: row.documentId ?? row.incomingInvoiceId ?? '',
    about:
      row.documentId === null
        ? `${row.invoiceNumber ?? ''}, ${row.supplier ?? ''}`
        : (row.documentNumber ?? ''),
    body: row.body,
    state: row.state,
    askedBy: row.askedBy,
    askedAt: row.askedAt.toISOString(),
    answers: (answersTo.get(row.id) ?? []).map((answer) => ({
      id: answer.id,
      body: answer.body,
      writtenBy: answer.createdBy,
      writtenAt: answer.createdAt.toISOString(),
    })),
  }))
}

/** Who writes, in which business. */
export interface Writer {
  readonly tenantId: TenantId
  readonly userId: string
}

/** Asks about a document of the books. */
export async function ask(
  tx: TenantTransaction,
  who: Writer,
  input: { readonly subject?: unknown; readonly id?: unknown; readonly body?: unknown },
): Promise<{ readonly id: string }> {
  const subject = inquirySubjects.find((each) => each === input.subject)
  const id = typeof input.id === 'string' && isUuid(input.id) ? input.id : null
  const problem = inquiryTextProblem(input.body)

  if (problem !== null) {
    throw new BooksRefused(problem)
  }

  const missing = 'Diesen Beleg gibt es nicht.'
  const refused =
    subject === undefined || id === null
      ? missing
      : subject === 'document'
        ? await documentProblem(tx, id)
        : (
              await tx
                .select({ id: incomingInvoices.id })
                .from(incomingInvoices)
                .where(eq(incomingInvoices.id, id as never))
                // Before the counter of the business, as whoever approves it.
                .for('key share')
            ).length > 0
          ? null
          : missing

  if (refused !== null) {
    throw new BooksRefused(refused)
  }

  const [made] = await tx
    .insert(inquiries)
    .values({
      tenantId: who.tenantId,
      body: String(input.body).trim(),
      // `record_note_author` holds it to the person of the transaction.
      createdBy: who.userId,
      ...(subject === 'document'
        ? { documentId: id as never }
        : { incomingInvoiceId: id as never }),
    })
    .returning({ id: inquiries.id })

  if (made === undefined) {
    throw new Error('The question was not written.')
  }

  return made
}

/**
 * Holds a question, so that two who write to it at once follow each other.
 * The customer and the document it is about come first, in the order a
 * deletion takes them; `problem` says why nothing may be written to it.
 */
async function held(tx: TenantTransaction, id: string) {
  const [about] = isUuid(id)
    ? await tx
        .select({ documentId: inquiries.documentId })
        .from(inquiries)
        .where(eq(inquiries.id, id as never))
    : []
  const problem =
    about?.documentId === undefined || about.documentId === null
      ? null
      : await documentProblem(tx, about.documentId)
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(inquiries)
        .where(eq(inquiries.id, id as never))
        .for('update')
    : []

  if (!row) {
    throw new BooksRefused('Diese Rückfrage gibt es nicht.')
  }

  return { ...row, problem }
}

/** Writes to a question. The other side answers it; what the side that asked adds opens it again. */
export async function answer(
  tx: TenantTransaction,
  who: Writer,
  id: string,
  body: unknown,
): Promise<void> {
  const problem = inquiryTextProblem(body)

  if (problem !== null) {
    throw new BooksRefused(problem)
  }

  const inquiry = await held(tx, id)

  if (inquiry.problem !== null) {
    throw new BooksRefused(inquiry.problem)
  }

  if (inquiry.state === 'closed') {
    throw new BooksRefused('Diese Rückfrage ist erledigt.')
  }

  await tx.insert(inquiryAnswers).values({
    tenantId: who.tenantId,
    inquiryId: inquiry.id,
    body: String(body).trim(),
    createdBy: who.userId,
  })
  await tx
    .update(inquiries)
    .set({
      state: stateAfterAnswer(
        sameSide(await firmOf(tx, who.tenantId), inquiry.createdBy, who.userId),
      ),
    })
    .where(eq(inquiries.id, inquiry.id))
}

/** Closes a question, which only the side that asked does: whether an answer helps is theirs to say. */
export async function closeInquiry(tx: TenantTransaction, who: Writer, id: string): Promise<void> {
  const inquiry = await held(tx, id)

  if (!closes(await firmOf(tx, who.tenantId), who.userId, inquiry.createdBy)) {
    throw new BooksRefused('Erledigt meldet eine Rückfrage die Seite, die sie gestellt hat.')
  }

  if (inquiry.problem !== null) {
    throw new BooksRefused(inquiry.problem)
  }

  await tx.update(inquiries).set({ state: 'closed' }).where(eq(inquiries.id, inquiry.id))
}
