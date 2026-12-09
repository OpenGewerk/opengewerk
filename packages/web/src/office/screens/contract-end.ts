import type { IsoDate, RecordState } from '@opengewerk/domain'

/**
 * The issued recurring invoices of a contract whose period runs past its end
 * and that no issued Rechnungskorrektur put right yet (#1040), oldest first.
 * Only a correction dated on or after the day the notice came in counts; an
 * earlier one was about something else. Before the notice is given, the day
 * it comes in is that of the dialog.
 * OpenGewerk names them where the notice is entered and at each of them, there
 * with the way to the correction. Read from what the device holds: the
 * documents of the contract and the corrections that name them.
 */
export function beyondEnd(
  invoices: readonly RecordState[],
  documents: readonly RecordState[],
  endsOn: IsoDate,
  receivedOn: IsoDate,
): RecordState[] {
  const corrected = new Set(
    documents
      .filter(
        (document) =>
          document['kind'] === 'credit_note' &&
          document['status'] === 'issued' &&
          document['deletedAt'] == null &&
          String(document['documentDate']) >= receivedOn,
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
