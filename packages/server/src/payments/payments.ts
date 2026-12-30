import {
  accountFor,
  type AllocationBooking,
  allocationBookingOf,
  allocationPosting,
  amountTooLarge,
  type BilledAmount,
  bookedTaxationOf,
  cashDiscountCents,
  cashDiscountLastDay,
  cashDiscountPosting,
  cashDiscountRefusal,
  type Chart,
  claimPosting,
  combinedPosting,
  creditDayProblem,
  currentContent,
  type CustomerId,
  type DocumentContent,
  type DocumentId,
  type IsoDate,
  type JournalEntryId,
  largestPaymentCents,
  openItemOf,
  type OpenItemState,
  type Payment,
  type PaymentAccount,
  type PaymentAllocation,
  type PaymentJournal,
  paymentProblem,
  receiptPosting,
  receivedShare,
  receivesPayments,
  refundPosting,
  type Share,
  sharesProblem,
  splitOf,
  supplyDateOf,
  type TaxTreatment,
  type TenantId,
} from '@opengewerk/domain'
import { createHash } from 'node:crypto'

import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'

import { holidaySettingOf, holidaysOf } from '../absences/absences.js'
import { chosenChartOf, firstOpenDayFrom } from '../database/document-bookings.js'
import { book, bookingOf, reverse } from '../database/journal.js'
import { parameterAt } from '../database/parameters.js'
import {
  customers,
  documents,
  documentSnapshots,
  journalEntries,
  journalLines,
  paymentAllocations,
  payments,
} from '../database/schema/index.js'
import { customerRestricted, notRestricted } from '../privacy/customer-erasure.js'

/** A payment or a use of a credit that is not recorded, with the sentence saying why. */
export class PaymentRefused extends Error {}

/**
 * The key a client gives a write of money (#327), drawn once when somebody
 * opens the form. Sent again because an answer got lost, the write is done
 * once: the second request answers with what the first one wrote. Without a
 * key every request writes, as before.
 */
export function requestKey(value: unknown, tenantId: TenantId, scope = ''): string | null {
  if (value === undefined || value === null) {
    return null
  }

  if (!isUuid(value)) {
    throw new PaymentRefused('Die Kennung des Formulars ist keine gültige Kennung.')
  }

  // The key of the row is drawn from the key of the form and the business:
  // the same key sent by another business names another row, so that a key
  // says nothing about whether a row of another business has it.
  // At the card of an invoice the key is that invoice's too, so that the
  // same key at another invoice names another row.
  const bytes = createHash('sha256').update(`${tenantId}:${scope}:${value.toLowerCase()}`).digest()

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80

  const hex = bytes.subarray(0, 16).toString('hex')

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * What a request with this key wrote already, if it is the same payment
 * spread the same way. The spread is that of the first request: the
 * allocations written with the payment, in its transaction, not those a later
 * set-off or refund added.
 */
async function earlierPayment(
  tx: TenantTransaction,
  key: string,
  payment: {
    readonly customerId: string
    readonly amountCents: number
    readonly receivedOn: IsoDate
    /** The account it came in on (#336), bank unless named. */
    readonly account?: PaymentAccount
  },
  sameSpread: (first: readonly AllocationRow[]) => boolean,
): Promise<RecordedPayment | null> {
  const [earlier] = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, key as never))

  if (!earlier) {
    return null
  }

  if (
    earlier.customerId !== payment.customerId ||
    earlier.amountCents !== payment.amountCents ||
    earlier.receivedOn !== payment.receivedOn ||
    earlier.account !== (payment.account ?? 'bank')
  ) {
    throw new PaymentRefused(
      'Aus diesem Formular ist schon eine andere Zahlung erfasst worden. Bitte die Seite neu laden.',
    )
  }

  // Written in the same transaction, they carry the same moment as the
  // payment, compared in the database: a JavaScript date drops the microseconds.
  // Its shares only: a claim covered with it at once (#1318) is no share.
  const first = await tx
    .select()
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.paymentId, earlier.id),
        eq(paymentAllocations.kind, 'invoice'),
        sql`${paymentAllocations.createdAt} = (select p.created_at from payments p where p.id = ${earlier.id})`,
      ),
    )
    .orderBy(asc(paymentAllocations.id))

  if (!sameSpread(first)) {
    throw new PaymentRefused(
      'Aus diesem Formular ist schon eine andere Zahlung erfasst worden. Bitte die Seite neu laden.',
    )
  }

  return { payment: asPayment(earlier), allocations: first.map(asAllocation) }
}

/** Whether the allocations a payment was written with are exactly these shares. */
function spreadAs(shares: readonly Share[]): (first: readonly AllocationRow[]) => boolean {
  const wanted = shares
    .map(
      (share) =>
        `${share.documentId.toLowerCase()} ${String(share.amountCents)} ${String(share.discountCents ?? 0)}`,
    )
    .sort()
    .join(',')

  return (first) =>
    first
      .map(
        (allocation) =>
          `${allocation.documentId ?? ''} ${String(allocation.amountCents)} ${String(allocation.discountCents)}`,
      )
      .sort()
      .join(',') === wanted
}

/** What a request with this key wrote already, if it is the same allocation. */
async function earlierAllocation(
  tx: TenantTransaction,
  key: string,
  allocation: {
    readonly paymentId: string
    readonly kind: PaymentAllocation['kind']
    readonly documentId: string | null
    readonly amountCents: unknown
    readonly allocatedOn: unknown
    /** Of a claim (#1318): the reversed payment it covers. */
    readonly claimPaymentId?: unknown
  },
): Promise<PaymentAllocation | null> {
  const [earlier] = await tx
    .select()
    .from(paymentAllocations)
    .where(eq(paymentAllocations.id, key as never))

  if (!earlier) {
    return null
  }

  if (
    earlier.paymentId !== allocation.paymentId ||
    earlier.kind !== allocation.kind ||
    earlier.documentId !== allocation.documentId ||
    earlier.amountCents !== allocation.amountCents ||
    earlier.allocatedOn !== allocation.allocatedOn ||
    (allocation.claimPaymentId !== undefined &&
      earlier.claimPaymentId !== allocation.claimPaymentId)
  ) {
    throw new PaymentRefused(
      'Aus diesem Formular ist schon etwas anderes erfasst worden. Bitte die Seite neu laden.',
    )
  }

  return asAllocation(earlier)
}

type PaymentRow = typeof payments.$inferSelect
type AllocationRow = typeof paymentAllocations.$inferSelect

function asPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    customerId: row.customerId as CustomerId,
    amountCents: row.amountCents,
    receivedOn: row.receivedOn as IsoDate,
    account: row.account as PaymentAccount,
    journal: row.journal as PaymentJournal,
    reversedOn: (row.reversedOn as IsoDate | null) ?? null,
  }
}

function asAllocation(row: AllocationRow): PaymentAllocation {
  return {
    id: row.id,
    paymentId: row.paymentId,
    kind: row.kind as PaymentAllocation['kind'],
    documentId: (row.documentId as DocumentId | null) ?? null,
    amountCents: row.amountCents,
    allocatedOn: row.allocatedOn as IsoDate,
    discountCents: row.discountCents,
  }
}

const format = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })

export function euros(cents: number): string {
  return format.format(cents / 100)
}

// --- What an invoice is to the open items ------------------------------------

/**
 * The content of a snapshot in the shape of today, or null for one that holds
 * no figures: a list over all invoices passes such a row over rather than
 * failing for every other.
 */
function figuresOf(stored: unknown): DocumentContent | null {
  try {
    const content = currentContent(stored as never)

    return typeof content === 'object' &&
      content !== null &&
      typeof (content as { billed?: unknown }).billed === 'object' &&
      (content as { billed?: unknown }).billed !== null
      ? content
      : null
  } catch {
    return null
  }
}

/**
 * The issued corrections of these invoices (#330), added up by invoice, each
 * as it was frozen: what each lessened the invoice by, net and tax by rate,
 * with the minus sign. An invoice without one is missing.
 */
export async function correctionsOf(
  tx: TenantTransaction,
  invoiceIds?: readonly string[],
): Promise<Map<string, BilledAmount>> {
  if (invoiceIds !== undefined && invoiceIds.length === 0) {
    return new Map()
  }

  const rows = await tx
    .select({ invoiceId: documents.predecessorDocumentId, content: documentSnapshots.content })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(
      and(
        eq(documents.kind, 'credit_note'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        invoiceIds === undefined
          ? undefined
          : inArray(documents.predecessorDocumentId, [...invoiceIds] as DocumentId[]),
      ),
    )
  const sums = new Map<string, BilledAmount>()

  for (const row of rows) {
    const content = figuresOf(row.content)

    if (row.invoiceId === null || content === null) {
      continue
    }

    const before = sums.get(row.invoiceId)

    sums.set(row.invoiceId, before ? addSplits(before, content.billed) : content.billed)
  }

  return sums
}

/** What an invoice asks for after its corrections (#330), net and tax by rate. */
export function askedOf(billed: BilledAmount, corrected: BilledAmount | undefined): BilledAmount {
  return corrected ? addSplits(billed, corrected) : billed
}

/**
 * An issued invoice as the payments read it: what it billed, by its snapshot.
 * Its `content.billed` is what it asks for after its issued corrections
 * (#330), which is what is open and what its payments pay parts of; what it
 * billed on its paper is in its snapshot.
 */
interface Invoice {
  readonly id: DocumentId
  readonly kind: DocumentContent['kind']
  readonly number: string | null
  readonly customerId: CustomerId
  readonly content: DocumentContent
  /**
   * What the invoice billed as issued, before its Rechnungskorrekturen
   * (#330): `content.billed` is what it asks for after them.
   */
  readonly issuedBilled: BilledAmount
}

/**
 * An issued invoice that takes payments, or the sentence why a payment cannot
 * go to it. With `lock` the row of the document is locked for the rest of the
 * transaction, so that two payments at the same moment are counted one after
 * the other and a cancellation waits for them, or they for it.
 */
async function invoiceFor(
  tx: TenantTransaction,
  documentId: string,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<Invoice | string> {
  const query = tx
    .select({
      id: documents.id,
      kind: documents.kind,
      status: documents.status,
      number: documents.number,
      customerId: documents.customerId,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId as DocumentId), isNull(documents.deletedAt)))
  const [row] = lock ? await query.for('update') : await query

  if (!row) {
    return 'Diesen Beleg gibt es nicht.'
  }

  if (!receivesPayments(row.kind)) {
    return 'Eine Zahlung geht nur an eine Rechnung, die etwas fordert.'
  }

  if (row.status !== 'issued') {
    return row.status === 'cancelled'
      ? `Die Rechnung ${row.number ?? ''} ist storniert, auf sie geht nichts mehr ein.`
      : 'Eine Zahlung geht erst an eine festgeschriebene Rechnung.'
  }

  const [snapshot] = await tx
    .select({ content: documentSnapshots.content })
    .from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, row.id))

  if (!snapshot) {
    return `Zur Rechnung ${row.number ?? ''} ist nicht festgehalten, was sie fordert.`
  }

  const content = currentContent(snapshot.content)
  const corrected = (await correctionsOf(tx, [row.id])).get(row.id)

  return {
    id: row.id as DocumentId,
    kind: row.kind,
    number: row.number,
    customerId: row.customerId as CustomerId,
    content: afterCorrections(content, corrected),
    issuedBilled: content.billed,
  }
}

/**
 * An issued invoice as it stands after its Rechnungskorrekturen (#330): what
 * it asks for, and the cash discount on that.
 */
function afterCorrections(
  content: DocumentContent,
  corrected: BilledAmount | undefined,
): DocumentContent {
  if (!corrected) {
    return content
  }

  const asked = askedOf(content.billed, corrected)

  return { ...content, billed: asked, paymentTerm: discountedAfter(content.paymentTerm, asked) }
}

/**
 * The cash discount of an invoice after its Rechnungskorrekturen (#330): the
 * same rate and the same last day, on what it asks for now. Printed on the
 * whole amount, the discount was a share of it; taken off what is left, it
 * stays that share, and none where nothing is left to take it off.
 */
function discountedAfter(
  term: DocumentContent['paymentTerm'],
  asked: BilledAmount,
): DocumentContent['paymentTerm'] {
  if (term === null) {
    return term
  }

  return {
    ...term,
    cashDiscounts: term.cashDiscounts.flatMap((discount) => {
      if (discount.amountCents === null) {
        return [discount]
      }

      const amountCents =
        asked.grossCents > 0 ? cashDiscountCents(asked.grossCents, discount.hundredths) : 0

      return amountCents === 0
        ? []
        : [{ ...discount, amountCents, payableCents: asked.grossCents - amountCents }]
    }),
  }
}

/**
 * The number of the issued final invoice that takes a progress invoice off,
 * or null. What the progress invoice billed and did not receive is asked for
 * there (section 14 (5) UStG), so it is not open on its own any more.
 */
export async function supersededBy(
  tx: TenantTransaction,
  number: string | null,
): Promise<string | null> {
  if (number === null) {
    return null
  }

  const rows = await tx.execute<{ number: string | null }>(sql`
    select f.number
      from documents f
      join document_snapshots s on s.document_id = f.id
     where f.kind = 'final_invoice' and f.status = 'issued' and f.deleted_at is null
       and s.content -> 'deductions' @> ${JSON.stringify([{ number }])}::jsonb
     limit 1`)

  return rows.rows[0]?.number ?? null
}

/**
 * Why a payment's credit is not set off against a final invoice, or null. A
 * final invoice that takes off a progress invoice the payment paid binds the
 * payment: it goes back only after that final invoice, whose cancellation
 * takes it along (#327). On any other final invoice, or bound to two, it
 * could close a circle in which each cancellation waits for another one, so
 * a bound payment is set off against its one final invoice only; against
 * every other invoice, and as a refund, it goes as before.
 */
async function bindingProblem(
  tx: TenantTransaction,
  paymentId: string,
  invoice: { readonly kind: string; readonly number: string | null },
): Promise<string | null> {
  if (invoice.kind !== 'final_invoice') {
    return null
  }

  const finals = await supersedingFinals(tx)
  const paidOn = await tx
    .select({ kind: documents.kind, number: documents.number })
    .from(paymentAllocations)
    .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .where(eq(paymentAllocations.paymentId, paymentId as never))
  const binding = [
    ...new Set(
      paidOn.flatMap((row) => {
        const final = row.number === null ? undefined : finals.get(row.number)

        return row.kind === 'progress_invoice' && final !== undefined ? [final] : []
      }),
    ),
  ].sort()

  if (binding.length === 0 || (binding.length === 1 && binding[0] === invoice.number)) {
    return null
  }

  return binding.length === 1
    ? `Diese Zahlung bezahlte eine Abschlagsrechnung, die die Schlussrechnung ${binding[0] ?? ''} ` +
        'abzieht. Ihr Guthaben geht deshalb mit keiner anderen Schlussrechnung, sonst ließe sich ' +
        'keine der beiden mehr stornieren; mit einer anderen Rechnung oder als Rückzahlung schon.'
    : `Diese Zahlung bezahlte Abschlagsrechnungen, die die Schlussrechnungen ${binding.join(', ')} ` +
        'abziehen. Ihr Guthaben geht deshalb mit keiner Schlussrechnung, sonst ließe sich keine ' +
        'von ihnen mehr stornieren; mit einer anderen Rechnung oder als Rückzahlung schon.'
}

/**
 * Why a payment is not reversed while an issued final invoice takes off what
 * it paid on a progress invoice, or null: the final invoice would then take
 * off money that never came in. `except` passes over the final invoice whose
 * cancellation takes the payment along.
 */
