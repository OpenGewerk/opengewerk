import {
  currentContent,
  type DeductionContent,
  type DocumentId,
  deducts,
  RuleError,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'

import { documents, documentSnapshots } from '../database/schema/index.js'
import {
  askedOf,
  correctionsOf,
  discountedOf,
  receivedOf,
  receivedOn,
} from '../payments/payments.js'

type DocumentRow = typeof documents.$inferSelect

/**
 * Whether the deductions of a document, worked out now, say what was received
 * on its progress invoices: those of a final invoice that is not issued yet.
 * They go out only to whoever may read payments (N16 of the security audit,
 * decided on 29.10.2026). An issued one says what it froze, and that is the
 * invoice the customer has.
 *
 * The same for the draft of a reminder (#328): it says what is open of the
 * invoices it names, worked out from their payments.
 */
export function showsReceivedPayments(document: Pick<DocumentRow, 'kind' | 'status'>): boolean {
  return (
    (document.kind === 'final_invoice' || document.kind === 'dunning_notice') &&
    document.status !== 'issued' &&
    document.status !== 'cancelled'
  )
}

/** The answer to whoever may not read payments and asks for such a draft. */
export const paymentsOfADraft =
  'Der Entwurf einer Schlussrechnung zeigt, was auf die Abschlagsrechnungen eingegangen ist. ' +
  'Das sieht nur, wer Zahlungen einsehen darf.'

/** The answer for the draft of a reminder. */
export const openOfADraftReminder =
  'Der Entwurf einer Mahnung zeigt, was von den gemahnten Rechnungen offen ist. ' +
  'Das sieht nur, wer Zahlungen einsehen darf.'

/** The answer to whoever may not read payments, for this kind of draft. */
export function paymentsRefusalOf(document: Pick<DocumentRow, 'kind'>): string {
  return document.kind === 'dunning_notice' ? openOfADraftReminder : paymentsOfADraft
}

/**
 * The progress invoices a document takes off: every issued progress invoice
 * up its chain of predecessors, oldest first, with the figures its snapshot
 * states.
 *
 * Read from the snapshot and not from the lines, because the snapshot is what
 * was printed and sent. Worked out again from the rows, a correction to a rule
 * package in between would deduct an amount that differs from the one on the
 * customer's paper, and the chain would stop adding up.
 *
 * The chain is walked through `predecessorDocumentId`, the link every
 * successor gets. A cancelled progress invoice in it is passed over, because
 * its cancellation took back what it billed. A link that points back into the
 * part already walked ends the walk: the field can be set by hand on a draft,
 * and a loop in it must not hang the request.
 *
 * A final invoice also learns what came in on each of them (#189), from the
 * payments the office recorded, and takes that off instead of what was
 * billed: section 14 (5) UStG deducts the partial amounts received. Nothing
 * recorded is nothing received, and the office confirms that before the final
 * invoice is issued. A progress invoice keeps taking off what the ones before
 * it billed, which is what the cumulative progress invoice of section 4.2 does.
 *
 * Issuing passes `lock`: each predecessor is then read with a share lock, so
 * cancelling one of them waits until the successor is issued and then refuses,
 * and the successor never takes off an invoice that a cancellation took back
 * in the meantime. Read paths run in read only transactions and lock nothing.
 */
export async function deductionsFor(
  tx: TenantTransaction,
  document: Pick<DocumentRow, 'id' | 'kind' | 'predecessorDocumentId'>,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<DeductionContent[]> {
  if (!deducts(document.kind)) {
    return []
  }

  const found: (DeductionContent & { readonly id: DocumentId })[] = []
  const walked = new Set<string>([document.id])
  let next: DocumentId | null = document.predecessorDocumentId

  while (next !== null && !walked.has(next)) {
    walked.add(next)

    const query = tx
      .select({
        id: documents.id,
        kind: documents.kind,
        status: documents.status,
        number: documents.number,
        predecessorDocumentId: documents.predecessorDocumentId,
      })
      .from(documents)
      .where(eq(documents.id, next))
    const [row] = lock ? await query.for('share') : await query

    if (!row) {
      break
    }

    if (row.kind === 'progress_invoice' && row.status === 'issued') {
      const [snapshot] = await tx
        .select({ content: documentSnapshots.content })
        .from(documentSnapshots)
        .where(eq(documentSnapshots.documentId, row.id))

      if (!snapshot) {
        // Every document issued since #71 has one. One issued before that has
        // no record of what it billed, and guessing an amount to deduct from
        // a final invoice is worse than saying so.
        throw new RuleError(
          `Für die Abschlagsrechnung ${row.number ?? row.id} ist nicht festgehalten, was sie ` +
            'gestellt hat, deshalb lässt sie sich nicht abziehen.',
        )
      }

      const content = currentContent(snapshot.content)

      found.push({
        id: row.id,
        number: content.number ?? row.number ?? '',
        documentDate: content.documentDate,
        taxTreatment: content.taxTreatment,
        billed: content.billed,
        received: null,
        receivedOn: null,
        discounted: null,
      })
    }

    next = row.predecessorDocumentId
  }

  // What a progress invoice asks for after its Rechnungskorrekturen (#330):
  // what it took back it does not take off again.
  const corrections = await correctionsOf(
    tx,
    found.map((entry) => entry.id),
  )
  // Walked from the newest back, printed from the oldest on.
  const oldestFirst = found
    .reverse()
    .map((entry) => ({ ...entry, billed: askedOf(entry.billed, corrections.get(entry.id)) }))
  const came =
    document.kind === 'final_invoice'
      ? await receivedOn(
          tx,
          oldestFirst.map((entry) => entry.id),
        )
      : null

  return oldestFirst.map(({ id, ...deduction }) => {
    if (came === null) {
      return deduction
    }

    const paid = came.get(id)
    // The parts its payments paid (#327), never more than it billed: what
    // goes beyond an invoice is the customer's credit and no allocation.
    const received = receivedOf(deduction.billed, paid)

    return {
      ...deduction,
      received,
      receivedOn: paid?.lastOn ?? null,
      // The discount granted on it, taken off beside what came in (#1226).
      discounted: discountedOf(deduction.billed, received, paid),
    }
  })
}
