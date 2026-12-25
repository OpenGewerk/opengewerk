import { cashDiscountProblem, type SyncConflict } from '@opengewerk/domain'
import { today } from '@opengewerk/platform-web/format'
import { maybeText, refusalFor } from '@opengewerk/platform-web/sync'

import type { SyncClient } from '../sync/client.js'
import { documentKindLabel, documentKindOf } from './labels.js'

/** What of a document's head the new draft takes over. */
const headFields = [
  'customerId',
  'jobId',
  'siteId',
  'installationId',
  'subject',
  'introText',
  'closingText',
  'taxTreatment',
  'paymentTermDays',
  'cashDiscountHundredths',
  'cashDiscountDays',
  'serviceFrom',
  'serviceUntil',
] as const

/** What of a line the new draft takes over. The net amount the server works out itself. */
const lineFields = [
  'kind',
  'designation',
  'description',
  'quantityMilli',
  'unit',
  'unitPriceCents',
  'priceBase',
  'vatRate',
] as const

type Values = Readonly<Record<string, unknown>>

function picked(source: Values, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]),
  )
}

const discountFields = ['cashDiscountHundredths', 'cashDiscountDays'] as const

/**
 * The cash discount of the draft as one pair (#329). A device sends only the
 * half it changed, so the other half comes from what it saw. Taken from the
 * issued document instead, it could be half of another pair, 300 from the
 * device beside 0 days written since, a discount nobody gave and half of one
 * the server refuses. Where what the device saw does not make a whole pair,
 * or makes one the server refuses (300 beside the 0 days of no discount),
 * the draft keeps the pair of the issued document. Zero and zero, no
 * discount, stays as it is.
 */
function wantedDiscount(
  fixed: Values,
  head: SyncConflict | undefined,
): { readonly values: Record<string, unknown>; readonly kept: boolean } {
  const wanted = head?.wanted ?? {}

  if (discountFields.every((field) => wanted[field] === undefined)) {
    return { values: {}, kept: false }
  }

  const pair = { ...picked(head?.seen ?? {}, discountFields), ...picked(wanted, discountFields) }
  const hundredths = pair['cashDiscountHundredths']
  const days = pair['cashDiscountDays']

  if (
    hundredths !== undefined &&
    days !== undefined &&
    cashDiscountProblem(hundredths, days) === null
  ) {
    return { values: { cashDiscountHundredths: hundredths, cashDiscountDays: days }, kept: false }
  }

  // The change of the device is lost here, and the draft says so.
  return {
    values: {
      cashDiscountHundredths: fixed['cashDiscountHundredths'] ?? null,
      cashDiscountDays: fixed['cashDiscountDays'] ?? null,
    },
    kept: true,
  }
}

/**
 * Every change a device made to the head of an issued document, as one: a
 * device that saved the subject and then the cash discount offline sent two
 * operations, and the server keeps a conflict for each. Taken in the order
 * they were made, by their operation (version 7, ordered by time): what was
 * wanted last counts, and what was seen first, before the device changed
 * anything. Undefined without any.
 */
function combinedHead(heads: readonly SyncConflict[]): SyncConflict | undefined {
  const ordered = [...heads].sort((left, right) =>
    left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0,
  )
  const [first] = ordered

  if (first === undefined) {
    return undefined
  }

  return {
    ...first,
    wanted: Object.assign(
      {},
      ...ordered.map((conflict) => conflict.wanted),
    ) as SyncConflict['wanted'],
    seen: Object.assign(
      {},
      ...[...ordered].reverse().map((conflict) => conflict.seen),
    ) as SyncConflict['seen'],
  }
}

/**
 * The document a conflict about an issued document is about, or null when
 * there is no draft to be made from it (#139).
 *
 * A change to the head names the document itself. A line names it through
 * `documentId`: in what the device wanted when it made the line, or in the
 * line as this device has it, since a conflict holds only the fields that
 * changed. Null for any other conflict, for a document this device does not
 * know, and for a cancellation invoice, which only the server makes.
 */
export function fixedDocumentOf(client: SyncClient, conflict: SyncConflict): string | null {
  if (conflict.reason !== 'record_is_fixed') {
    return null
  }

  let documentId: unknown = null

  if (conflict.entity === 'documents') {
    documentId = conflict.recordId
  } else if (conflict.entity === 'document_lines') {
    documentId =
      conflict.wanted['documentId'] ??
      client.get('document_lines', conflict.recordId)?.['documentId']
  }

  if (typeof documentId !== 'string') {
    return null
  }

  const fixed = client.get('documents', documentId)

  // Not a cancellation, and not the invoice of a period of a maintenance
  // contract (#1037): a copy would bill the period a second time, outside its
  // contract and without the day its rate is of. That one is laid out again
  // with "Stornieren und neu anlegen" at the invoice.
  if (
    !fixed ||
    fixed['kind'] === 'cancellation_invoice' ||
    // A reminder and its cancellation are made in the Mahnwesen alone (#1261).
    fixed['kind'] === 'dunning_notice' ||
    fixed['kind'] === 'dunning_cancellation' ||
    (fixed['kind'] === 'recurring_invoice' && typeof fixed['maintenanceContractId'] === 'string')
  ) {
    return null
  }

  return documentId
}