export async function keptByFinal(
  tx: TenantTransaction,
  paymentId: string,
  except: string | null = null,
): Promise<string | null> {
  // A reversed payment is kept by nothing: the final invoice took off none of it.
  const allocations = await tx
    .select({ number: documents.number })
    .from(paymentAllocations)
    .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.paymentId, paymentId as never), isNull(payments.reversedAt)))

  for (const allocation of allocations) {
    const final = await supersededBy(tx, allocation.number)

    if (final !== null && final !== except) {
      return (
        `Die Schlussrechnung ${final} zieht ab, was diese Zahlung auf die Rechnung ` +
        `${allocation.number ?? ''} gezahlt hat. Erst die Schlussrechnung stornieren.`
      )
    }
  }

  return null
}

/** The numbers of every progress invoice an issued final invoice takes off. */
async function supersededNumbers(tx: TenantTransaction): Promise<ReadonlySet<string>> {
  return new Set((await supersedingFinals(tx)).keys())
}

/** The number of the issued final invoice by each progress invoice it takes off. */
async function supersedingFinals(tx: TenantTransaction): Promise<ReadonlyMap<string, string>> {
  const rows = await tx.execute<{ number: string; final: string }>(sql`
    select distinct d ->> 'number' as number, f.number as final
      from documents f
      join document_snapshots s on s.document_id = f.id
      cross join lateral jsonb_array_elements(
        case jsonb_typeof(s.content -> 'deductions') when 'array' then s.content -> 'deductions' else '[]'::jsonb end
      ) d
     where f.kind = 'final_invoice' and f.status = 'issued' and f.deleted_at is null`)

  return new Map(rows.rows.map((row) => [row.number, row.final]))
}

/**
 * The allocations on an invoice that count, oldest first: those of payments
 * that are not reversed.
 */
async function activeAllocationsOf(
  tx: TenantTransaction,
  documentId: DocumentId,
): Promise<AllocationRow[]> {
  const rows = await tx
    .select({ allocation: paymentAllocations })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.documentId, documentId), isNull(payments.reversedAt)))
    .orderBy(
      asc(paymentAllocations.allocatedOn),
      asc(paymentAllocations.createdAt),
      asc(paymentAllocations.id),
    )

  return rows.map((row) => row.allocation)
}

/**
 * What is still open on an invoice: what it billed less what its allocations
 * pay and the cash discounts granted with them (#329).
 */
async function openOf(tx: TenantTransaction, invoice: Invoice): Promise<number> {
  const allocated = (await activeAllocationsOf(tx, invoice.id)).reduce(
    (sum, row) => sum + settledBy(row),
    0,
  )

  return Math.max(invoice.content.billed.grossCents - allocated, 0)
}

/**
 * Works out the part of the invoice each allocation of it pays where a
 * payment from before #327 left it empty (migration 0167), in the order they
 * came in, and keeps it. Returns the part each allocation pays, in the order
 * of the allocations, and everything settled so far: those parts and the
 * parts the cash discounts granted with them stand for (#329).
 */
async function settledSplits(
  tx: TenantTransaction,
  invoice: Invoice,
  allocations: readonly AllocationRow[],
): Promise<{ readonly parts: BilledAmount[]; readonly settled: BilledAmount[] }> {
  const parts: BilledAmount[] = []
  const settled: BilledAmount[] = []

  for (const allocation of allocations) {
    // A release gives back a part a correction took off (#330): it counts
    // against what was settled, with the part it stands for.
    if (allocation.kind === 'release') {
      const back = negated(allocation.split as BilledAmount)

      parts.push(back)
      settled.push(back)
      continue
    }

    // What a discount granted with it stands for counts as settled like the
    // part it pays, but is no part of the allocation.
    if (allocation.discountSplit !== null) {
      settled.push(allocation.discountSplit as BilledAmount)
    }

    if (allocation.split !== null) {
      parts.push(allocation.split as BilledAmount)
      settled.push(allocation.split as BilledAmount)
      continue
    }

    // An allocation from before #327 paid the invoice as issued, before any
    // Rechnungskorrektur (#330), which came only after it.
    const split = splitOf(invoice.issuedBilled, settled, allocation.amountCents)

    await tx
      .update(paymentAllocations)
      .set({ split })
      .where(eq(paymentAllocations.id, allocation.id))
    parts.push(split)
    settled.push(split)
  }

  return { parts, settled }
}

/** Whether the business was taxed on what it received on the day of the work of an invoice. */
async function cashAccountingOf(tx: TenantTransaction, content: DocumentContent): Promise<boolean> {
  return (await parameterAt(tx, 'cash_accounting.permitted', supplyDateOf(content)))?.value === 1
}

/**
 * How an invoice is booked in the journal (#322), and whether taxed on what
 * is received, read off its own booking (#1228) by `bookedTaxationOf`. The
 * setting for the day of the work can change after the invoice was booked, as
 * a new period from a day before it; what is booked on a payment and on a
 * discount follows where the tax of the invoice is, not the setting today.
 * Where the booking does not tell, the setting decides as before; null there.
 */
async function invoiceBookingOf(
  tx: TenantTransaction,
  chart: Chart,
  documentId: DocumentId,
): Promise<{ readonly booked: boolean; readonly cashAccounting: boolean | null }> {
  const rows = await tx
    .select({
      bookedOn: journalEntries.bookedOn,
      account: journalLines.account,
      side: journalLines.side,
      cashAccounting: journalEntries.cashAccounting,
    })
    .from(journalEntries)
    .leftJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(and(eq(journalEntries.documentId, documentId), eq(journalEntries.kind, 'regular')))

  if (rows.length === 0) {
    return { booked: false, cashAccounting: null }
  }

  // Kept with the booking since #1230; one from before tells it by its lines
  // where they do.
  const kept = rows.find((row) => row.cashAccounting !== null)?.cashAccounting ?? null

  return {
    booked: true,
    cashAccounting:
      kept ??
      bookedTaxationOf(
        chart,
        rows.flatMap((row) =>
          row.account === null || (row.side !== 'debit' && row.side !== 'credit')
            ? []
            : [{ account: row.account, side: row.side, bookedOn: row.bookedOn as IsoDate }],
        ),
      ),
  }
}

// --- Booking -----------------------------------------------------------------

/** A text naming invoices by number, never the customer. */
function invoicesText(prefix: string, numbers: readonly (string | null)[]): string {
  const named = numbers.filter((number): number is string => number !== null && number !== '')

  if (named.length === 0) {
    return `${prefix}, Guthaben`
  }

  return named.length === 1
    ? `${prefix} ${named[0] ?? ''}`
    : `${prefix} ${named[0] ?? ''} und ${String(named.length - 1)} weitere`
}

/**
 * Makes an allocation to an invoice and books what it books (#327): the part
 * of the invoice it pays is worked out against the allocations before it,
 * kept with it, and booked on the first open day from its own.
 */
async function allocate(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart | null,
  payment: PaymentRow,
  invoice: Invoice,
  amountCents: number,
  on: IsoDate,
  text: string,
  key: string | null = null,
  discountCents = 0,
  /** What it gives back of releases out of the credit it is paid from (#330). */
  returned: readonly ReturnedPart[] = [],
): Promise<AllocationRow> {
  const before = (await settledSplits(tx, invoice, await activeAllocationsOf(tx, invoice.id)))
    .settled
  const split = splitOf(invoice.content.billed, before, amountCents)
  // The discount settles the rest of the invoice (#329), so its part is what
  // is left once this amount is paid.
  const discountSplit =
    discountCents === 0 ? null : splitOf(invoice.content.billed, [...before, split], discountCents)
  const [row] = await tx
    .insert(paymentAllocations)
    .values({
      ...(key === null ? {} : { id: key as never }),
      tenantId,
      paymentId: payment.id,
      kind: 'invoice',
      documentId: invoice.id,
      amountCents,
      allocatedOn: on,
      split,
      discountCents,
      discountSplit,
      returnedSplit: returnedSplitOf(returned),
      ...(returned.length === 0 ? {} : { createdAt: asWritten }),
    })
    .onConflictDoNothing({ target: paymentAllocations.id })
    .returning()

  if (!row) {
    // Only a key can be taken: the payment is locked, so the same request
    // cannot write it at the same moment.
    throw new PaymentRefused(
      'Aus diesem Formular ist schon etwas anderes erfasst worden. Bitte die Seite neu laden.',
    )
  }

  if (chart !== null) {
    await bookAllocation(tx, tenantId, chart, row, invoice, split, text, discountSplit, returned)
  }

  return row
}

/**
 * How an allocation to an invoice books, by `allocationBookingOf` (#327),
 * with the facts it goes by. Without a chart the invoice has no booking.
 */
async function allocationBookingFor(
  tx: TenantTransaction,
  chart: Chart | null,
  invoice: Invoice,
): Promise<{
  readonly booking: AllocationBooking
  readonly invoiceBooked: boolean
  readonly cashAccounting: boolean
}> {
  const invoiceBooking =
    chart === null
      ? { booked: false, cashAccounting: null }
      : await invoiceBookingOf(tx, chart, invoice.id)
  const cashAccounting =
    invoiceBooking.cashAccounting ?? (await cashAccountingOf(tx, invoice.content))

  return {
    booking: allocationBookingOf({
      kind: invoice.kind,
      taxTreatment: invoice.content.taxTreatment,
      booked: invoiceBooking.booked,
      cashAccounting,
    }),
    invoiceBooked: invoiceBooking.booked,
    cashAccounting,
  }
}

/**
 * How `amountCents` given back out of the credit of a payment is shared out
 * over its releases (#330), the first written first, where `usedUpCents` of
 * them went back before. Each part is the share of its release worked out from
 * what was used up, so the parts of one release add up to it exactly. The VAT
 * return finds by it which part belongs to which invoice (#342).
 */
export function sharesOfReleases<Release extends { readonly split: BilledAmount }>(
  releases: readonly Release[],
  usedUpCents: number,
  amountCents: number,
): readonly { readonly release: Release; readonly split: BilledAmount }[] {
  let usedUp = usedUpCents
  let rest = amountCents

  return releases.flatMap((release) => {
    const whole = release.split
    const before = Math.min(usedUp, whole.grossCents)
    const taken = Math.min(rest, whole.grossCents - before)

    usedUp -= before
    rest -= taken

    return taken <= 0
      ? []
      : [
          {
            release,
            split: addSplits(
              receivedShare(whole, before + taken),
              negated(receivedShare(whole, before)),
            ),
          },
        ]
  })
}

/** A part of a release a refund or a setting off gives back, as its invoice books it. */
interface ReturnedPart {
  readonly booking: AllocationBooking
  readonly taxTreatment: TaxTreatment
  readonly split: BilledAmount
}

/**
 * What a refund or a setting off of `amountCents` out of the credit of a
 * payment gives back of its releases (#330). Where their invoice owes its tax
 * with the payment, under cash accounting or as a progress invoice, a payment
 * made the tax of the part it paid due, and the correction took that part off
 * the tax not due; the tax comes off only with the money going back (section
 * 17 (1) UStG), so the part moves it back. Of an invoice booked before the
 * chart its revenue came with the payment, and goes back the same way. Where
 * the tax went with the work, the correction took it off already, and the
 * part books nothing.
 *
 * The releases go first, in the order they were written; what earlier
 * refunds and settings off gave back of them is used up. Each part is the
 * share of its release, worked out from what was used up before, so the
 * parts of one release add up to it exactly. Worked out without a chart too,
 * so that what was used up stays the same once one is chosen.
 */
async function returnedOf(
  tx: TenantTransaction,
  chart: Chart | null,
  paymentId: string,
  amountCents: number,
): Promise<ReturnedPart[]> {
  const releases = await tx
    .select({ documentId: paymentAllocations.documentId, split: paymentAllocations.split })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.paymentId, paymentId as never),
        eq(paymentAllocations.kind, 'release'),
      ),
    )
    // `id` is a UUIDv7 drawn when the row is written, under the lock of the
    // payment: the order of writing, which a time of the transaction is not.
    .orderBy(asc(paymentAllocations.id))

  if (releases.length === 0) {
    return []
  }

  const [given] = await tx
    .select({
      cents: sql<string>`coalesce(sum((${paymentAllocations.returnedSplit} ->> 'grossCents')::bigint), 0)`,
    })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, paymentId as never))
  const found: {
    readonly invoice: Exclude<Awaited<ReturnType<typeof invoiceFor>>, string>
    readonly split: BilledAmount
  }[] = []

  for (const release of releases) {
    const invoice = release.documentId === null ? null : await invoiceFor(tx, release.documentId)

    if (invoice !== null && typeof invoice !== 'string' && release.split !== null) {
      found.push({ invoice, split: release.split as BilledAmount })
    }
  }

  const parts: ReturnedPart[] = []

  for (const { release, split } of sharesOfReleases(
    found,
    Number(given?.cents ?? 0),
    amountCents,
  )) {
    // Also once a final invoice took the progress invoice off (#1255): the
    // final invoice takes off what the corrected progress invoice asks for and
    // moves none of the tax the payment made due on the part given back; that
    // tax goes back with the money, as before. A progress invoice with a
    // release has the bookings of its payments left standing by the final
    // invoice (`paidAfterTheWork`), so nothing else moves it.
    const { booking } = await allocationBookingFor(tx, chart, release.invoice)

    parts.push({ booking, taxTreatment: release.invoice.content.taxTreatment, split })
  }

  return parts
}

/**
 * When an allocation that gives back was written, and not when its request
 * began: the payment is locked by then, so this runs in the order in which the
 * releases were used up, which the VAT return goes by (`givenBackOf`).
 */
const asWritten = sql<Date>`clock_timestamp()`

/** The parts given back as one, to keep at the allocation; null for none. */
function returnedSplitOf(parts: readonly ReturnedPart[]): BilledAmount | null {
  return parts.length === 0 ? null : parts.map((part) => part.split).reduce(addSplits)
}

/**
 * What giving back the parts of releases books: the allocation to their
 * invoice turned round, the tax from due back to not due, or the revenue the
 * payment brought back off.
 */
function returnedPosting(
  chart: Chart,
  parts: readonly ReturnedPart[],
  booked: { readonly bookedOn: IsoDate; readonly documentDate: IsoDate; readonly text: string },
): ReturnType<typeof allocationPosting> {
  return parts.reduce<ReturnType<typeof allocationPosting>>(
    (sum, part) =>
      combinedPosting(
        sum,
        allocationPosting(chart, {
          booking: part.booking,
          taxTreatment: part.taxTreatment,
          split: negated(part.split),
          ...booked,
        }),
      ),
    null,
  )
}

async function bookAllocation(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  allocation: AllocationRow,
  invoice: Invoice,
  split: BilledAmount,
  text: string,
  /** The part a cash discount granted with it stands for (#329), or null. */
  discountSplit: BilledAmount | null = null,
  /** What it gives back of releases out of the credit it is paid from (#330). */
  returned: readonly ReturnedPart[] = [],
): Promise<void> {
  const { booking, invoiceBooked, cashAccounting } = await allocationBookingFor(tx, chart, invoice)
  const bookedOn = await firstOpenDayFrom(tx, chart, allocation.allocatedOn as IsoDate)
  const documentDate = allocation.allocatedOn as IsoDate
  // One booking per allocation, so that reversing the payment reverses each
  // exactly: a discount granted with it and the tax a release gives back go
  // into the same one.
  const draft = combinedPosting(
    returnedPosting(chart, returned, { bookedOn, documentDate, text }),
    combinedPosting(
      allocationPosting(chart, {
        booking,
        taxTreatment: invoice.content.taxTreatment,
        split,
        bookedOn,
        documentDate,
        text,
      }),
      discountSplit === null
        ? null
        : cashDiscountPosting(chart, {
            invoiceBooked,
            // A progress invoice keeps its tax as not due until it is paid
            // (section 13 (1) no. 1 a sentence 4 UStG): the tax of a discount
            // on it never fell due and comes off there, as under cash
            // accounting (#1226).
            cashAccounting: cashAccounting || invoice.kind === 'progress_invoice',
            taxTreatment: invoice.content.taxTreatment,
            split: discountSplit,
            bookedOn,
            documentDate,
            text: `${text} mit Skonto`,
          }),
    ),
  )

  if (draft !== null) {
    await book(tx, {
      tenantId,
      chart,
      draft,
      paymentId: allocation.paymentId,
      allocationId: allocation.id,
    })
  }
}

