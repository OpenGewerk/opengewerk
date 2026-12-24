import {
  type Chart,
  type CustomerId,
  type DocumentId,
  type JournalEntry,
  type JournalEntryDraft,
  type JournalEntryId,
  type JournalLine,
  journalEntryProblem,
  type JournalPeriod,
  reversalLines,
  type TenantId,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm'

import { inTheLists } from '../privacy/customer-erasure.js'
import {
  customers,
  journalEntries,
  journalLines,
  journalPeriods,
  ownAccounts,
} from './schema/index.js'

/**
 * The numbers of the own accounts of the business in its chart, held until
 * the transaction ends (`FOR KEY SHARE`), for a booking that is checked
 * against them. Removing one of them waits for the booking, and then the key
 * of its line refuses it; read without the lock, an account removed between
 * the check and the line would leave a line on an account that is gone.
 */
export async function ownAccountsForBooking(
  tx: TenantTransaction,
  chart: Chart,
): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ number: ownAccounts.number })
    .from(ownAccounts)
    .where(eq(ownAccounts.chart, chart))
    .for('key share')

  return new Set(rows.map((row) => row.number))
}

/** What `book` writes beside the draft. */
export interface Booking {
  readonly tenantId: TenantId
  readonly chart: Chart
  readonly draft: JournalEntryDraft
  /** The document the booking books, from #322 on. */
  readonly documentId?: DocumentId
  /** The payment the booking books, and the allocation of it (#327). */
  readonly paymentId?: string
  readonly allocationId?: string
  /** The customer an opening booking is about (#1291). */
  readonly customerId?: CustomerId | null
  /** For the booking of a document: whether it was taxed on what was received (#1230). */
  readonly cashAccounting?: boolean
}

type EntryRow = typeof journalEntries.$inferSelect
type LineRow = typeof journalLines.$inferSelect

function entryFrom(row: EntryRow, lines: readonly LineRow[]): JournalEntry {
  return {
    id: row.id,
    kind: row.kind as JournalEntry['kind'],
    number: row.number,
    year: row.year,
    bookedOn: row.bookedOn,
    documentDate: row.documentDate,
    text: row.text,
    reverses: row.reversesId,
    lines: lines
      .filter((line) => line.entryId === row.id)
      .sort((left, right) => left.position - right.position)
      .map((line) => ({
        account: line.account,
        side: line.side as JournalLine['side'],
        amountCents: line.amountCents,
        taxKey: line.taxKey,
      })),
  }
}

/** A draft `book` turned away, with the sentence of `journalEntryProblem`. */
export class BookingRefused extends Error {}

/**
 * Writes a booking with its lines and seals it, in the transaction it is
 * given (#321). The draft is checked by `journalEntryProblem` here, against
 * the own accounts held for the transaction, so that every caller books only
 * on accounts the business keeps; the database knows no shipped account and
 * cannot check that. It draws the number, checks the month and, at the seal,
 * that debit and credit are equal.
 */
export async function book(tx: TenantTransaction, booking: Booking): Promise<JournalEntry> {
  const problem = journalEntryProblem(
    booking.chart,
    booking.draft,
    await ownAccountsForBooking(tx, booking.chart),
  )

  if (problem !== null) {
    throw new BookingRefused(problem)
  }

  return write(tx, booking.tenantId, booking.chart, {
    kind: booking.draft.kind,
    bookedOn: booking.draft.bookedOn,
    documentDate: booking.draft.documentDate,
    text: booking.draft.text.trim(),
    documentId: booking.documentId ?? null,
    paymentId: booking.paymentId ?? null,
    allocationId: booking.allocationId ?? null,
    customerId: booking.customerId ?? null,
    reversesId: null,
    cashAccounting: booking.cashAccounting ?? null,
    lines: booking.draft.lines,
  })
}

/**
 * Cancels a booking by a reversal: a booking of its own on a day, with the
 * lines of the one it cancels turned round and its text after "Storno". The
 * database refuses a second reversal of the same booking and a reversal of a
 * reversal.
 */
export async function reverse(
  tx: TenantTransaction,
  tenantId: TenantId,
  original: JournalEntry,
  chart: Chart,
  bookedOn: string,
  /**
   * The cancellation of the document whose booking this reverses (#322), and
   * its date: the reversal then names that document, so it carries its date
   * and not the one of the invoice it cancels. A reversal of a booking of a
   * payment names the payment and its allocation, as the booking does (#327).
   */
  options: {
    readonly documentId?: DocumentId
    readonly documentDate?: string
    readonly paymentId?: string
    readonly allocationId?: string
  } = {},
): Promise<JournalEntry> {
  const text = `Storno ${String(original.year)}-${String(original.number)}: ${original.text}`

  return write(tx, tenantId, chart, {
    kind: 'reversal',
    bookedOn,
    documentDate: options.documentDate ?? original.documentDate,
    text: [...text].slice(0, 60).join('').trim(),
    documentId: options.documentId ?? null,
    paymentId: options.paymentId ?? null,
    allocationId: options.allocationId ?? null,
    reversesId: original.id,
    lines: reversalLines(original.lines),
  })
}

