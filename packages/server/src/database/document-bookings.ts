import {
  bookingDayOf,
  type Chart,
  chartStart,
  type DocumentContent,
  type DocumentId,
  isBookedDocument,
  type IsoDate,
  type JournalEntry,
  type JournalEntryId,
  postingOfDocument,
  supplyDateOf,
  type TenantId,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, gte, inArray } from 'drizzle-orm'

import { book, bookingOf, reverse } from './journal.js'
import { parameterAt } from './parameters.js'
import { chartChoices, documents, journalEntries, journalPeriods } from './schema/index.js'

/** The chart the business chose, or null before it chose one and keeps no journal yet. */
export async function chosenChartOf(tx: TenantTransaction): Promise<Chart | null> {
  const [row] = await tx.select({ chart: chartChoices.chart }).from(chartChoices)

  return (row?.chart as Chart | undefined) ?? null
}

const dayOf = (year: number, month: number) =>
  `${String(year)}-${String(month).padStart(2, '0')}-01` as IsoDate

/**
 * The first day from `day` on that the journal takes a booking (decided by
 * Moritz on 30.11.2026): the day itself where its month is open, else the
 * first of the next month that is. The document keeps its own date; GoBD
 * Rz. 87 allows a booking of an upstream system up to the end of the month
 * after. Not before the chart of OpenGewerk begins, which has no accounts for
 * the days before.
 */
export async function firstOpenDayFrom(
  tx: TenantTransaction,
  chart: Chart,
  day: IsoDate,
): Promise<IsoDate> {
  const start = day < chartStart(chart) ? chartStart(chart) : day
  let year = Number(start.slice(0, 4))
  let month = Number(start.slice(5, 7))
  const closed = await tx
    .select({ year: journalPeriods.year, month: journalPeriods.month })
    .from(journalPeriods)
    .where(gte(journalPeriods.year, year))
  const isClosed = (y: number, m: number) =>
    closed.some((period) => period.year === y && period.month === m)

  if (!isClosed(year, month)) {
    return start
  }

  // Only a month that is over can be closed, so an open one comes.
  do {
    month += 1

    if (month > 12) {
      month = 1
      year += 1
    }
  } while (isClosed(year, month))

  return dayOf(year, month)
}

/**
 * The progress invoices a document takes off that have no booking in the
 * journal, by number: issued before the business chose its chart. A number
 * names one document of a business (`documents_number_unique`).
 */
async function unbookedOf(
  tx: TenantTransaction,
  deductions: DocumentContent['deductions'],
): Promise<string[]> {
  const numbers = deductions.map((deduction) => deduction.number)

  if (numbers.length === 0) {
    return []
  }

  const booked = await tx
    .select({ number: documents.number })
    .from(documents)
    .innerJoin(
      journalEntries,
      and(eq(journalEntries.documentId, documents.id), eq(journalEntries.kind, 'regular')),
    )
    .where(inArray(documents.number, numbers))
  const found = new Set(booked.map((row) => row.number))

  return numbers.filter((number) => !found.has(number))
}

/**
 * Books a document in the transaction that issues it (#322; decided by Moritz
 * on 30.11.2026: no issued document without its booking, and a booking that
 * fails keeps the document from being issued). Nothing for a kind that books
 * nothing, and nothing before the business chose its chart: without one it
 * keeps no journal.
 *
 * Whether the business is taxed on what it received is read on the day of the
 * work, as the content of the document reads it.
 */
export async function bookDocument(
  tx: TenantTransaction,
  tenantId: TenantId,
  documentId: DocumentId,
  content: DocumentContent,
): Promise<JournalEntry | null> {
  if (!isBookedDocument(content.kind)) {
    return null
  }

  const chart = await chosenChartOf(tx)

  if (chart === null) {
    return null
  }

  const cashAccounting =
    (await parameterAt(tx, 'cash_accounting.permitted', supplyDateOf(content)))?.value === 1
  const bookedOn = await firstOpenDayFrom(tx, chart, bookingDayOf(content, cashAccounting))
  const draft = postingOfDocument(
    chart,
    { ...content, kind: content.kind },
    {
      cashAccounting,
      bookedOn,
      outsideJournal: await unbookedOf(tx, content.deductions),
    },
  )

  if (draft === null) {
    return null
  }

  return book(tx, { tenantId, chart, draft, documentId })
}

/**
 * Reverses the booking of a cancelled invoice with its cancellation, on the
 * cancellation's day or the first open one after, and never before the
 * booking it cancels. An invoice issued before it booked into the journal has
 * nothing to reverse.
 */
export async function reverseDocumentBooking(
  tx: TenantTransaction,
  tenantId: TenantId,
  cancelled: DocumentId,
  cancellation: { readonly id: DocumentId; readonly documentDate: IsoDate },
): Promise<JournalEntry | null> {
  const [entry] = await tx
    .select({ id: journalEntries.id, chart: journalEntries.chart })
    .from(journalEntries)
    .where(and(eq(journalEntries.documentId, cancelled), eq(journalEntries.kind, 'regular')))

  if (!entry) {
    return null
  }

  const original = await bookingOf(tx, entry.id as JournalEntryId)

  if (original === null) {
    return null
  }

  const chart = entry.chart as Chart
  const from =
    cancellation.documentDate < original.bookedOn ? original.bookedOn : cancellation.documentDate

  return reverse(tx, tenantId, original, chart, await firstOpenDayFrom(tx, chart, from), {
    documentId: cancellation.id,
    documentDate: cancellation.documentDate,
  })
}