/**
 * Whether what is set off or paid back from a payment on a day would stand in
 * the journal before the payment itself, and the sentence if so. A payment is
 * booked from the day it came in on, so this never happens to one recorded
 * the usual way; a payment in cash that the cancellation of a final invoice
 * recorded again (#336) keeps the day it came in on and is booked from the
 * day of the cancellation, and its credit goes nowhere before that day.
 */
async function beforeItsBooking(
  tx: TenantTransaction,
  paymentId: string,
  on: IsoDate,
): Promise<string | null> {
  const chart = await chosenChartOf(tx)

  if (chart === null) {
    return null
  }

  const [receipt] = await tx
    .select({ bookedOn: journalEntries.bookedOn })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.paymentId, paymentId as never),
        isNull(journalEntries.allocationId),
        eq(journalEntries.kind, 'regular'),
      ),
    )
    .orderBy(asc(journalEntries.year), asc(journalEntries.number))
    .limit(1)

  if (!receipt || (await firstOpenDayFrom(tx, chart, on)) >= receipt.bookedOn) {
    return null
  }

  const [year, month, day] = receipt.bookedOn.split('-')

  return `Die Zahlung ist erst ab dem ${day ?? ''}.${month ?? ''}.${year ?? ''} gebucht; ihr Guthaben geht frühestens an diesem Tag weiter.`
}

async function bookReceipt(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  payment: PaymentRow,
  text: string,
  /** Booked from this day instead of the day it came in on (#336). */
  bookedFrom?: IsoDate,
): Promise<void> {
  const draft = receiptPosting(chart, {
    bookedOn: await firstOpenDayFrom(tx, chart, bookedFrom ?? (payment.receivedOn as IsoDate)),
    documentDate: payment.receivedOn as IsoDate,
    amountCents: payment.amountCents,
    account: payment.account as PaymentAccount,
    text,
  })

  await book(tx, { tenantId, chart, draft, paymentId: payment.id })
}

// --- Recording ---------------------------------------------------------------

/** A payment with where it went. */
export interface RecordedPayment {
  readonly payment: Payment
  readonly allocations: readonly PaymentAllocation[]
}

function supersededSentence(final: string, number: string | null, what: string): string {
  return (
    `Die Schlussrechnung ${final} zieht die Rechnung ${number ?? ''} ab und fordert ihren ` +
    `Rest. ${what} geht deshalb an die Schlussrechnung.`
  )
}

/**
 * Records a payment of a customer and spreads it over open invoices of the
 * same customer (#327); what is left over becomes the customer's credit.
 *
 * Refused, with the sentence the form would show, when it is no payment the
 * domain accepts, when an invoice takes no payment, belongs to another
 * customer, is taken off by a final invoice, or is not open for that much.
 * The invoices are locked in the order of their keys, so that two payments on
 * the same invoices wait for each other in a line and never in a circle.
 *
 * Booked when the business keeps a journal (#321): the money bank to
 * receivables, then what each allocation books. Recorded before the business
 * chose its chart, it stays outside the journal, as the documents from then do.
 */
export async function recordPayment(
  tx: TenantTransaction,
  tenantId: TenantId,
  input: {
    readonly customerId: unknown
    readonly amountCents: unknown
    readonly receivedOn: unknown
    readonly shares: unknown
    readonly key?: unknown
  },
  today: IsoDate,
  /** What else the key is the key of: the invoice at whose card it was sent. */
  keyScope = '',
  /**
   * The account the money came in on. The cash and money in transit only
   * from the cash book (#336), which writes its line in the same transaction.
   */
  account: PaymentAccount = 'bank',
  /**
   * Money already in hand (#336): cash a technician took at a job, or a
   * payment the cancellation of a final invoice records again. It is no new
   * money a customer could be refused, so a customer restricted on a request
   * for deletion or marked deleted gets it as credit all the same, which is
   * then only paid back to him. Recorded again, it keeps the day it came in
   * on, which a discount asks about later, and is booked from `bookedFrom`,
   * the day of the cancellation, so that the journal moves nothing before.
   * With `upToOpen` a share puts on its invoice no more than is open, worked
   * out under the lock of the invoice, and the rest is credit (#1289).
   */
  recordedAgain: { readonly bookedFrom?: IsoDate; readonly upToOpen?: boolean } | null = null,
): Promise<RecordedPayment> {
  const key = requestKey(input.key, tenantId, keyScope)
  const problem = paymentProblem(input, today)

  if (problem !== null) {
    throw new PaymentRefused(problem)
  }

  const amountCents = input.amountCents as number
  const receivedOn = input.receivedOn as IsoDate
  const sharesTrouble = sharesProblem(amountCents, input.shares)

  if (sharesTrouble !== null) {
    throw new PaymentRefused(sharesTrouble)
  }

  if (typeof input.customerId !== 'string' || input.customerId === '') {
    throw new PaymentRefused('Zu einer Zahlung gehört der Kunde, der gezahlt hat.')
  }

  if (!isUuid(input.customerId)) {
    throw new PaymentRefused('Diesen Kunden gibt es nicht.')
  }

  // Held while the payment is written, before any invoice, the order in which
  // deleting a customer locks: a deletion at the same moment waits for the
  // payment and then sees its credit, or the payment waits and finds the
  // customer gone. A key share, so that an ordinary change to the customer
  // does not wait for it; deleting locks the row for update, which does.
  const [customer] = await tx
    .select({ id: customers.id, deletedAt: customers.deletedAt })
    .from(customers)
    .where(eq(customers.id, input.customerId as CustomerId))
    .for('key share')

  if (!customer) {
    throw new PaymentRefused('Diesen Kunden gibt es nicht.')
  }

  // In the order of the keys of the invoices, as the database orders them,
  // so that two payments lock them in the same order.
  const shares = (input.shares as readonly Share[])
    .map((share) => ({ ...share, documentId: share.documentId.toLowerCase() }))
    .sort((left, right) =>
      left.documentId < right.documentId ? -1 : left.documentId > right.documentId ? 1 : 0,
    )
  const invoices: Invoice[] = []

  for (const share of shares) {
    const invoice = isUuid(share.documentId)
      ? await invoiceFor(tx, share.documentId, { lock: true })
      : 'Diesen Beleg gibt es nicht.'

    if (typeof invoice === 'string') {
      throw new PaymentRefused(invoice)
    }

    // Checked against the invoice as the database found it: one key may be
    // written in more than one way.
    if (invoices.some((before) => before.id === invoice.id)) {
      throw new PaymentRefused('Jede Rechnung steht in der Verteilung nur einmal.')
    }

    if (invoice.customerId !== customer.id) {
      throw new PaymentRefused(
        `Die Rechnung ${invoice.number ?? ''} gehört zu einem anderen Kunden.`,
      )
    }

    invoices.push(invoice)
  }

  // Sent again after a lost answer: what the first request wrote. Asked with
  // the invoices locked, so that the same request sent while the first still
  // ran waits for it and finds it, instead of finding the invoices paid.
  const replay =
    key === null
      ? null
      : await earlierPayment(
          tx,
          key,
          { customerId: customer.id, amountCents, receivedOn, account },
          spreadAs(shares),
        )

  if (replay !== null) {
    return replay
  }

  // After the replay: a payment written before its customer was marked deleted
  // or restricted is answered as it stands, and only a new credit is refused.
  // Money already received and recorded again (#336) is none.
  const spread = shares.reduce((sum, share) => sum + share.amountCents, 0)

  if (recordedAgain === null && spread < amountCents) {
    // What an issued invoice of a customer marked deleted still asks for is
    // paid all the same. One deleted on a request for deletion has no invoice
    // left to pay: its documents went with it.
    if (customer.deletedAt !== null) {
      throw new PaymentRefused(
        'Ein Kunde, der als gelöscht markiert ist, bekommt kein neues Guthaben. Erfasst wird höchstens, was seine Rechnungen noch fordern. Ist mehr Geld eingegangen, bitte den Kunden neu anlegen und den Rest bei ihm erfassen.',
      )
    }

    // Restricted on a request for deletion (Art. 18 DSGVO), a customer's
    // credit is only paid back to him (#1169): a new one would be money taken
    // only to be sent back, and it would hold the customer until it is. What
    // its invoices ask for is paid.
    if (await customerRestricted(tx, customer.id)) {
      throw new PaymentRefused(
        'Ein Kunde, der nach einer Löschanfrage gesperrt ist, bekommt kein neues Guthaben. Erfasst wird höchstens, was seine Rechnungen noch fordern.',
      )
    }
  }

  for (const [index, share] of shares.entries()) {
    const invoice = invoices[index] as Invoice
    const final = await supersededBy(tx, invoice.number)

    if (final !== null) {
      throw new PaymentRefused(supersededSentence(final, invoice.number, 'Die Zahlung'))
    }

    const open = await openOf(tx, invoice)

    if (share.openCents !== undefined && share.openCents !== open) {
      throw new PaymentRefused(
        `Auf der Rechnung ${invoice.number ?? ''} ist inzwischen ein anderer Betrag offen, ` +
          `${euros(open)}. Bitte noch einmal ansehen und dann buchen.`,
      )
    }

    // Cash in hand of a restricted customer (#1289): what goes beyond the
    // invoice is credit. An invoice paid off in the meantime is refused below
    // like for anybody else: the office chose it, and chooses again.
    const asked =
      recordedAgain?.upToOpen === true && share.amountCents > open && open > 0
        ? { ...share, amountCents: open }
        : share

    shares[index] = asked

    if (asked.amountCents > open) {
      throw new PaymentRefused(
        `So viel fordert die Rechnung ${invoice.number ?? ''} nicht mehr. Offen ist noch ` +
          `${euros(open)}.`,
      )
    }

    // A cash discount (#329) the invoice offered on the day the money came
    // in, and that settles it together with the amount.
    const discount = cashDiscountRefusal(
      { number: invoice.number, paymentTerm: invoice.content.paymentTerm },
      {
        receivedOn,
        amountCents: asked.amountCents,
        discountCents: asked.discountCents ?? 0,
        openCents: open,
        ...(await earlierOf(tx, invoice)),
      },
      await holidayOf(tx),
    )

    if (discount !== null) {
      throw new PaymentRefused(discount)
    }
  }

  const chart = await chosenChartOf(tx)
  const [payment] = await tx
    .insert(payments)
    .values({
      ...(key === null ? {} : { id: key as never }),
      tenantId,
      customerId: customer.id,
      amountCents,
      receivedOn,
      account,
      journal: chart === null ? 'outside' : 'booked',
    })
    .onConflictDoNothing({ target: payments.id })
    .returning()

  if (!payment) {
    // The same request at the same moment wrote it first, or the key is taken.
    const same =
      key === null
        ? null
        : await earlierPayment(
            tx,
            key,
            { customerId: customer.id, amountCents, receivedOn, account },
            spreadAs(shares),
          )

    if (same !== null) {
      return same
    }

    throw new PaymentRefused(
      'Aus diesem Formular ist schon eine andere Zahlung erfasst worden. Bitte die Seite neu laden.',
    )
  }

  if (chart !== null) {
    await bookReceipt(
      tx,
      tenantId,
      chart,
      payment,
      invoicesText(
        'Zahlung',
        invoices.map((invoice) => invoice.number),
      ),
      recordedAgain?.bookedFrom,
    )
  }

  const allocations: AllocationRow[] = []

  for (const [index, share] of shares.entries()) {
    const invoice = invoices[index] as Invoice

    allocations.push(
      await allocate(
        tx,
        tenantId,
        chart,
        payment,
        invoice,
        share.amountCents,
        receivedOn,
        `Zahlung ${invoice.number ?? ''}`,
        null,
        share.discountCents ?? 0,
      ),
    )
  }

  return { payment: asPayment(payment), allocations: allocations.map(asAllocation) }
}

/**
 * What the payments still standing did at an invoice, as the cash discount
 * (#329) asks it: the last day something of it came in on, or null when
 * nothing did, and how much discount they granted.
 */
async function earlierOf(
  tx: TenantTransaction,
  invoice: Invoice,
): Promise<{ readonly paidLastOn: IsoDate | null; readonly grantedCents: number }> {
  const rows = await activeAllocationsOf(tx, invoice.id)
  // The day the money came in, not the day it went to the invoice: credit
  // that came in on time and was set off later was paid on time.
  const received = await tx
    .select({ receivedOn: payments.receivedOn })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(
        eq(paymentAllocations.documentId, invoice.id),
        eq(paymentAllocations.kind, 'invoice'),
        isNull(payments.reversedAt),
      ),
    )
  const days = received.map((row) => row.receivedOn as IsoDate)

  return {
    paidLastOn: days.length === 0 ? null : days.reduce((last, day) => (day > last ? day : last)),
    grantedCents: rows.reduce((sum, row) => sum + row.discountCents, 0),
  }
}

/**
 * Whether a day is a public holiday where the business is, for the last day
 * of a cash discount (#329). Without a state set no day is one, and only the
 * weekend moves the day.
 */
async function holidayOf(tx: TenantTransaction): Promise<(on: IsoDate) => boolean> {
  return holidaysOf(await holidaySettingOf(tx))
}

/**
 * Records a payment at one invoice, as the card at the invoice does since
 * #189: as far as the invoice is open it pays the invoice, and what is more
 * becomes the customer's credit (decided by Moritz on 30.11.2026).
 */