/**
 * A line the device made and the server never took: it exists nowhere but in
 * what the device wanted. A change or a deletion is about a line the issued
 * document has.
 */
function isAddition(client: SyncClient, conflict: SyncConflict): boolean {
  return (
    conflict.entity === 'document_lines' &&
    Object.keys(conflict.wanted).length > 0 &&
    !conflict.wanted['deletedAt'] &&
    client.get('document_lines', conflict.recordId) === null
  )
}

export type DraftResult =
  | { readonly outcome: 'made'; readonly id: string; readonly subject: string }
  | { readonly outcome: 'refused'; readonly message: string }

/**
 * What this device wrote to a document that was issued in the meantime, as a
 * new draft (#139, ADR 0005 point 4).
 *
 * An issued document is not changed, so taking the device's version cannot
 * succeed; until now the only other way was to throw it away, and a report
 * somebody went on writing in a cellar lost what they wrote. The new draft is
 * for the same customer, site and job, and its subject names the issued
 * document. The link is in words and not in `predecessorDocumentId`, which
 * only the server sets and only for the successor that continues a chain
 * (#129); a supplement to a report is not the next link of it.
 *
 * Every conflict of the kind about the same document goes into one draft, and
 * what the draft holds depends on what the device did:
 *
 * - It only added lines, the case of the report written on after the office
 *   issued it: the draft is a supplement with those lines and nothing else,
 *   "Nachtrag zu Regiebericht RB-2026-0001". Copying the issued lines along
 *   would bill them twice.
 * - It changed the head or a line the document has, or deleted one: the draft
 *   is the whole document as the device wanted it, "Geänderte Fassung von
 *   ...". A changed quantity on its own, without the lines around it, says
 *   nothing anybody could issue.
 *
 * Through the outbox like everything else, so it works without a network and
 * passes the same rules: whoever may write the document may write this.
 */
export async function draftFromFixed(
  client: SyncClient,
  conflicts: readonly SyncConflict[],
  documentId: string,
): Promise<DraftResult> {
  const fixed = client.get('documents', documentId)

  if (!fixed) {
    return {
      outcome: 'refused',
      message: 'Den festgeschriebenen Beleg kennt dieses Gerät nicht mehr.',
    }
  }

  const group = conflicts.filter((conflict) => fixedDocumentOf(client, conflict) === documentId)
  const supplement = group.every((conflict) => isAddition(client, conflict))
  const head = combinedHead(group.filter((conflict) => conflict.entity === 'documents'))
  const number = maybeText(fixed, 'number')
  const kind = documentKindOf(fixed)
  const named = `${documentKindLabel[kind]}${number ? ` ${number}` : ''}`
  const reference = supplement ? `Nachtrag zu ${named}` : `Geänderte Fassung von ${named}`
  const discount = wantedDiscount(fixed, head)
  const values = {
    ...picked(fixed, headFields),
    ...picked(head?.wanted ?? {}, headFields),
    ...discount.values,
  }
  const given = typeof values['subject'] === 'string' ? values['subject'].trim() : ''
  const subject = given === '' ? reference : `${reference}: ${given}`

  const lines = new Map<string, Values>()

  if (!supplement) {
    for (const line of client.list('document_lines')) {
      if (line['documentId'] === documentId) {
        lines.set(String(line['id']), line)
      }
    }
  }

  for (const conflict of group) {
    if (conflict.entity !== 'document_lines') {
      continue
    }

    // A deletion wants nothing written, and a line the device deleted is not
    // part of what it wanted the document to be.
    if (Object.keys(conflict.wanted).length === 0 || conflict.wanted['deletedAt']) {
      lines.delete(conflict.recordId)
      continue
    }

    lines.set(conflict.recordId, {
      ...(lines.get(conflict.recordId) ?? conflict.found),
      ...conflict.wanted,
    })
  }

  const made = await client.create('documents', {
    ...values,
    kind,
    subject,
    documentDate: today(),
  })

  if (made.outcome === 'refused') {
    return { outcome: 'refused', message: refusalFor(made) }
  }

  const ordered = [...lines.values()].sort(
    (left, right) => Number(left['position'] ?? 0) - Number(right['position'] ?? 0),
  )

  for (const [index, line] of ordered.entries()) {
    const written = await client.create('document_lines', {
      ...picked(line, lineFields),
      documentId: made.id,
      position: index + 1,
    })

    if (written.outcome === 'refused') {
      return { outcome: 'refused', message: refusalFor(written) }
    }
  }

  return discount.kept
    ? {
        outcome: 'made',
        id: made.id,
        subject:
          `${subject}. Das Skonto, das auf diesem Gerät geändert wurde, ließ sich nicht ganz ` +
          'übernehmen; der Entwurf hat das des festgeschriebenen Belegs, bitte dort prüfen',
      }
    : { outcome: 'made', id: made.id, subject }
}
