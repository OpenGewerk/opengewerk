import { afterEndMarked, type IsoDate, type RecordState } from '@opengewerk/domain'

/**
 * The issued recurring invoices of a contract whose period runs past its end
 * and that no issued Rechnungskorrektur put right yet (#1040), oldest first.
 * A correction counts with a line that carries the mark of a correction over
 * the rest (`afterEndMarked`), for whatever end, as the server knows it; one
 * about something else, a goodwill credit say, does not.
 * OpenGewerk names them where the notice is entered and at each of them, there
 * with the way to the correction. Read from what the device holds: the
 * documents of the contract and the corrections that name them.
 */
export function beyondEnd(
  invoices: readonly RecordState[],
  documents: readonly RecordState[],
  lines: readonly RecordState[],
  endsOn: IsoDate,
): RecordState[] {
  const marked = new Set(
    lines
      .filter(
        (line) =>
          line['deletedAt'] == null && afterEndMarked.test(String(line['designation'] ?? '')),
      )
      .map((line) => String(line['documentId'])),
  )
  const corrected = new Set(
    documents
      .filter(
        (document) =>
          document['kind'] === 'credit_note' &&
          document['status'] === 'issued' &&
          document['deletedAt'] == null &&
          marked.has(String(document['id'])),
      )
      .map((document) => String(document['predecessorDocumentId'])),
  )

  return invoices
    .filter(
      (invoice) =>
        invoice['kind'] === 'recurring_invoice' &&
        invoice['status'] === 'issued' &&
        invoice['deletedAt'] == null &&
        typeof invoice['serviceUntil'] === 'string' &&
        invoice['serviceUntil'] > endsOn &&
        !corrected.has(String(invoice['id'])),
    )
    .sort((left, right) => String(left['serviceFrom']).localeCompare(String(right['serviceFrom'])))
}

/** "RE-1", "RE-1 und RE-2", "RE-1, RE-2 und RE-3". */
export function numbersOf(invoices: readonly RecordState[]): string {
  const numbers = invoices.map((invoice) => String(invoice['number'] ?? ''))

  return numbers.length < 2
    ? numbers.join('')
    : `${numbers.slice(0, -1).join(', ')} und ${numbers.at(-1) ?? ''}`
}