export async function recordPaymentOn(
  tx: TenantTransaction,
  tenantId: TenantId,
  documentId: DocumentId,
  payment: {
    readonly amountCents: unknown
    readonly receivedOn: unknown
    readonly key?: unknown
    /** A cash discount the customer took (#329), checked by `recordPayment`. */
    readonly discountCents?: unknown
  },
  today: IsoDate,
): Promise<RecordedPayment> {
  const problem = paymentProblem(payment, today)

  if (problem !== null) {
    throw new PaymentRefused(problem)
  }

  // Its customer first, as recording a payment and deleting a customer lock
  // it, then the invoice, locked here already, so that the open amount read
  // below is the one the payment is then checked against.
  const [owner] = await tx
    .select({ customerId: documents.customerId })
    .from(documents)
    .where(eq(documents.id, documentId))

  if (owner) {
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, owner.customerId))
      .for('key share')
  }

  const invoice = await invoiceFor(tx, documentId, { lock: true })

  if (typeof invoice === 'string') {
    throw new PaymentRefused(invoice)
  }

  // The cash discount the customer took (#329), read before a request sent
  // again is told apart: the same key with another discount is another
  // payment, not the one written.
  const discountCents =
    payment.discountCents === undefined || payment.discountCents === null
      ? 0
      : payment.discountCents

  if (
    discountCents !== 0 &&
    (typeof discountCents !== 'number' || !Number.isSafeInteger(discountCents) || discountCents < 0)
  ) {
    throw new PaymentRefused('Das Skonto ist ein Betrag in Euro und Cent.')
  }

  if (discountCents > largestPaymentCents) {
    throw new PaymentRefused(amountTooLarge)
  }

  const discount = discountCents as number

  // Sent again after a lost answer: what the first request wrote, before the
  // part on the invoice is worked out from what is open now, which that
  // first request made less.
  const key = requestKey(payment.key, tenantId, invoice.id)
  const replay =
    key === null
      ? null
      : await earlierPayment(
          tx,
          key,
          {
            customerId: invoice.customerId,
            amountCents: payment.amountCents as number,
            receivedOn: payment.receivedOn as IsoDate,
          },
          // The key is this invoice's: the first request went here, or all
          // of it became credit because the invoice asked for nothing.
          // With the discount it took: all of it credit took none.
          (first) =>
            first.every((allocation) => allocation.documentId === invoice.id) &&
            first.reduce((sum, allocation) => sum + allocation.discountCents, 0) === discount,
        )

  if (replay !== null) {
    return replay
  }

  const final = await supersededBy(tx, invoice.number)

  if (final !== null) {
    throw new PaymentRefused(supersededSentence(final, invoice.number, 'Die Zahlung'))
  }

  // With a cash discount (#329) the payment pays what is open less the
  // discount, and the discount the rest: the two settle the invoice exactly.
  // Judged on the whole payment before anything is spread. Cut to what is
  // open now, a payment the card worked out for an amount that changed since
  // would settle the invoice anyway and leave the difference as credit
  // nobody confirmed; a discount larger than what is open would turn the
  // whole payment into credit.
  const open = await openOf(tx, invoice)
  const onInvoice = Math.min(open - discount, payment.amountCents as number)

  if (discount > 0 && (payment.amountCents as number) + discount !== open) {
    throw new PaymentRefused(
      cashDiscountRefusal(
        { number: invoice.number, paymentTerm: invoice.content.paymentTerm },
        {
          receivedOn: payment.receivedOn as IsoDate,
          amountCents: payment.amountCents as number,
          discountCents: discount,
          openCents: open,
          ...(await earlierOf(tx, invoice)),
        },
        await holidayOf(tx),
      ) ??
        `Skonto gibt es nur, wenn die Zahlung die Rechnung ${invoice.number ?? ''} damit ausgleicht.`,
    )
  }

  return recordPayment(
    tx,
    tenantId,
    {
      customerId: invoice.customerId,
      amountCents: payment.amountCents,
      receivedOn: payment.receivedOn,
      shares:
        onInvoice > 0
          ? [
              discount === 0
                ? { documentId: invoice.id, amountCents: onInvoice }
                : { documentId: invoice.id, amountCents: onInvoice, discountCents: discount },
            ]
          : [],
      key: payment.key,
    },
    today,
    invoice.id,
  )
}

/** The invoices a payment went to, by key. */
async function invoicesOf(tx: TenantTransaction, paymentId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: paymentAllocations.documentId })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, paymentId as never))

  return rows
    .map((row) => row.id as string | null)
    .filter((id): id is string => id !== null)
    .sort()
}

/** Locks the invoices a payment went to, in the order of their keys, and returns them. */
async function lockInvoicesOf(tx: TenantTransaction, paymentId: string): Promise<string[]> {
  const ids = await invoicesOf(tx, paymentId)

  if (ids.length > 0) {
    await tx
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.id, ids as DocumentId[]))
      .orderBy(asc(documents.id))
      .for('update')
  }

  return ids
}

/**
 * A payment locked for the rest of the transaction, with what it still holds
 * as credit. A reversed one too: a request sent again after a lost answer
 * finds what it wrote before the reversal; the caller refuses anything new.
 */
export async function lockedPayment(
  tx: TenantTransaction,
  paymentId: string,
): Promise<{ readonly payment: PaymentRow; readonly creditCents: number }> {
  // Without the key: what changes on a payment is its reversal and the state
  // of its booking, never its key, and a booking that names the payment,
  // written by issuing or cancelling a final invoice after its first write,
  // checks the key without waiting for this lock (#327).
  const [payment] = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId as never))
    .for('no key update')

  if (!payment) {
    throw new PaymentRefused('Diese Zahlung gibt es nicht.')
  }

  const [taken] = await tx
    // A release gives back what a correction took off (#330).
    .select({ cents: sql<string>`coalesce(sum(${takenSql}), 0)` })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, payment.id))

  return { payment, creditCents: payment.amountCents - Number(taken?.cents ?? 0) }
}

/**
 * Said where a credit of a customer restricted on a request for deletion
 * would be set off (#1169): it is paid back, or its payment reversed where
 * it was entered wrong, so that the business owes him nothing and nothing
 * holds him from deletion.
 */
export const restrictedCreditSentence =
  'Der Kunde ist nach einer Löschanfrage gesperrt. Sein Guthaben wird zurückgezahlt oder mit einer Forderung an ihn verrechnet, nicht mit einer Rechnung.'

function creditSentence(creditCents: number): string {
  return creditCents === 0
    ? 'Aus dieser Zahlung ist kein Guthaben mehr da.'
    : `So viel Guthaben ist aus dieser Zahlung nicht mehr da. Es sind noch ${euros(creditCents)}.`
}

/**
 * Sets a credit off against an open invoice of the same customer (#327), on
 * a day. Under cash accounting, and for a progress invoice, the tax on that
 * part falls due on that day.
 */
export async function setOffCredit(
  tx: TenantTransaction,
  tenantId: TenantId,
  paymentId: string,
  input: {
    readonly documentId: unknown
    readonly amountCents: unknown
    readonly on: unknown
    readonly key?: unknown
  },
  today: IsoDate,
): Promise<PaymentAllocation> {
  const key = requestKey(input.key, tenantId)
  // The invoice before the payment, the order in which every other write
  // locks them; the other way round, issuing a final invoice at the same
  // moment would wait for it in a circle.
  const invoice =
    typeof input.documentId === 'string' && isUuid(input.documentId)
      ? await invoiceFor(tx, input.documentId, { lock: true })
      : 'Diesen Beleg gibt es nicht.'
  const { payment, creditCents } = await lockedPayment(tx, paymentId)
  // Sent again after a lost answer: what the first request wrote.
  const replay =
    key === null
      ? null
      : await earlierAllocation(tx, key, {
          paymentId: payment.id,
          kind: 'invoice',
          documentId: typeof invoice === 'string' ? null : invoice.id,
          amountCents: input.amountCents,
          allocatedOn: input.on,
        })

  if (replay !== null) {
    return replay
  }

  if (payment.reversedAt !== null) {
    throw new PaymentRefused('Die Zahlung ist storniert.')
  }

  if (await customerRestricted(tx, payment.customerId)) {
    throw new PaymentRefused(restrictedCreditSentence)
  }

  const dayTrouble =
    creditDayProblem(input.on, payment.receivedOn as IsoDate, today) ??
    (await beforeItsBooking(tx, payment.id, input.on as IsoDate))

  if (dayTrouble !== null) {
    throw new PaymentRefused(dayTrouble)
  }

  const sharesTrouble = sharesProblem(creditCents, [
    { documentId: input.documentId, amountCents: input.amountCents },
  ])

  if (sharesTrouble !== null) {
    throw new PaymentRefused(
      sharesTrouble === 'Verteilt ist mehr, als eingegangen ist.'
        ? creditSentence(creditCents)
        : sharesTrouble,
    )
  }

  if (typeof invoice === 'string') {
    throw new PaymentRefused(invoice)
  }

  if (invoice.customerId !== payment.customerId) {
    throw new PaymentRefused(
      `Die Rechnung ${invoice.number ?? ''} gehört zu einem anderen Kunden als das Guthaben.`,
    )
  }

  const final = await supersededBy(tx, invoice.number)

  if (final !== null) {
    throw new PaymentRefused(supersededSentence(final, invoice.number, 'Das Guthaben'))
  }

  const binding = await bindingProblem(tx, payment.id, invoice)

  if (binding !== null) {
    throw new PaymentRefused(binding)
  }

  const open = await openOf(tx, invoice)
  const amountCents = input.amountCents as number

  if (amountCents > open) {
    throw new PaymentRefused(
      `So viel fordert die Rechnung ${invoice.number ?? ''} nicht mehr. Offen ist noch ${euros(open)}.`,
    )
  }

  const chart = await chosenChartOf(tx)
  const row = await allocate(
    tx,
    tenantId,
    chart,
    payment,
    invoice,
    amountCents,
    input.on as IsoDate,
    `Verrechnung Guthaben, ${invoice.number ?? ''}`,
    key,
    0,
    await returnedOf(tx, chart, payment.id, amountCents),
  )

  return asAllocation(row)
}

/**
 * Records that a credit was paid back to the customer (#327), from the bank,
 * on a day. OpenGewerk transfers nothing itself; this records the transfer
 * that went out.
 */
export async function refundCredit(
  tx: TenantTransaction,
  tenantId: TenantId,
  paymentId: string,
  input: { readonly amountCents: unknown; readonly on: unknown; readonly key?: unknown },
  today: IsoDate,
): Promise<PaymentAllocation> {
  const key = requestKey(input.key, tenantId)
  const { payment, creditCents } = await lockedPayment(tx, paymentId)
  // Sent again after a lost answer: what the first request wrote.
  const replay =
    key === null
      ? null
      : await earlierAllocation(tx, key, {
          paymentId: payment.id,
          kind: 'refund',
          documentId: null,
          amountCents: input.amountCents,
          allocatedOn: input.on,
        })

  if (replay !== null) {
    return replay
  }

  if (payment.reversedAt !== null) {
    throw new PaymentRefused('Die Zahlung ist storniert.')
  }

  const dayTrouble =
    creditDayProblem(input.on, payment.receivedOn as IsoDate, today) ??
    (await beforeItsBooking(tx, payment.id, input.on as IsoDate))

  if (dayTrouble !== null) {
    throw new PaymentRefused(dayTrouble)
  }

  const amountCents = input.amountCents

  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents <= 0) {
    throw new PaymentRefused('Der Betrag ist ein Betrag in Euro und Cent über null.')
  }

  if (amountCents > creditCents) {
    throw new PaymentRefused(creditSentence(creditCents))
  }

  const on = input.on as IsoDate
  const chart = await chosenChartOf(tx)
  const returned = await returnedOf(tx, chart, payment.id, amountCents)
  const [row] = await tx
    .insert(paymentAllocations)
    .values({
      ...(key === null ? {} : { id: key as never }),
      tenantId,
      paymentId: payment.id,
      kind: 'refund',
      amountCents,
      allocatedOn: on,
      returnedSplit: returnedSplitOf(returned),
      ...(returned.length === 0 ? {} : { createdAt: asWritten }),
    })
    .onConflictDoNothing({ target: paymentAllocations.id })
    .returning()

  if (!row) {
    throw new PaymentRefused(
      'Aus diesem Formular ist schon etwas anderes erfasst worden. Bitte die Seite neu laden.',
    )
  }

  if (chart !== null) {
    const booked = {
      bookedOn: await firstOpenDayFrom(tx, chart, on),
      documentDate: on,
      text: 'Rückzahlung Guthaben',
    }
    // One booking: the money going out, and the tax a release gives back.
    const draft = combinedPosting(
      returnedPosting(chart, returned, booked),
      refundPosting(chart, { ...booked, amountCents }),
    )

    if (draft !== null) {
      await book(tx, { tenantId, chart, draft, paymentId: payment.id, allocationId: row.id })
    }
  }

  return asAllocation(row)
}

/**
 * Sets a credit of the customer off against a claim on him (#1318): the
 * refund that stayed when the cash book reversed its payment. Both stand in
 * the receivables, so nothing is booked but the part of releases the credit
 * gives back, as for a refund. Taken also for a customer restricted on a
 * request for deletion: it settles what the two owe each other and asks for
 * nothing new about him.
 */
export async function setOffClaim(
  tx: TenantTransaction,
  tenantId: TenantId,
  paymentId: string,
  input: {
    readonly claimPaymentId: unknown
    readonly amountCents: unknown
    readonly on: unknown
    readonly key?: unknown
  },
  today: IsoDate,
): Promise<PaymentAllocation> {
  const key = requestKey(input.key, tenantId)

  if (typeof input.claimPaymentId !== 'string' || !isUuid(input.claimPaymentId)) {
    throw new PaymentRefused('Diese Forderung gibt es nicht.')
  }

  // The credit before the claim, as the rebooking after the cancellation of
  // a final invoice holds the old payment when it covers its claims again: a
  // reversed payment is never a credit, so every set-off locks in that order.
  // Only a claim is locked, so that two that name each other's credit as a
  // claim do not lock in a circle, and none from a reversed payment, which is
  // refused below: two claims that name each other would close one.
  const { payment, creditCents } = await lockedPayment(tx, paymentId)
  const named = tx
    .select()
    .from(payments)
    .where(and(eq(payments.id, input.claimPaymentId as never), eq(payments.refundsKept, true)))
  const [claimed] = await (payment.reversedAt === null ? named.for('no key update') : named)
  // Sent again after a lost answer: what the first request wrote.
  const replay =
    key === null
      ? null
      : await earlierAllocation(tx, key, {
          paymentId: payment.id,
          kind: 'claim',
          documentId: null,
          amountCents: input.amountCents,
          allocatedOn: input.on,
          // As the database names it, so that the case of a key does not count.
          claimPaymentId: claimed?.id ?? input.claimPaymentId,
        })

  if (replay !== null) {
    return replay
  }

  if (payment.reversedAt !== null) {
    throw new PaymentRefused('Die Zahlung ist storniert.')
  }

  if (!claimed) {
    throw new PaymentRefused('Diese Forderung gibt es nicht.')
  }

  if (claimed.customerId !== payment.customerId) {
    throw new PaymentRefused('Die Forderung gehört zu einem anderen Kunden als das Guthaben.')
  }

  const dayTrouble =
    creditDayProblem(input.on, payment.receivedOn as IsoDate, today) ??
    (await beforeItsBooking(tx, payment.id, input.on as IsoDate)) ??
    // The claim came with the reversal: covered before it, there was none.
    (claimed.reversedOn !== null && (input.on as IsoDate) < claimed.reversedOn
      ? 'Der Tag darf nicht vor dem Storno liegen, aus dem die Forderung stammt.'
      : null)

  if (dayTrouble !== null) {
    throw new PaymentRefused(dayTrouble)
  }

  const amountCents = input.amountCents

  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents <= 0) {
    throw new PaymentRefused('Der Betrag ist ein Betrag in Euro und Cent über null.')
  }

  if (amountCents > creditCents) {
    throw new PaymentRefused(creditSentence(creditCents))
  }

  const [claim] = await claimsOf(tx, undefined, claimed.id)
  const openCents = claim?.openCents ?? 0

  if (amountCents > openCents) {
    throw new PaymentRefused(
      openCents === 0
        ? 'Diese Forderung ist schon gedeckt.'
        : `So viel ist von der Forderung nicht mehr offen. Offen ist noch ${euros(openCents)}.`,
    )
  }

  const on = input.on as IsoDate
  const chart = await chosenChartOf(tx)
  const returned = await returnedOf(tx, chart, payment.id, amountCents)
  const [row] = await tx
    .insert(paymentAllocations)
    .values({
      ...(key === null ? {} : { id: key as never }),
      tenantId,
      paymentId: payment.id,
      kind: 'claim',
      amountCents,
      allocatedOn: on,
      claimPaymentId: claimed.id,
      returnedSplit: returnedSplitOf(returned),
      ...(returned.length === 0 ? {} : { createdAt: asWritten }),
    })
    .onConflictDoNothing({ target: paymentAllocations.id })
    .returning()

  if (!row) {
    throw new PaymentRefused(
      'Aus diesem Formular ist schon etwas anderes erfasst worden. Bitte die Seite neu laden.',
    )
  }

  if (chart !== null) {
    const draft = returnedPosting(chart, returned, {
      bookedOn: await firstOpenDayFrom(tx, chart, on),
      documentDate: on,
      text: 'Verrechnung Guthaben mit Forderung aus Rückzahlung',
    })

    if (draft !== null) {
      await book(tx, { tenantId, chart, draft, paymentId: payment.id, allocationId: row.id })
    }
  }

  return asAllocation(row)
}