async function write(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  entry: {
    readonly kind: JournalEntry['kind']
    readonly bookedOn: string
    readonly documentDate: string
    readonly text: string
    readonly documentId: DocumentId | null
    readonly paymentId: string | null
    readonly allocationId: string | null
    readonly customerId?: CustomerId | null
    readonly reversesId: JournalEntryId | null
    readonly cashAccounting?: boolean | null
    readonly lines: readonly JournalLine[]
  },
): Promise<JournalEntry> {
  const [row] = await tx
    .insert(journalEntries)
    .values({
      tenantId,
      chart,
      kind: entry.kind,
      bookedOn: entry.bookedOn,
      documentDate: entry.documentDate,
      text: entry.text,
      documentId: entry.documentId,
      paymentId: entry.paymentId as never,
      allocationId: entry.allocationId as never,
      customerId: entry.customerId ?? null,
      reversesId: entry.reversesId,
      cashAccounting: entry.cashAccounting ?? null,
    })
    .returning()

  if (!row) {
    throw new Error('The insert returned no booking')
  }

  const lines = await tx
    .insert(journalLines)
    .values(
      entry.lines.map((line, index) => ({
        tenantId,
        entryId: row.id,
        position: index + 1,
        account: line.account,
        side: line.side,
        amountCents: line.amountCents,
        taxKey: line.taxKey,
      })),
    )
    .returning()
  const [sealed] = await tx
    .update(journalEntries)
    .set({ postedAt: new Date() })
    .where(eq(journalEntries.id, row.id))
    .returning()

  return entryFrom(sealed ?? row, lines)
}

/** The bookings booked in a month, as a condition on `journal_entries`. */
function bookedIn(period: JournalPeriod) {
  const day = (year: number, month: number) =>
    `${String(year)}-${String(month).padStart(2, '0')}-01`
  const from = day(period.year, period.month)
  const until = period.month === 12 ? day(period.year + 1, 1) : day(period.year, period.month + 1)

  return and(gte(journalEntries.bookedOn, from), lt(journalEntries.bookedOn, until))
}

/**
 * The bookings of a month, in the order of their numbers, with their lines.
 * The lines come by the month as well, not by a list of the bookings, which
 * a full month would make longer than a statement takes parameters.
 */
export async function bookingsOf(
  tx: TenantTransaction,
  period: JournalPeriod,
): Promise<JournalEntry[]> {
  const rows = await tx
    .select()
    .from(journalEntries)
    .where(bookedIn(period))
    .orderBy(asc(journalEntries.number))

  if (rows.length === 0) {
    return []
  }

  const lines = await tx
    .select()
    .from(journalLines)
    .where(
      inArray(
        journalLines.entryId,
        tx.select({ id: journalEntries.id }).from(journalEntries).where(bookedIn(period)),
      ),
    )

  const byEntry = new Map<string, LineRow[]>()

  for (const line of lines) {
    const ofEntry = byEntry.get(line.entryId)

    if (ofEntry === undefined) {
      byEntry.set(line.entryId, [line])
    } else {
      ofEntry.push(line)
    }
  }

  return rows.map((row) => entryFrom(row, byEntry.get(row.id) ?? []))
}

/**
 * The customer each opening of a month names (#1291), by booking, as long as
 * the lists show him.
 */
export async function namedCustomersOf(
  tx: TenantTransaction,
  period: JournalPeriod,
): Promise<Map<string, { readonly id: string; readonly name: string }>> {
  const rows = await tx
    .select({ id: journalEntries.id, customerId: customers.id, name: customers.name })
    .from(journalEntries)
    .innerJoin(customers, eq(customers.id, journalEntries.customerId))
    .where(and(bookedIn(period), inTheLists(sql`${journalEntries.customerId}`)))

  return new Map(
    rows.map((row) => [row.id as string, { id: row.customerId as string, name: row.name }]),
  )
}

/**
 * The reversal of each booking of a month, by the booking it cancels, with
 * its year and number: also one in a later month, so that a booking of
 * January shows that February cancelled it.
 */
export async function reversalsOf(
  tx: TenantTransaction,
  period: JournalPeriod,
): Promise<Map<string, { readonly year: number; readonly number: number }>> {
  const rows = await tx
    .select({
      reverses: journalEntries.reversesId,
      year: journalEntries.year,
      number: journalEntries.number,
    })
    .from(journalEntries)
    .where(
      inArray(
        journalEntries.reversesId,
        tx.select({ id: journalEntries.id }).from(journalEntries).where(bookedIn(period)),
      ),
    )

  return new Map(
    rows.flatMap((row) =>
      row.reverses === null
        ? []
        : [[row.reverses, { year: row.year, number: row.number }] as const],
    ),
  )
}

/** One booking with its lines, or null. */
export async function bookingOf(
  tx: TenantTransaction,
  id: JournalEntryId,
): Promise<(JournalEntry & { readonly reversedBy: JournalEntryId | null }) | null> {
  const [row] = await tx.select().from(journalEntries).where(eq(journalEntries.id, id))

  if (!row) {
    return null
  }

  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, id))
  const [reversal] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.reversesId, id))

  return { ...entryFrom(row, lines), reversedBy: reversal?.id ?? null }
}

/** Closes a month. The database refuses a month that is not over and one closed already. */
export async function closePeriod(
  tx: TenantTransaction,
  tenantId: TenantId,
  period: JournalPeriod,
): Promise<void> {
  await tx.insert(journalPeriods).values({ tenantId, year: period.year, month: period.month })
}

/** The months of a year the business has closed, with when. */
export async function closedPeriodsOf(tx: TenantTransaction, year: number) {
  return tx
    .select({
      month: journalPeriods.month,
      lockedAt: journalPeriods.lockedAt,
      lockedBy: journalPeriods.lockedBy,
    })
    .from(journalPeriods)
    .where(eq(journalPeriods.year, year))
    .orderBy(asc(journalPeriods.month))
}