/**
 * What a customer paid back of a claim on him (#1318), recorded at the claim:
 * a payment of his to the bank that covers it at once, in the same
 * transaction, as far as it is still open. What goes beyond is his credit,
 * as with any payment: the money came in, also while another credit covered
 * the claim in the meantime. Also of a customer restricted on a request for
 * deletion, who is in no list to choose: what is left of it is then only paid
 * back to him, like cash a technician took. Under one key, sent again after a
 * lost answer, it is recorded once.
 */
export async function repayClaim(
  tx: TenantTransaction,
  tenantId: TenantId,
  claimPaymentId: string,
  input: { readonly amountCents: unknown; readonly receivedOn: unknown; readonly key?: unknown },
  today: IsoDate,
): Promise<RecordedPayment> {
  const [claimed] = isUuid(claimPaymentId)
    ? await tx
        .select({
          id: payments.id,
          customerId: payments.customerId,
          reversedOn: payments.reversedOn,
        })
        .from(payments)
        .where(and(eq(payments.id, claimPaymentId as never), eq(payments.refundsKept, true)))
    : []

  if (!claimed) {
    throw new PaymentRefused('Diese Forderung gibt es nicht.')
  }

  // The customer first, as reversing a payment and recording one lock him:
  // marked deleted at the same moment, he is found so below, or the deletion
  // waits and then sees the credit. Shared, since marking him changes no key.
  const [customer] = await tx
    .select({ deletedAt: customers.deletedAt })
    .from(customers)
    .where(eq(customers.id, claimed.customerId))
    .for('share')

  // The key is the claim's too, so that the same key at another claim names
  // another payment. Sent again after a lost answer, the payment is there
  // already, and what the first request did stands as it was: nothing is
  // worked out anew against the claim as it is now.
  // Asked under the lock of the claim, which the same request sent twice at
  // once waits for: the second then finds the payment of the first.
  await tx
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.id, claimed.id))
    .for('no key update')

  const scope = `claim-repayment:${claimed.id}`
  const paymentKey = requestKey(input.key, tenantId, scope)
  const [existed] =
    paymentKey === null
      ? []
      : await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.id, paymentKey as never))

  // Marked deleted, a customer takes no new credit: what he pays here covers
  // the claim and no more, as it stands under its lock.
  if (!existed) {
    const [claim] = await claimsOf(tx, undefined, claimed.id)
    const openCents = claim?.openCents ?? 0

    if (
      customer?.deletedAt != null &&
      typeof input.amountCents === 'number' &&
      input.amountCents > openCents
    ) {
      throw new PaymentRefused(
        `Ein Kunde, der als gelöscht markiert ist, bekommt kein neues Guthaben. Erfasst wird höchstens, was die Forderung noch fordert: ${euros(openCents)}. Ist mehr Geld eingegangen, bitte den Kunden neu anlegen und den Rest bei ihm erfassen.`,
      )
    }
  }

  // Money that came in for what he owes: recorded like money taken again,
  // which a restricted customer gets as well; what does not cover the claim
  // is his credit, only paid back to him while he is restricted.
  const recorded = await recordPayment(
    tx,
    tenantId,
    {
      customerId: claimed.customerId,
      amountCents: input.amountCents,
      receivedOn: input.receivedOn,
      shares: [],
      key: input.key,
    },
    today,
    scope,
    'bank',
    {},
  )
  // Its set-off has a key drawn from the payment: one per payment, found again.
  const allocationKey = requestKey(recorded.payment.id, tenantId)

  if (existed) {
    const [earlier] = await tx
      .select()
      .from(paymentAllocations)
      .where(
        and(
          eq(paymentAllocations.id, allocationKey as never),
          eq(paymentAllocations.paymentId, recorded.payment.id as never),
          eq(paymentAllocations.kind, 'claim'),
          eq(paymentAllocations.claimPaymentId, claimed.id),
        ),
      )

    return earlier
      ? { payment: recorded.payment, allocations: [...recorded.allocations, asAllocation(earlier)] }
      : recorded
  }

  // As far as the claim is still open, under the lock taken above.
  const [claim] = await claimsOf(tx, undefined, claimed.id)
  const covering = Math.min(recorded.payment.amountCents, claim?.openCents ?? 0)

  if (covering === 0) {
    return recorded
  }

  // Paid back before the line was reversed, the money came in on its day and
  // covers the claim from the day there is one.
  const receivedOn = input.receivedOn as IsoDate
  const allocation = await setOffClaim(
    tx,
    tenantId,
    recorded.payment.id,
    {
      claimPaymentId: claimed.id,
      amountCents: covering,
      on:
        claimed.reversedOn !== null && receivedOn < claimed.reversedOn
          ? claimed.reversedOn
          : receivedOn,
      key: recorded.payment.id,
    },
    today,
  )

  return { payment: recorded.payment, allocations: [...recorded.allocations, allocation] }
}

/**
 * Reverses a payment recorded by mistake, as a whole (#327): every booking it
 * made gets its reversal, on today or the first open day after, and never
 * before the booking it cancels; every allocation stops counting, and the
 * invoices are open again by that much. The payment and its allocations stay.
 *
 * Refused while an issued final invoice takes off what it paid on a progress
 * invoice: that final invoice states it as received and asks for less. Given
 * the credit the person saw when they confirmed, refused as well when it is
 * no longer that: a set-off or refund since went to something they did not
 * confirm reversing.
 */
export async function reversePayment(
  tx: TenantTransaction,
  tenantId: TenantId,
  paymentId: string,
  today: IsoDate,
  confirmed: { readonly creditCents?: unknown; readonly releasedCents?: unknown } = {},
  /** Whether the cash book reverses it, with its line (#336). */
  fromCashBook = false,
  /**
   * Whether what it paid back stays paid back (#1318): the money left the
   * bank, and the customer owes it from then on.
   */
  keepRefunds = false,
  /**
   * Whether the caller covers the claims this payment covered again from the
   * payment it writes in its place (#1318): the rebooking after the
   * cancellation of a final invoice. Then they open again for no moment.
   */
  carriesClaims = false,
): Promise<Payment> {
  // Refused before anything is locked when a final invoice keeps it already:
  // a cancellation of that final invoice holds it and would wait for the
  // invoices this one locked first. Checked once more under the locks below.
  const keptEarly = await keptByFinal(tx, paymentId)

  if (keptEarly !== null) {
    throw new PaymentRefused(keptEarly)
  }

  // The customer first, before any invoice, the order in which recording a
  // payment and deleting a customer lock (#1318): a deletion at the same
  // moment waits, and then sees the claim this one would open again. Shared,
  // so that marking him deleted (for no key update) waits as well as erasing
  // him (for update).
  const [owner] = await tx
    .select({ deletedAt: customers.deletedAt })
    .from(customers)
    .innerJoin(payments, eq(payments.customerId, customers.id))
    .where(eq(payments.id, paymentId as never))
    .for('share', { of: customers })

  // The invoices first, in the order of their keys, then the payment: the
  // order in which recording, setting off and issuing a final invoice lock
  // them. Checked without the invoice locked, a final invoice issued at the
  // same moment could take off a payment reversed under it.
  const locked = await lockInvoicesOf(tx, paymentId)
  // Without the key, as `lockedPayment` locks it.
  const [found] = await tx
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId as never))
    .for('no key update')

  if (!found) {
    throw new PaymentRefused('Diese Zahlung gibt es nicht.')
  }

  if (found.reversedAt !== null) {
    throw new PaymentRefused('Die Zahlung ist schon storniert.')
  }

  // Covering a claim on a customer deleted since (#1318): reversed, the claim
  // would stand open again on a customer whose data is gone, and he takes no
  // new credit that could cover it.
  if (owner?.deletedAt != null && !carriesClaims) {
    const [covers] = await tx
      .select({ id: paymentAllocations.id })
      .from(paymentAllocations)
      .where(and(eq(paymentAllocations.paymentId, found.id), eq(paymentAllocations.kind, 'claim')))
      .limit(1)

    if (covers) {
      throw new PaymentRefused(
        'Diese Zahlung deckt eine Forderung an einen Kunden, der inzwischen gelöscht ist. Ein Storno öffnete die Forderung wieder; deshalb wird nicht storniert.',
      )
    }
  }

  // Cash came into the cash book with a line, and goes out of it with one
  // (#336): reversed here, the book would still count money no payment stands
  // for.
  if (found.account !== 'bank' && !fromCashBook) {
    throw new PaymentRefused(
      'Diese Zahlung kam bar und wird im Kassenbuch storniert, zusammen mit ihrer Zeile.',
    )
  }

  // A credit set off between reading the invoices and locking the payment
  // went to an invoice that is not locked.
  if ((await invoicesOf(tx, found.id)).some((id) => !locked.includes(id))) {
    throw new PaymentRefused(
      'Die Zahlung wurde eben noch verrechnet. Bitte die Seite neu laden und noch einmal stornieren.',
    )
  }

  const [taken] = await tx
    // A release gives back what a correction took off (#330).
    .select({ cents: sql<string>`coalesce(sum(${takenSql}), 0)` })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, found.id))
  const credit = found.amountCents - Number(taken?.cents ?? 0)
  const [released] = await tx
    .select({ cents: sql<string>`coalesce(sum(${paymentAllocations.amountCents}), 0)` })
    .from(paymentAllocations)
    .where(and(eq(paymentAllocations.paymentId, found.id), eq(paymentAllocations.kind, 'release')))

  // A payment of a customer restricted on a request for deletion is reversed
  // like any other (#1169, decided by Moritz on 07.12.2026): an entry made
  // wrong, twice for one payment say, is corrected, and no money leaves that
  // never came. What it paid on his invoices is open again, out of every
  // list while he is restricted, and its credit goes with it.

  // A Rechnungskorrektur that gave something back and a set-off of as much
  // since leave the credit as it was (#330): what was released says it.
  if (confirmed.creditCents !== undefined || confirmed.releasedCents !== undefined) {
    if (
      (confirmed.creditCents !== undefined && confirmed.creditCents !== credit) ||
      (confirmed.releasedCents !== undefined &&
        confirmed.releasedCents !== Number(released?.cents ?? 0))
    ) {
      throw new PaymentRefused(
        'Aus der Zahlung ist inzwischen etwas verrechnet oder zurückgezahlt worden. Bitte die Seite neu laden und noch einmal stornieren.',
      )
    }
  }

  const kept = await keptByFinal(tx, found.id)

  if (kept !== null) {
    throw new PaymentRefused(kept)
  }

  // What was paid back stays (#1318, decided by Moritz on 17.12.2026): the
  // money left the bank, so its booking stays as well, and the receivables
  // show what the customer owes from then on.
  const refunds = keepRefunds
    ? await tx
        .select({
          id: paymentAllocations.id,
          amountCents: paymentAllocations.amountCents,
          returnedSplit: paymentAllocations.returnedSplit,
        })
        .from(paymentAllocations)
        .where(
          and(eq(paymentAllocations.paymentId, found.id), eq(paymentAllocations.kind, 'refund')),
        )
    : []

  // A refund books receivables against the bank. One that gave back a part of
  // releases may book tax or revenue with it, which goes back with the
  // releases: its booking is reversed like any other, and what the customer
  // owes is booked anew on the same day (#1319, decided by Moritz on
  // 20.12.2026).
  const taxed = refunds.filter((refund) => refund.returnedSplit !== null)
  const lines =
    taxed.length === 0
      ? []
      : await tx
          .select({
            allocationId: journalEntries.allocationId,
            chart: journalEntries.chart,
            bookedOn: journalEntries.bookedOn,
            account: journalLines.account,
          })
          .from(journalEntries)
          .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
          .where(
            and(
              inArray(journalEntries.allocationId, taxed.map((refund) => refund.id) as never[]),
              eq(journalEntries.kind, 'regular'),
            ),
          )
  const anew = new Set(
    lines.flatMap((line) => {
      const chart = line.chart as Chart
      const day = line.bookedOn as IsoDate

      return line.account === accountFor(chart, 'receivables', day).number ||
        line.account === accountFor(chart, 'bank', day).number
        ? []
        : [line.allocationId as string]
    }),
  )

  const staying = new Set(refunds.map((refund) => refund.id as string))

  // Of a customer deleted since, a refund that stayed would be a claim he
  // takes no credit to cover (#1318).
  if (staying.size > 0 && owner?.deletedAt != null) {
    throw new PaymentRefused(
      'Der Kunde ist inzwischen gelöscht. Ein Storno ließe die Rückzahlung als offene Forderung an ihn stehen; deshalb wird nicht storniert.',
    )
  }

  const entries = await tx
    .select({
      id: journalEntries.id,
      chart: journalEntries.chart,
      allocationId: journalEntries.allocationId,
    })
    .from(journalEntries)
    .where(and(eq(journalEntries.paymentId, found.id as never), eq(journalEntries.kind, 'regular')))
    .orderBy(asc(journalEntries.year), asc(journalEntries.number))

  for (const entry of entries) {
    const refund =
      entry.allocationId === null
        ? undefined
        : refunds.find((each) => each.id === entry.allocationId)

    if (refund !== undefined && !anew.has(refund.id)) {
      continue
    }

    const original = await bookingOf(tx, entry.id as JournalEntryId)

    if (original === null || original.reversedBy !== null) {
      continue
    }

    const chart = entry.chart as Chart
    const from = today < original.bookedOn ? original.bookedOn : today

    const bookedOn = await firstOpenDayFrom(tx, chart, from)

    await reverse(tx, tenantId, original, chart, bookedOn, {
      documentDate: today,
      paymentId: found.id,
      ...(entry.allocationId === null ? {} : { allocationId: entry.allocationId }),
    })

    if (refund !== undefined) {
      await book(tx, {
        tenantId,
        chart,
        draft: claimPosting(chart, {
          bookedOn,
          documentDate: today,
          text: 'Forderung aus Rückzahlung Guthaben',
          amountCents: refund.amountCents,
        }),
        paymentId: found.id,
        allocationId: refund.id,
      })
    }
  }

  const [reversed] = await tx
    .update(payments)
    .set({ reversedOn: today, reversedAt: new Date(), refundsKept: staying.size > 0 })
    .where(eq(payments.id, found.id))
    .returning()

  return asPayment(reversed ?? found)
}

// --- Reading -----------------------------------------------------------------

/** One payment as the card at an invoice shows it: the part of it this invoice got. */
export interface InvoicePayment {
  /** The payment, which is reversed as a whole. */
  readonly id: string
  readonly allocationId: string
  /** What of the payment went to this invoice. */
  readonly amountCents: number
  /** The cash discount granted with it (#329), zero for none. */
  readonly discountCents: number
  /** The day it took effect on this invoice. */
  readonly receivedOn: IsoDate
  /** The day the whole payment came in, which a set-off of its credit is not. */
  readonly paymentReceivedOn: IsoDate
  /** The whole payment, which may be more than this invoice got. */
  readonly paymentCents: number
  /** The account it came in on: one in cash is reversed in the cash book (#336). */
  readonly account: PaymentAccount
  /** Whether it came from a credit set off later. */
  readonly fromCredit: boolean
  /** Where the whole payment went, which its reversal opens again. */
  readonly spread: Spread
}

/** Where a payment went: the invoices it pays and what is left as credit. */
export interface Spread {
  readonly invoices: readonly {
    readonly number: string | null
    readonly amountCents: number
    /** The cash discount granted with it (#329), which its reversal takes back. */
    readonly discountCents: number
    /** The issued final invoice that takes this one off, which keeps the payment from its reversal. */
    readonly takenOffBy: string | null
  }[]
  readonly refundedCents: number
  /** What of it covers a claim on the customer (#1318). */
  readonly claimedCents: number
  readonly creditCents: number
  /** What Rechnungskorrekturen gave back to it (#330), part of the credit. */
  readonly releasedCents: number
}

/** Where each of these payments went, keyed by payment. */
async function spreadsOf(
  tx: TenantTransaction,
  paymentIds: readonly string[],
): Promise<Map<string, Spread>> {
  const spreads = new Map<string, Spread>()

  if (paymentIds.length === 0) {
    return spreads
  }

  const rows = await tx
    .select({
      paymentId: paymentAllocations.paymentId,
      kind: paymentAllocations.kind,
      amountCents: paymentAllocations.amountCents,
      discountCents: paymentAllocations.discountCents,
      documentId: paymentAllocations.documentId,
      number: documents.number,
      paymentCents: payments.amountCents,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .leftJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .where(inArray(paymentAllocations.paymentId, [...paymentIds] as never[]))
    .orderBy(asc(paymentAllocations.allocatedOn), asc(paymentAllocations.createdAt))
  const amounts = await tx
    .select({ id: payments.id, cents: payments.amountCents })
    .from(payments)
    .where(inArray(payments.id, [...paymentIds] as never[]))
  const finals = await supersedingFinals(tx)
  const byPayment = new Map<string, (typeof rows)[number][]>()

  for (const row of rows) {
    const own = byPayment.get(row.paymentId as string) ?? []

    own.push(row)
    byPayment.set(row.paymentId as string, own)
  }

  for (const { id, cents } of amounts) {
    const own = byPayment.get(id) ?? []
    // What a Rechnungskorrektur gave back of what the payment paid on an
    // invoice (#330) is no longer paid on it: taken off its parts there, the
    // last first, so that the parts and the credit add up to the payment.
    const released = new Map<string, number>()

    for (const row of own) {
      if (row.kind === 'release' && row.documentId !== null) {
        released.set(row.documentId, (released.get(row.documentId) ?? 0) + row.amountCents)
      }
    }

    const paidOn = own.filter((row) => row.kind === 'invoice')
    const kept = new Map<(typeof paidOn)[number], number>()

    for (const row of [...paidOn].reverse()) {
      const left = row.documentId === null ? 0 : (released.get(row.documentId) ?? 0)
      const back = Math.min(left, row.amountCents)

      kept.set(row, row.amountCents - back)

      if (row.documentId !== null && back > 0) {
        released.set(row.documentId, left - back)
      }
    }

    const invoices = paidOn
      .map((row) => ({
        number: row.number,
        amountCents: kept.get(row) ?? row.amountCents,
        discountCents: row.discountCents,
        takenOffBy: row.number === null ? null : (finals.get(row.number) ?? null),
      }))
      .filter((part) => part.amountCents > 0 || part.discountCents > 0)
    const refundedCents = own
      .filter((row) => row.kind === 'refund')
      .reduce((sum, row) => sum + row.amountCents, 0)
    // A release gives back what a correction took off an invoice (#330).
    const taken = own.reduce(
      (sum, row) => sum + (row.kind === 'release' ? -row.amountCents : row.amountCents),
      0,
    )

    const releasedCents = own
      .filter((row) => row.kind === 'release')
      .reduce((sum, row) => sum + row.amountCents, 0)
    const claimedCents = own
      .filter((row) => row.kind === 'claim')
      .reduce((sum, row) => sum + row.amountCents, 0)

    spreads.set(id, {
      invoices,
      refundedCents,
      claimedCents,
      creditCents: cents - taken,
      releasedCents,
    })
  }

  return spreads
}

/**
 * The cash discount an invoice offers (#329), as a form proposes it: its
 * amount and the last day a payment takes it, moved past a weekend or a
 * holiday (section 193 BGB). Null for an invoice that offers none.
 */
export interface OfferedDiscount {
  readonly amountCents: number
  readonly lastDay: IsoDate
}

/**
 * The discount still offered on an invoice (#329), or null: none once one is
 * granted, since it is granted once, and none once a part came in after its
 * last day, since the discount is for paying all of it in time. Both as the
 * server refuses them, with the reversed payments left out.
 */
function stillOffered(
  offered: OfferedDiscount | null,
  earlier: { readonly grantedCents: number; readonly paidLastOn: IsoDate | null },
): OfferedDiscount | null {
  if (offered === null || earlier.grantedCents > 0) {
    return null
  }

  return earlier.paidLastOn !== null && earlier.paidLastOn > offered.lastDay ? null : offered
}

function offeredDiscount(
  content: DocumentContent,
  holiday: (on: IsoDate) => boolean,
): OfferedDiscount | null {
  const discount = content.paymentTerm?.cashDiscounts.find(
    (each) => each.until !== null && each.amountCents !== null,
  )

  return discount?.until && discount.amountCents !== null
    ? { amountCents: discount.amountCents, lastDay: cashDiscountLastDay(discount.until, holiday) }
    : null
}

/** What came in on an invoice, and what that leaves open. */
export interface PaymentsOf {
  readonly payments: readonly InvoicePayment[]
  /** What the invoice asks for, gross, as its frozen state says. */
  readonly billedCents: number
  readonly receivedCents: number
  /** The cash discounts granted on it (#329), which settle it as well. */
  readonly discountCents: number
  /** The cash discount it offers (#329), or null. */
  readonly cashDiscount: OfferedDiscount | null
  /**
   * The number of the issued final invoice that takes this progress invoice
   * off, or null: then nothing on it is open any more, and nothing on it is
   * recorded or reversed.
   */
  readonly takenOffBy: string | null
}

/**
 * The payments of one invoice, oldest first, and what the invoice asks for.
 * Null for a document that takes no payments, or one not issued yet, which
 * has no snapshot and is not owed.
 */
export async function paymentsOf(
  tx: TenantTransaction,
  documentId: DocumentId,
): Promise<PaymentsOf | null> {
  const [document] = await tx
    .select({ kind: documents.kind, status: documents.status, number: documents.number })
    .from(documents)
    .where(eq(documents.id, documentId))

  if (!document || !receivesPayments(document.kind) || document.status === 'draft') {
    return null
  }

  const [snapshot] = await tx
    .select({ content: documentSnapshots.content })
    .from(documentSnapshots)
    .where(eq(documentSnapshots.documentId, documentId))

  if (!snapshot) {
    return null
  }

  const rows = await tx
    .select({
      allocation: paymentAllocations,
      payment: payments,
      // Written in the payment's transaction or after it, compared in the
      // database: a JavaScript date drops the microseconds.
      withPayment: sql<boolean>`${paymentAllocations.createdAt} = ${payments.createdAt}`,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.documentId, documentId), isNull(payments.reversedAt)))
    .orderBy(asc(paymentAllocations.allocatedOn), asc(paymentAllocations.createdAt))

  const spreads = await spreadsOf(
    tx,
    rows.map((row) => row.payment.id),
  )
  const nowhere: Spread = {
    invoices: [],
    refundedCents: 0,
    claimedCents: 0,
    creditCents: 0,
    releasedCents: 0,
  }

  // The invoice after its corrections (#330), read once: what it asks for and
  // the cash discount on that are of the same corrections.
  const standing = afterCorrections(
    currentContent(snapshot.content),
    (await correctionsOf(tx, [documentId])).get(documentId),
  )
  // What Rechnungskorrekturen gave back of each payment (#330), spread over
  // its parts on this invoice from the last back, each at most what it paid,
  // as the release came out of them.
  const releasedOf = new Map<string, number>()

  for (const { allocation } of rows) {
    if (allocation.kind === 'release') {
      const id = allocation.paymentId as string

      releasedOf.set(id, (releasedOf.get(id) ?? 0) + allocation.amountCents)
    }
  }

  const releasedAt = new Map<string, number>()

  for (const { allocation } of [...rows].reverse()) {
    const id = allocation.paymentId as string
    const left = releasedOf.get(id) ?? 0

    if (allocation.kind === 'invoice' && left > 0) {
      const back = Math.min(left, allocation.amountCents)

      releasedAt.set(allocation.id as string, back)
      releasedOf.set(id, left - back)
    }
  }

  return {
    // A release is no payment (#330): it counts against what came in.
    payments: rows
      .filter(({ allocation }) => allocation.kind === 'invoice')
      .map(({ allocation, payment, withPayment }) => ({
        id: payment.id,
        allocationId: allocation.id,
        amountCents: allocation.amountCents,
        releasedCents: releasedAt.get(allocation.id as string) ?? 0,
        discountCents: allocation.discountCents,
        receivedOn: allocation.allocatedOn as IsoDate,
        paymentReceivedOn: payment.receivedOn as IsoDate,
        paymentCents: payment.amountCents,
        account: payment.account as PaymentAccount,
        // Written after the payment, not with it: set off from its credit,
        // on the same day too.
        fromCredit: !withPayment,
        spread: spreads.get(payment.id) ?? nowhere,
      })),
    // What it asks for after its corrections (#330).
    billedCents: standing.billed.grossCents,
    receivedCents: rows.reduce(
      (sum, row) =>
        sum +
        (row.allocation.kind === 'release'
          ? -row.allocation.amountCents
          : row.allocation.amountCents),
      0,
    ),
    discountCents: rows.reduce((sum, row) => sum + row.allocation.discountCents, 0),
    cashDiscount: stillOffered(offeredDiscount(standing, await holidayOf(tx)), {
      grantedCents: rows.reduce((sum, row) => sum + row.allocation.discountCents, 0),
      // The day the money came in, as `earlierOf` reads it.
      paidLastOn: rows
        // A release brought no money in (#330).
        .filter((row) => row.allocation.kind === 'invoice')
        .reduce<IsoDate | null>(
          (last, row) =>
            last === null || (row.payment.receivedOn as IsoDate) > last
              ? (row.payment.receivedOn as IsoDate)
              : last,
          null,
        ),
    }),
    takenOffBy:
      document.kind === 'progress_invoice' ? await supersededBy(tx, document.number) : null,
  }
}

/** What an issued invoice asks for and what came in on it, for the list of documents. */
export interface OpenAmount {
  readonly documentId: DocumentId
  readonly billedCents: number
  readonly receivedCents: number
}

/** What came in on every invoice, by invoice, the reversed payments left out. */
async function allocatedByInvoice(
  tx: TenantTransaction,
): Promise<
  Map<string, { readonly settled: number; readonly paid: number; readonly lastOn: IsoDate | null }>
> {
  const rows = await tx
    .select({
      documentId: paymentAllocations.documentId,
      // With the cash discounts granted (#329): they settle as the money
      // does. Added as bigint, since two amounts that each fit a column of
      // whole cents need not fit one together.
      // A release gives back what a correction took off (#330).
      settled: sql<string>`coalesce(sum(case when ${paymentAllocations.kind} = 'release' then -${paymentAllocations.amountCents}::bigint else ${paymentAllocations.amountCents}::bigint + ${paymentAllocations.discountCents} end), 0)`,
      // What came in as money, without the discounts.
      paid: sql<string>`coalesce(sum(case when ${paymentAllocations.kind} = 'release' then -${paymentAllocations.amountCents}::bigint else ${paymentAllocations.amountCents}::bigint end), 0)`,
      // The day the money of the last part came in, against the last day of
      // a discount, as `earlierOf` reads it.
      lastOn: sql<
        string | null
      >`max(${payments.receivedOn}) filter (where ${paymentAllocations.kind} = 'invoice')::text`,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(inArray(paymentAllocations.kind, ['invoice', 'release']), isNull(payments.reversedAt)),
    )
    .groupBy(paymentAllocations.documentId)

  return new Map(
    rows.map((row) => [
      row.documentId as string,
      {
        settled: Number(row.settled),
        paid: Number(row.paid),
        lastOn: row.lastOn === null ? null : (row.lastOn as IsoDate),
      },
    ]),
  )
}

/**
 * Every issued invoice on which less came in than it asks for (#219): what
 * "Offen" means in the list of documents. A progress invoice that a final
 * invoice takes off is not open any more (#327). Those of a customer
 * restricted on a request for deletion are left out, but for a tax audit,
 * which is shown what has to be kept (#345).
 */
export async function openAmounts(
  tx: TenantTransaction,
  { withRestricted = false }: { readonly withRestricted?: boolean } = {},
): Promise<readonly OpenAmount[]> {
  const issued = await tx
    .select({
      id: documents.id,
      kind: documents.kind,
      number: documents.number,
      content: documentSnapshots.content,
    })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(
      and(
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        withRestricted ? undefined : notRestricted(sql`${documents.customerId}`),
      ),
    )
  const cameIn = await allocatedByInvoice(tx)
  // What each asks for after its corrections (#330).
  const corrections = await correctionsOf(tx)
  const superseded = await supersededNumbers(tx)

  return issued
    .filter((row) => receivesPayments(row.kind))
    .filter((row) => row.number === null || !superseded.has(row.number))
    .flatMap((row) => {
      const content = figuresOf(row.content)

      return content === null
        ? []
        : [
            {
              documentId: row.id as DocumentId,
              billedCents: askedOf(content.billed, corrections.get(row.id)).grossCents,
              receivedCents: cameIn.get(row.id)?.settled ?? 0,
            },
          ]
    })
    .filter((row) => row.receivedCents < row.billedCents)
}

/** An open invoice in the list of open items. */
export interface OpenInvoice {
  readonly documentId: DocumentId
  readonly number: string | null
  readonly kind: DocumentContent['kind']
  readonly customerId: CustomerId
  readonly customerName: string
  readonly documentDate: IsoDate
  readonly dueOn: IsoDate | null
  readonly billedCents: number
  readonly receivedCents: number
  readonly openCents: number
  readonly state: OpenItemState
  readonly overdueDays: number | null
  /** The cash discount it offers (#329), for the form that records a payment. */
  readonly cashDiscount: OfferedDiscount | null
}

/** What is left of a payment as the credit of its customer. */
export interface Credit {
  readonly paymentId: string
  readonly customerId: CustomerId
  readonly customerName: string
  readonly receivedOn: IsoDate
  readonly paymentCents: number
  readonly creditCents: number
  /** Where the payment went, which its reversal opens again. */
  readonly spread: Spread
  /**
   * Whether its customer is restricted on a request for deletion (#1169):
   * the business owes him the credit, and it is only paid back. His invoices
   * stay out of the list then, their numbers in the spread as well.
   */
  readonly restricted: boolean
  /** Whether the payment went to an invoice too, which its reversal opens again, named or not. */
  readonly onInvoice: boolean
  /** The account it came in on: one in cash is reversed in the cash book (#336). */
  readonly account: PaymentAccount
  /**
   * Whether a final invoice takes off what it paid, which keeps it from its
   * reversal: said for a restricted customer, whose spread names no invoice.
   */
  readonly keptByFinal: boolean
}

/**
 * A claim on a customer (#1318): what was paid back of a payment that the
 * cash book reversed since, less what credits of his covered of it.
 */
export interface Claim {
  /** The reversed payment the refund came from. */
  readonly paymentId: string
  readonly customerId: CustomerId
  readonly customerName: string
  /** The day that payment came in. */
  readonly receivedOn: IsoDate
  readonly reversedOn: IsoDate
  readonly refundedCents: number
  /** What is still owed, more than nothing. */
  readonly openCents: number
  /** Restricted on a request for deletion: the claim stays, it is owed. */
  readonly restricted: boolean
}

export interface OpenItems {
  readonly invoices: readonly OpenInvoice[]
  readonly credits: readonly Credit[]
  readonly claims: readonly Claim[]
  /** The number of the bank account a payment books on, null before the business chose its chart. */
  readonly bankAccount: string | null
}

/**
 * The open items of the business on a day (#327), or of one customer: every
 * issued invoice that is still open, longest due first, and every credit
 * that is left of a payment. Paid, cancelled and superseded invoices are not
 * in it. The invoices of a customer restricted on a request for deletion are
 * left out, unless `withRestricted` asks for those of one customer: the cash
 * a technician took from him pays what he owes (#1289).
 */
export async function openItems(
  tx: TenantTransaction,
  today: IsoDate,
  customerId?: CustomerId,
  { withRestricted = false }: { readonly withRestricted?: boolean } = {},
): Promise<OpenItems> {
  const issued = await tx
    .select({
      id: documents.id,
      kind: documents.kind,
      number: documents.number,
      customerId: documents.customerId,
      customerName: customers.name,
      content: documentSnapshots.content,
    })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(
      and(
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        // Restricted on a request for deletion (Art. 18 DSGVO), a customer
        // goes from every list with all that hangs on it.
        withRestricted && customerId !== undefined ? undefined : notRestricted(customers.id),
        customerId === undefined ? undefined : eq(documents.customerId, customerId),
      ),
    )
  const cameIn = await allocatedByInvoice(tx)
  // What each asks for after its corrections (#330).
  const corrections = await correctionsOf(tx)
  const superseded = await supersededNumbers(tx)
  const invoices: OpenInvoice[] = []
  const holiday = await holidayOf(tx)

  for (const row of issued) {
    if (!receivesPayments(row.kind)) {
      continue
    }

    const content = figuresOf(row.content)

    if (content === null) {
      continue
    }

    const receivedCents = cameIn.get(row.id)?.paid ?? 0
    const item = openItemOf(
      {
        billedCents: askedOf(content.billed, corrections.get(row.id)).grossCents,
        allocatedCents: cameIn.get(row.id)?.settled ?? 0,
        dueOn: content.paymentTerm?.dueOn ?? null,
        cancelled: false,
        superseded: row.number !== null && superseded.has(row.number),
      },
      today,
    )

    if (item.openCents === 0) {
      continue
    }

    invoices.push({
      documentId: row.id as DocumentId,
      number: row.number,
      kind: row.kind,
      customerId: row.customerId as CustomerId,
      customerName: row.customerName,
      documentDate: content.documentDate,
      dueOn: content.paymentTerm?.dueOn ?? null,
      billedCents: askedOf(content.billed, corrections.get(row.id)).grossCents,
      receivedCents,
      openCents: item.openCents,
      state: item.state,
      overdueDays: item.overdueDays,
      cashDiscount: stillOffered(
        offeredDiscount(afterCorrections(content, corrections.get(row.id)), holiday),
        {
          grantedCents: (cameIn.get(row.id)?.settled ?? 0) - receivedCents,
          paidLastOn: cameIn.get(row.id)?.lastOn ?? null,
        },
      ),
    })
  }

  invoices.sort(
    (left, right) =>
      (left.dueOn ?? '9999-12-31').localeCompare(right.dueOn ?? '9999-12-31') ||
      left.documentDate.localeCompare(right.documentDate) ||
      (left.number ?? '').localeCompare(right.number ?? ''),
  )

  const chart = await chosenChartOf(tx)

  return {
    invoices,
    credits: await creditsOf(tx, customerId),
    claims: await claimsOf(tx, customerId),
    bankAccount: chart === null ? null : accountFor(chart, 'bank', today).number,
  }
}

/** Every claim not covered yet, oldest first (#1318). */
export async function claimsOf(
  tx: TenantTransaction,
  customerId?: CustomerId,
  only?: string,
): Promise<Claim[]> {
  const rows = await tx.execute<{
    id: string
    customer_id: string
    name: string
    received_on: string
    reversed_on: string
    refunded: string
    covered: string
    restricted: boolean
  }>(sql`
    select p.id, p.customer_id, c.name, p.received_on::text as received_on,
           p.reversed_on::text as reversed_on,
           coalesce((select sum(a.amount_cents) from payment_allocations a
                      where a.payment_id = p.id and a.kind = 'refund'), 0) as refunded,
           coalesce((select sum(a.amount_cents) from payment_allocations a
                       join payments q on q.id = a.payment_id
                      where a.claim_payment_id = p.id and a.kind = 'claim' and q.reversed_at is null), 0) as covered,
           not ${notRestricted(sql`p.customer_id`)} as restricted
      from payments p
      join customers c on c.id = p.customer_id
     where p.refunds_kept
       ${customerId === undefined ? sql`` : sql`and p.customer_id = ${customerId}`}
       ${only === undefined ? sql`` : sql`and p.id = ${only}`}
     order by p.reversed_on, p.created_at`)

  return rows.rows.flatMap((row) => {
    const openCents = Number(row.refunded) - Number(row.covered)

    return openCents <= 0
      ? []
      : [
          {
            paymentId: row.id,
            customerId: row.customer_id as CustomerId,
            customerName: row.name,
            receivedOn: row.received_on as IsoDate,
            reversedOn: row.reversed_on as IsoDate,
            refundedCents: Number(row.refunded),
            openCents,
            restricted: row.restricted,
          },
        ]
  })
}

/** Every payment with something left as credit, oldest first. */
async function creditsOf(tx: TenantTransaction, customerId?: CustomerId): Promise<Credit[]> {
  // A customer restricted on a request for deletion goes from every list,
  // but not with a credit: the business owes it to him, and pays it back
  // (Art. 18 Abs. 2 DSGVO, #1169).
  const rows = await tx.execute<{
    id: string
    customer_id: string
    name: string
    received_on: string
    amount_cents: number
    account: string
    taken: string
    restricted: boolean
  }>(sql`
    select p.id, p.customer_id, c.name, p.received_on::text as received_on, p.amount_cents, p.account,
           coalesce((select sum(case when a.kind = 'release' then -a.amount_cents else a.amount_cents end)
                       from payment_allocations a where a.payment_id = p.id), 0) as taken,
           not ${notRestricted(sql`p.customer_id`)} as restricted
      from payments p
      join customers c on c.id = p.customer_id
     where p.reversed_at is null
       ${customerId === undefined ? sql`` : sql`and p.customer_id = ${customerId}`}
     order by p.received_on, p.created_at`)

  const left = rows.rows.filter((row) => row.amount_cents - Number(row.taken) > 0)
  const spreads = await spreadsOf(
    tx,
    left.map((row) => row.id),
  )

  // The credit as the spread counts it, from the same allocations, so that a
  // set-off between the two reads shows one state, not two.
  return left.flatMap((row) => {
    const spread = spreads.get(row.id)

    return spread === undefined || spread.creditCents <= 0
      ? []
      : [
          {
            paymentId: row.id,
            customerId: row.customer_id as CustomerId,
            customerName: row.name,
            receivedOn: row.received_on as IsoDate,
            paymentCents: row.amount_cents,
            account: row.account as PaymentAccount,
            creditCents: spread.creditCents,
            spread: row.restricted ? { ...spread, invoices: [] } : spread,
            restricted: row.restricted,
            onInvoice: spread.invoices.length > 0,
            keptByFinal: spread.invoices.some((invoice) => invoice.takenOffBy !== null),
          },
        ]
  })
}

/**
 * The same without the names of customers restricted on a request for
 * deletion, for whoever may not pay one back what the business owes him: that
 * is what the name still stands there for (Art. 18 Abs. 2 DSGVO, #326).
 */
export function withoutRestrictedNames<
  Row extends { readonly customerName: string; readonly restricted: boolean },
>(rows: readonly Row[]): Row[] {
  return rows.map((row) => (row.restricted ? { ...row, customerName: '' } : row))
}

/** One payment of a customer as the file of the customer lists it (#1165). */
export interface CustomerPayment extends Credit {
  /** The day it was reversed, null while it stands. A reversed payment has no credit. */
  readonly reversedOn: IsoDate | null
  /** Reversed in the cash book after a refund, which stayed (#1318). */
  readonly refundsKept: boolean
}

/**
 * Every payment of one customer, newest first (#1165): also one that was set
 * off or paid back in full and so stands in no open item, and one reversed,
 * marked so. From here a payment recorded by mistake is reversed like from
 * the open items, with what it went to in the question.
 */
export async function paymentsOfCustomer(
  tx: TenantTransaction,
  customerId: CustomerId,
): Promise<CustomerPayment[]> {
  const rows = await tx.execute<{
    id: string
    customer_id: string
    name: string
    received_on: string
    amount_cents: number
    account: string
    reversed_on: string | null
    refunds_kept: boolean
    restricted: boolean
  }>(sql`
    select p.id, p.customer_id, c.name, p.received_on::text as received_on, p.amount_cents, p.account,
           p.reversed_on::text as reversed_on, p.refunds_kept,
           not ${notRestricted(sql`p.customer_id`)} as restricted
      from payments p
      join customers c on c.id = p.customer_id
     where p.customer_id = ${customerId}
     order by p.received_on desc, p.created_at desc`)
  const spreads = await spreadsOf(
    tx,
    rows.rows.map((row) => row.id),
  )

  return rows.rows.flatMap((row) => {
    const spread = spreads.get(row.id)

    if (spread === undefined) {
      return []
    }

    // Reversed, it holds nothing any more: no credit to set off or pay back.
    const own = row.reversed_on === null ? spread : { ...spread, creditCents: 0 }

    return [
      {
        paymentId: row.id,
        customerId: row.customer_id as CustomerId,
        customerName: row.name,
        receivedOn: row.received_on as IsoDate,
        paymentCents: row.amount_cents,
        account: row.account as PaymentAccount,
        creditCents: own.creditCents,
        // A restricted customer's invoices stay out of every list (#1169).
        spread: row.restricted ? { ...own, invoices: [] } : own,
        restricted: row.restricted,
        onInvoice: spread.invoices.length > 0,
        keptByFinal: spread.invoices.some((invoice) => invoice.takenOffBy !== null),
        reversedOn: row.reversed_on as IsoDate | null,
        refundsKept: row.refunds_kept,
      },
    ]
  })
}

/** What came in on one invoice, as a final invoice takes it off. */
export interface Received {
  readonly cents: number
  /** Null where only releases stand (#330), which bring no money in. */
  readonly lastOn: IsoDate | null
  /** The sum of the parts its allocations pay, null while one from before #327 is not worked out. */
  readonly split: BilledAmount | null
  /**
   * The cash discount granted on it (#329), split like the invoice, null
   * where none was. A final invoice takes it off beside what came in (#1226).
   */
  readonly discount: BilledAmount | null
}

/**
 * What came in on each of these invoices, keyed by invoice. An invoice
 * nothing came in on is missing.
 */
export async function receivedOn(
  tx: TenantTransaction,
  documentIds: readonly DocumentId[],
): Promise<Map<string, Received>> {
  const found = new Map<string, Received>()

  if (documentIds.length === 0) {
    return found
  }

  const rows = await tx
    .select({
      documentId: paymentAllocations.documentId,
      kind: paymentAllocations.kind,
      amountCents: paymentAllocations.amountCents,
      allocatedOn: paymentAllocations.allocatedOn,
      split: paymentAllocations.split,
      discountSplit: paymentAllocations.discountSplit,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(inArray(paymentAllocations.documentId, [...documentIds]), isNull(payments.reversedAt)),
    )

  for (const row of rows) {
    const key = row.documentId as string
    const before = found.get(key)
    // A release gives back what a correction took off (#330).
    const back = row.kind === 'release'
    // A reshare moves parts between rates and brings no money in (#1236).
    const noMoney = back || row.kind === 'reshare'
    const split =
      row.split === null
        ? null
        : back
          ? negated(row.split as BilledAmount)
          : (row.split as BilledAmount)
    const summed =
      before === undefined
        ? split
        : before.split === null || split === null
          ? null
          : addSplits(before.split, split)
    const day = row.allocatedOn as IsoDate
    // A discount granted with a payment of it (#329, #1226).
    const granted =
      row.kind === 'invoice' && row.discountSplit !== null
        ? (row.discountSplit as BilledAmount)
        : null
    const discount =
      granted === null
        ? (before?.discount ?? null)
        : before?.discount
          ? addSplits(before.discount, granted)
          : granted

    found.set(key, {
      cents: (before?.cents ?? 0) + (back ? -row.amountCents : row.amountCents),
      // A release brought no money in (#330), nor a reshare (#1236).
      lastOn: noMoney
        ? (before?.lastOn ?? null)
        : before?.lastOn == null || day > before.lastOn
          ? day
          : before.lastOn,
      split: summed,
      discount,
    })
  }

  return found
}

/**
 * Books an issued Rechnungskorrektur (#330) as what it is, a lessening of the
 * price, booked as a cash discount is (#329): revenue by rate and the tax on
 * it against the receivable, on the accounts of the taxation the invoice was
 * booked under (#1230), in the month of the correction (section 17 (1)
 * UStG). Nothing before the business chose its chart. Under cash accounting
 * the tax comes off the tax not due: the part a payment had made due goes
 * back with the money, when the credit is paid back or set off.
 */
export async function bookCorrection(
  tx: TenantTransaction,
  tenantId: TenantId,
  correction: {
    readonly id: string
    readonly number: string | null
    readonly invoiceId: string
    readonly on: IsoDate
    readonly taxTreatment: DocumentContent['taxTreatment']
    /** What the correction lessened the invoice by, with the minus sign. */
    readonly billed: BilledAmount
  },
): Promise<void> {
  const chart = await chosenChartOf(tx)

  if (chart === null) {
    return
  }

  const invoice = await invoiceFor(tx, correction.invoiceId)

  if (typeof invoice === 'string') {
    return
  }

  const { invoiceBooked, cashAccounting } = await allocationBookingFor(tx, chart, invoice)
  const bookedOn = await firstOpenDayFrom(tx, chart, correction.on)
  const draft = cashDiscountPosting(chart, {
    invoiceBooked,
    // A progress invoice owes its tax with the payment either way (section 13
    // (1) no. 1 a sentence 4 UStG): it comes off the tax not due, as under
    // cash accounting.
    cashAccounting: cashAccounting || invoice.kind === 'progress_invoice',
    taxTreatment: correction.taxTreatment,
    split: negated(correction.billed),
    bookedOn,
    documentDate: correction.on,
    text: `Rechnungskorrektur ${correction.number ?? ''} zu ${invoice.number ?? ''}`.trim(),
  })

  if (draft !== null) {
    await book(tx, {
      tenantId,
      chart,
      draft,
      documentId: correction.id as DocumentId,
      cashAccounting,
    })
  }
}

/**
 * Locks the payments of an invoice a Rechnungskorrektur is issued for (#330),
 * before the issue writes anything: every write takes the chain of the log,
 * and a set-off locks its payment before it writes, so a release that locked
 * the payment only after the issue had written would wait for it in a circle.
 * For no key update, as `lockedPayment` locks one: a set-off, a refund and a
 * reversal wait for it, while the check of a foreign key that points at the
 * payment, a booking of a final invoice issued meanwhile, goes through and
 * does not wait for this in a circle either. The invoice is locked by the
 * issue already, with its chain.
 */
export async function lockPaymentsOfInvoice(
  tx: TenantTransaction,
  invoiceId: string,
): Promise<void> {
  // Not the reversed ones: nothing is given back to them, and one that is a
  // claim (#1318) is locked by a set-off after its credit, whatever their keys,
  // which would close a circle with both of them on this invoice.
  const rows = await tx
    .select({ id: paymentAllocations.paymentId })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(eq(paymentAllocations.documentId, invoiceId as DocumentId), isNull(payments.reversedAt)),
    )
  const ids = [...new Set(rows.map((row) => row.id as string))].sort()

  if (ids.length > 0) {
    await tx
      .select({ id: payments.id })
      .from(payments)
      .where(inArray(payments.id, ids as never[]))
      .orderBy(asc(payments.id))
      .for('no key update')
  }
}

/**
 * Gives back to its payments what an issued Rechnungskorrektur took off an
 * invoice they had paid (#330): once the invoice asks for less than its
 * allocations settle, the difference becomes the customer's credit again,
 * as an overpayment does (#327). Decided by Moritz on 09.12.2026.
 *
 * From the payment that came last backwards, each giving back at most what it
 * paid on the invoice as money. A cash discount granted stays granted, and
 * none of it is given back as money. Each release names the correction and
 * keeps the part of it it stands for, net and tax by rate, which the tax of a
 * business that is taxed on what it received goes by (section 17 (1) UStG).
 *
 * In the transaction that issues the correction: the invoice is locked by
 * the issue, its payments here, in the order the other ways lock them.
 */
export async function releaseForCorrection(
  tx: TenantTransaction,
  tenantId: TenantId,
  correction: {
    readonly id: string
    readonly invoiceId: string
    readonly on: IsoDate
    /** What the correction lessened the invoice by, with the minus sign. */
    readonly billed: BilledAmount
  },
): Promise<void> {
  // Locked by the issue already, for no key update: a payment, which locks
  // it for update, waits for this.
  const invoice = await invoiceFor(tx, correction.invoiceId)

  // Refused at the issue already, with a sentence of its own.
  if (typeof invoice === 'string') {
    return
  }

  const rows = await activeAllocationsOf(tx, invoice.id)
  let excess =
    rows.reduce((sum, row) => sum + settledBy(row), 0) - invoice.content.billed.grossCents

  if (excess <= 0) {
    return
  }

  // What each payment still pays on the invoice as money, and the order in
  // which they came, the last first.
  const paid = new Map<string, number>()
  const order: string[] = []

  for (const row of [...rows].reverse()) {
    const id = row.paymentId as string

    // In the order the payments paid on the invoice: a release is dated by
    // its correction and says nothing about when a payment came.
    if (row.kind === 'invoice' && !order.includes(id)) {
      order.push(id)
    }

    paid.set(
      id,
      (paid.get(id) ?? 0) +
        (row.kind === 'release' ? -row.amountCents : row.kind === 'invoice' ? row.amountCents : 0),
    )
  }

  await tx
    .select({ id: payments.id })
    .from(payments)
    .where(inArray(payments.id, [...order].sort() as never[]))
    .orderBy(asc(payments.id))
    .for('no key update')

  const lessened = negated(correction.billed)
  // Each release the share of what the correction lessened, worked out from
  // what the ones before gave back, so that together they add up to it to the
  // cent and none takes another rounding.
  let given = 0

  for (const paymentId of order) {
    const part = Math.min(excess, paid.get(paymentId) ?? 0)

    if (part <= 0) {
      continue
    }

    const upTo = Math.min(given + part, lessened.grossCents)
    const from = Math.min(given, lessened.grossCents)

    await tx.insert(paymentAllocations).values({
      tenantId,
      paymentId: paymentId as never,
      kind: 'release',
      documentId: invoice.id,
      correctionId: correction.id as never,
      amountCents: part,
      allocatedOn: correction.on,
      split: addSplits(receivedShare(lessened, upTo), negated(receivedShare(lessened, from))),
    })
    given += part
    excess -= part

    if (excess <= 0) {
      return
    }
  }
}

/**
 * Lays what each payment paid on an invoice over its rates again after an
 * issued Rechnungskorrektur (#1236), as the invoice asks for after it: in the
 * order the payments came, each the share of the corrected invoice from what
 * the ones before settled up to what it paid itself, as a payment is shared
 * when it comes in. A cash discount granted keeps its parts; the money goes
 * over what the invoice asks for besides them. What differs from the parts it stands for becomes a
 * `reshare` of the payment, no money and nought gross, naming the correction;
 * under cash accounting and for a progress invoice it moves the revenue and
 * the tax due between the rates, with the payment, so that its reversal takes
 * it back. Without a difference between the rates' gross, nothing is
 * written: a cent between net and tax of one rate is no move.
 *
 * After `releaseForCorrection`, in the transaction that issues the
 * correction, with the invoice and its payments locked.
 */
export async function reshareAfterCorrection(
  tx: TenantTransaction,
  tenantId: TenantId,
  correction: {
    readonly id: string
    readonly number: string | null
    readonly invoiceId: string
    readonly on: IsoDate
  },
): Promise<void> {
  const invoice = await invoiceFor(tx, correction.invoiceId)

  if (typeof invoice === 'string') {
    return
  }

  const rows = await activeAllocationsOf(tx, invoice.id)
  // The parts each allocation stands for, worked out where one from before
  // #327 has none yet.
  const { parts } = await settledSplits(tx, invoice, rows)
  const order: string[] = []
  const money = new Map<string, number>()
  const current = new Map<string, BilledAmount>()

  for (const [index, row] of rows.entries()) {
    const id = row.paymentId as string

    if (row.kind === 'invoice' && !order.includes(id)) {
      order.push(id)
    }

    money.set(
      id,
      (money.get(id) ?? 0) +
        (row.kind === 'release' ? -row.amountCents : row.kind === 'invoice' ? row.amountCents : 0),
    )

    const part = parts[index]

    if (part !== undefined) {
      const before = current.get(id)

      current.set(id, before === undefined ? part : addSplits(before, part))
    }
  }

  // A cash discount granted keeps its parts at the rates it was granted at,
  // as the check of the correction holds them: the money goes over what the
  // invoice asks for besides them.
  const granted = rows
    .map((row) => row.discountSplit as BilledAmount | null)
    .filter((split): split is BilledAmount => split !== null)
  const whole = granted.reduce(
    (rest, split) => addSplits(rest, negated(split)),
    invoice.content.billed,
  )
  const chart = await chosenChartOf(tx)
  let settled = 0

  for (const paymentId of order) {
    const paid = Math.max(money.get(paymentId) ?? 0, 0)
    const upTo = Math.min(settled + paid, Math.max(whole.grossCents, 0))
    const from = Math.min(settled, upTo)
    const target = addSplits(receivedShare(whole, upTo), negated(receivedShare(whole, from)))
    const now = current.get(paymentId)
    const difference = now === undefined ? target : addSplits(target, negated(now))

    settled += paid

    // Moved only where a rate's gross differs; a cent between net and tax of
    // one rate is the rounding of another whole, not a part that moved.
    if (difference.byRate.every((entry) => entry.grossCents === 0)) {
      continue
    }

    const [row] = await tx
      .insert(paymentAllocations)
      .values({
        tenantId,
        paymentId: paymentId as never,
        kind: 'reshare',
        documentId: invoice.id,
        correctionId: correction.id as never,
        amountCents: 0,
        allocatedOn: correction.on,
        split: difference,
      })
      .returning()

    if (chart === null || row === undefined) {
      continue
    }

    // Booked as a change after section 17 (1) UStG in the period of the
    // correction, also for a payment from before the chart was chosen: its
    // tax was declared then, and the change is declared now, as giving back
    // a release of it is (#330, #1236).
    const { booking, cashAccounting } = await allocationBookingFor(tx, chart, invoice)
    const draft = allocationPosting(chart, {
      booking,
      taxTreatment: invoice.content.taxTreatment,
      split: difference,
      bookedOn: await firstOpenDayFrom(tx, chart, correction.on),
      documentDate: correction.on,
      // Within the 60 characters of a booking text.
      text: `Umverteilung je Satz, ${correction.number ?? ''} zu ${invoice.number ?? ''}`,
    })

    if (draft !== null) {
      await book(tx, {
        tenantId,
        chart,
        draft,
        paymentId: paymentId as never,
        allocationId: row.id,
        cashAccounting,
      })
    }
  }
}

/** A part turned round, for a release that gives it back (#330). */
function negated(part: BilledAmount): BilledAmount {
  const back = (cents: number) => (cents === 0 ? 0 : -cents)

  return {
    netCents: back(part.netCents),
    taxCents: back(part.taxCents),
    grossCents: back(part.grossCents),
    byRate: part.byRate.map((entry) => ({
      ...entry,
      netCents: back(entry.netCents),
      taxCents: back(entry.taxCents),
      grossCents: back(entry.grossCents),
    })),
  }
}

/**
 * What an allocation settles on its invoice: the amount and the cash
 * discount granted with it (#329), and a release takes back what it gives
 * back (#330).
 */
function settledBy(row: Pick<AllocationRow, 'kind' | 'amountCents' | 'discountCents'>): number {
  return row.kind === 'release' ? -row.amountCents : row.amountCents + row.discountCents
}

/** What an allocation takes of its payment, in SQL: a release gives back (#330). */
const takenSql = sql`case when ${paymentAllocations.kind} = 'release' then -${paymentAllocations.amountCents} else ${paymentAllocations.amountCents} end`

function addSplits(left: BilledAmount, right: BilledAmount): BilledAmount {
  const rates = [...new Set([...left.byRate, ...right.byRate].map((entry) => entry.rate))]

  return {
    netCents: left.netCents + right.netCents,
    taxCents: left.taxCents + right.taxCents,
    grossCents: left.grossCents + right.grossCents,
    byRate: rates.map((rate) => {
      const one = left.byRate.find((entry) => entry.rate === rate)
      const other = right.byRate.find((entry) => entry.rate === rate)
      const base = (one ?? other) as BilledAmount['byRate'][number]

      return {
        ...base,
        netCents: (one?.netCents ?? 0) + (other?.netCents ?? 0),
        taxCents: (one?.taxCents ?? 0) + (other?.taxCents ?? 0),
        grossCents: (one?.grossCents ?? 0) + (other?.grossCents ?? 0),
      }
    }),
  }
}

/**
 * What a final invoice takes off as received on a progress invoice: the sum
 * of the parts its payments paid, so that what the final invoice books and
 * what the payments booked add up to the cent, or, while a payment from
 * before #327 is not worked out, the share of the sum.
 */
export function receivedOf(billed: BilledAmount, paid: Received | undefined): BilledAmount {
  // Never more than the invoice asks for: what came in on it is checked
  // against what is open, so more would be a fault, not money.
  if (paid?.split && paid.split.grossCents <= Math.max(billed.grossCents, 0)) {
    return paid.split
  }

  if (paid?.split) {
    return billed
  }

  return receivedShare(billed, Math.min(paid?.cents ?? 0, Math.max(billed.grossCents, 0)))
}

/**
 * What a final invoice takes off as the cash discount granted on a progress
 * invoice (#1226), beside `received`: the discount, but never more than the
 * progress invoice still asks for besides what came in. A Rechnungskorrektur
 * gives back what was paid as money and leaves a discount granted (#330); once
 * it took the progress invoice back that far, the discount takes nothing off
 * that the invoice still asks for.
 */
export function discountedOf(
  billed: BilledAmount,
  received: BilledAmount,
  paid: Received | undefined,
): BilledAmount | null {
  const discount = paid?.discount ?? null
  const room = Math.max(Math.max(billed.grossCents, 0) - received.grossCents, 0)

  if (discount === null || discount.grossCents <= 0 || room === 0) {
    return null
  }

  return discount.grossCents <= room ? discount : receivedShare(discount, room)
}

// --- Payments from before #327 -----------------------------------------------

/** Whether an allocation has its own booking in the journal. */
async function allocationBooked(tx: TenantTransaction, allocationId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.allocationId, allocationId as never),
        eq(journalEntries.kind, 'regular'),
        isNull(journalEntries.documentId),
      ),
    )
    .limit(1)

  return row !== undefined
}

/**
 * Works out the part of its invoice that payments from before #327 pay where
 * they stay outside the journal, received before the business chose its chart:
 * nothing else fills it in, and the income statement counts receipts by it
 * (#341), whether they are booked or not. Run once per business at the start
 * of the server, as `bookPendingPayments`; afterwards none is left to find.
 */
export async function completeOldSplits(tx: TenantTransaction): Promise<void> {
  const invoiceIds = await tx
    .selectDistinct({ id: paymentAllocations.documentId })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(
        eq(payments.journal, 'outside'),
        isNull(payments.reversedAt),
        eq(paymentAllocations.kind, 'invoice'),
        isNull(paymentAllocations.split),
      ),
    )
    .orderBy(asc(paymentAllocations.documentId))

  for (const { id } of invoiceIds) {
    const invoice = await invoiceFor(tx, id as DocumentId, { lock: true })

    if (typeof invoice !== 'string') {
      await settledSplits(tx, invoice, await activeAllocationsOf(tx, invoice.id))
    }
  }
}

/**
 * Books the payments of a business that were recorded before #327 once it
 * kept a journal (migration 0167 left them `pending`), and works out the part
 * of its invoice each of their allocations pays. In the order they came in,
 * each on the first open day from its own. Run once per business at the start
 * of the server; a payment booked by an earlier run is not `pending` any more.
 */
export async function bookPendingPayments(
  tx: TenantTransaction,
  tenantId: TenantId,
): Promise<number> {
  // Their invoices first, in the order of their keys, then the payments: the
  // order in which setting off and reversing lock them. The other way round,
  // a credit set off at the same moment would wait for it in a circle.
  const invoiceIds = await tx
    .selectDistinct({ id: paymentAllocations.documentId })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(payments.journal, 'pending'), isNotNull(paymentAllocations.documentId)))

  if (invoiceIds.length > 0) {
    await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        inArray(
          documents.id,
          invoiceIds.map((row) => row.id as DocumentId),
        ),
      )
      .orderBy(asc(documents.id))
      .for('update')
  }

  const pending = await tx
    .select()
    .from(payments)
    .where(eq(payments.journal, 'pending'))
    .orderBy(asc(payments.receivedOn), asc(payments.createdAt))
    .for('no key update')

  if (pending.length === 0) {
    return 0
  }

  const chart = await chosenChartOf(tx)

  for (const payment of pending) {
    const allocations = await tx
      .select()
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentId, payment.id))
    const invoices: Invoice[] = []

    for (const allocation of allocations) {
      if (allocation.documentId === null) {
        continue
      }

      const invoice = await invoiceFor(tx, allocation.documentId, { lock: true })

      if (typeof invoice !== 'string') {
        invoices.push(invoice)
      }
    }

    const books = chart !== null && payment.reversedAt === null

    if (books && chart !== null) {
      await bookReceipt(
        tx,
        tenantId,
        chart,
        payment,
        invoicesText(
          'Zahlung',
          invoices.map((invoice) => invoice.number),
        ),
      )
    }

    for (const invoice of invoices) {
      const all = await activeAllocationsOf(tx, invoice.id)
      const splits = (await settledSplits(tx, invoice, all)).parts

      if (!books || chart === null) {
        continue
      }

      for (const [index, allocation] of all.entries()) {
        // Booked already where a credit of it was set off before this run.
        if (
          allocation.kind === 'invoice' &&
          allocation.paymentId === payment.id &&
          !(await allocationBooked(tx, allocation.id))
        ) {
          await bookAllocation(
            tx,
            tenantId,
            chart,
            allocation,
            invoice,
            splits[index] as BilledAmount,
            `Zahlung ${invoice.number ?? ''}`,
            // A discount with it, which no payment from before #327 has;
            // passed all the same, so that this way books what `allocate` does.
            (allocation.discountSplit as BilledAmount | null) ?? null,
          )
        }
      }
    }

    await tx
      .update(payments)
      .set({ journal: books ? 'booked' : 'outside' })
      .where(eq(payments.id, payment.id))
  }

  return pending.length
}
