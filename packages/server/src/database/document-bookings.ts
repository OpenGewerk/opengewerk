import {
  type BilledAmount,
  bookingDayOf,
  type Chart,
  chartStart,
  type DocumentContent,
  type DocumentId,
  isBookedDocument,
  type IsoDate,
  type JournalEntry,
  type JournalEntryId,
  type JournalLine,
  postingOfDocument,
  receivedShare,
  supplyDateOf,
  type TenantId,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'

import { book, bookingOf, reverse } from './journal.js'
import { parameterAt } from './parameters.js'
import {
  chartChoices,
  documents,
  journalEntries,
  journalPeriods,
  paymentAllocations,
  payments,
} from './schema/index.js'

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
  const outsideJournal = await unbookedOf(tx, content.deductions)
  const late =
    cashAccounting || content.kind === 'progress_invoice' || content.taxTreatment !== 'standard'
      ? null
      : await paidAfterTheWork(
          tx,
          content.deductions
            .map((deduction) => deduction.number)
            .filter((number) => !outsideJournal.includes(number)),
          supplyDateOf(content),
        )
  const draft = postingOfDocument(
    chart,
    { ...content, kind: content.kind },
    {
      cashAccounting,
      bookedOn,
      outsideJournal,
      receivedByWork: late?.receivedByWork ?? {},
      discountedByWork: late?.discountedByWork ?? {},
      unreturned:
        cashAccounting || content.kind === 'progress_invoice' || content.taxTreatment !== 'standard'
          ? {}
          : await unreturnedReleases(
              tx,
              content.deductions
                .map((deduction) => deduction.number)
                .filter((number) => !outsideJournal.includes(number)),
            ),
    },
  )

  if (draft === null) {
    return null
  }

  // The taxation goes with the booking (#1230): its lines do not always
  // tell it, and the setting can change after it.
  const entry = await book(tx, { tenantId, chart, draft, documentId, cashAccounting })

  // The payments that came in after the work moved their tax when they came
  // (#327); this booking moves it with the work, so theirs are reversed, in
  // the period they were booked in.
  for (const allocation of late?.bookings ?? []) {
    const original = await bookingOf(tx, allocation.entryId)

    if (original === null || original.reversedBy !== null) {
      continue
    }

    await reverse(
      tx,
      tenantId,
      original,
      chart,
      await firstOpenDayFrom(tx, chart, original.bookedOn as IsoDate),
      {
        // Named by the final invoice, so that its cancellation finds them.
        documentId,
        documentDate: content.documentDate,
        paymentId: allocation.paymentId,
        allocationId: allocation.allocationId,
      },
    )
  }

  return entry
}

/**
 * Under accrual accounting, what came in on the progress invoices a final
 * invoice takes off by the day of its work, for those on which something
 * came in after that day, and the bookings those later payments made (#327).
 *
 * A payment on a progress invoice before the work is done is a payment in
 * advance: its tax arises when it comes in (section 13 (1) no. 1 a sentence 4
 * UStG), and it books that tax then. One that comes after the day of the work
 * but before the final invoice is issued pays work already done, whose tax
 * arose on that day; booked when it came, it would land in a later VAT
 * return. The final invoice books it with the work instead, and the booking
 * of the payment is reversed.
 */
async function paidAfterTheWork(
  tx: TenantTransaction,
  numbers: readonly string[],
  workDay: IsoDate,
): Promise<{
  readonly receivedByWork: Record<string, BilledAmount | null>
  /** By number, the cash discount granted with what came in by the day of the work (#1226). */
  readonly discountedByWork: Record<string, BilledAmount | null>
  readonly bookings: readonly {
    readonly entryId: JournalEntryId
    readonly paymentId: string
    readonly allocationId: string
  }[]
} | null> {
  if (numbers.length === 0) {
    return null
  }

  const rows = await tx
    .select({
      number: documents.number,
      allocationId: paymentAllocations.id,
      paymentId: paymentAllocations.paymentId,
      amountCents: paymentAllocations.amountCents,
      allocatedOn: paymentAllocations.allocatedOn,
      split: paymentAllocations.split,
      discountSplit: paymentAllocations.discountSplit,
      journal: payments.journal,
      kind: paymentAllocations.kind,
    })
    .from(paymentAllocations)
    .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(
        inArray(documents.number, [...numbers]),
        eq(documents.kind, 'progress_invoice'),
        inArray(paymentAllocations.kind, ['invoice', 'release', 'reshare']),
        isNull(payments.reversedAt),
      ),
    )
    .orderBy(asc(paymentAllocations.allocatedOn), asc(paymentAllocations.createdAt))
  // A payment from before #327 not booked yet leaves its progress invoice as
  // it is: what came in by the day is not known to the cent while its part is
  // not worked out, and the run at the start books its tax once it is, so it
  // is not moved here as well.
  // So does a progress invoice a Rechnungskorrektur gave money back of
  // (#330): which payment paid the work after its day is no longer one
  // allocation, and its tax stays booked on the day the payment came.
  const unknown = new Set(
    rows
      .filter(
        (row) =>
          row.split === null ||
          row.journal === 'pending' ||
          row.kind === 'release' ||
          // Its parts moved between rates after a correction (#1236).
          row.kind === 'reshare',
      )
      .map((row) => row.number),
  )
  const candidates = rows.filter(
    (row) => (row.allocatedOn as IsoDate) > workDay && !unknown.has(row.number),
  )

  if (candidates.length === 0) {
    return null
  }

  // An allocation whose bookings are all reversed has nothing left to move.
  // One whose booking an earlier final invoice reversed has a booking alive
  // again once that final invoice was cancelled: the cancellation made the
  // tax due again with a booking of its own, which names the allocation, and
  // this final invoice moves it with the work as the first one did.
  const entries = await tx
    .select({
      id: journalEntries.id,
      paymentId: journalEntries.paymentId,
      allocationId: journalEntries.allocationId,
      // Written out: an outer column in a template may come without its table.
      reversed: sql<boolean>`exists (select 1 from journal_entries r where r.reverses_id = journal_entries.id)`,
    })
    .from(journalEntries)
    .where(
      and(
        inArray(journalEntries.allocationId, candidates.map((row) => row.allocationId) as never[]),
        eq(journalEntries.kind, 'regular'),
      ),
    )
  const alive = new Set(
    entries.filter((entry) => !entry.reversed).map((entry) => entry.allocationId as string),
  )
  const settled = new Set(
    entries
      .filter((entry) => entry.reversed && !alive.has(entry.allocationId as string))
      .map((entry) => entry.allocationId as string),
  )
  const late = candidates.filter((row) => !settled.has(row.allocationId))
  const lateIds = new Set<string>(late.map((row) => row.allocationId))
  const lateNumbers = new Set(late.map((row) => row.number ?? ''))

  if (lateNumbers.size === 0) {
    return null
  }

  const receivedByWork: Record<string, BilledAmount | null> = {}
  const discountedByWork: Record<string, BilledAmount | null> = {}

  for (const number of lateNumbers) {
    const byWork = rows.filter((row) => row.number === number && !lateIds.has(row.allocationId))

    receivedByWork[number] = byWork.reduce<BilledAmount | null>((sum, row) => {
      const split = row.split as BilledAmount | null

      return split === null ? sum : sum === null ? split : addAmounts(sum, split)
    }, null)
    // The discount granted with a payment that came in after the work is
    // reversed with its booking; the final invoice books it again (#1226).
    discountedByWork[number] = byWork.reduce<BilledAmount | null>((sum, row) => {
      const split = row.kind === 'invoice' ? (row.discountSplit as BilledAmount | null) : null

      return split === null ? sum : sum === null ? split : addAmounts(sum, split)
    }, null)
  }

  return {
    receivedByWork,
    discountedByWork,
    bookings: entries
      .filter((entry) => !entry.reversed && lateIds.has(entry.allocationId as string))
      .map((entry) => ({
        entryId: entry.id as JournalEntryId,
        paymentId: entry.paymentId as string,
        allocationId: entry.allocationId as string,
      })),
  }
}

/**
 * By number, what the Rechnungskorrekturen of these progress invoices gave
 * back as credit and the customer has not had back as money yet (#330,
 * #1255). A payment made the tax of what it paid due; a correction took that
 * part off the tax not due, and the tax goes back there only with the money
 * (`returnedOf` in the payments). A final invoice books the whole work, and
 * money going back after it moves no tax: it moves the tax of these parts
 * back itself, or it would stay due and missing from the tax not due.
 *
 * Worked out as `returnedOf` uses releases up: per payment the releases in the
 * order they were written, what its refunds and settings off gave back used
 * up from the first on.
 */
async function unreturnedReleases(
  tx: TenantTransaction,
  numbers: readonly string[],
): Promise<Record<string, BilledAmount>> {
  const found: Record<string, BilledAmount> = {}

  if (numbers.length === 0) {
    return found
  }

  const ours = await tx
    .select({ paymentId: paymentAllocations.paymentId })
    .from(paymentAllocations)
    .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(
      and(
        inArray(documents.number, [...numbers]),
        eq(documents.kind, 'progress_invoice'),
        eq(paymentAllocations.kind, 'release'),
        isNull(payments.reversedAt),
      ),
    )

  for (const paymentId of new Set(ours.map((row) => row.paymentId as string))) {
    const releases = await tx
      .select({ number: documents.number, split: paymentAllocations.split })
      .from(paymentAllocations)
      .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
      .where(
        and(
          eq(paymentAllocations.paymentId, paymentId as never),
          eq(paymentAllocations.kind, 'release'),
        ),
      )
      // The order of writing, as `returnedOf` takes them.
      .orderBy(asc(paymentAllocations.id))
    const [given] = await tx
      .select({
        cents: sql<string>`coalesce(sum((${paymentAllocations.returnedSplit} ->> 'grossCents')::bigint), 0)`,
      })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentId, paymentId as never))
    let usedUp = Number(given?.cents ?? 0)

    for (const release of releases) {
      if (release.split === null) {
        continue
      }

      const whole = release.split as BilledAmount
      const back = Math.min(usedUp, whole.grossCents)

      usedUp -= back

      const number = release.number ?? ''

      if (back === whole.grossCents || !numbers.includes(number)) {
        continue
      }

      const returned = receivedShare(whole, back)
      const left: BilledAmount = {
        netCents: whole.netCents - returned.netCents,
        taxCents: whole.taxCents - returned.taxCents,
        grossCents: whole.grossCents - returned.grossCents,
        byRate: whole.byRate.map((entry) => {
          const part = returned.byRate.find((each) => each.rate === entry.rate)

          return {
            ...entry,
            netCents: entry.netCents - (part?.netCents ?? 0),
            taxCents: entry.taxCents - (part?.taxCents ?? 0),
            grossCents: entry.grossCents - (part?.grossCents ?? 0),
          }
        }),
      }

      found[number] = found[number] ? addAmounts(found[number], left) : left
    }
  }

  return found
}

function addAmounts(left: BilledAmount, right: BilledAmount): BilledAmount {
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
  const bookedOn = await firstOpenDayFrom(tx, chart, from)
  const reversal = await reverse(tx, tenantId, original, chart, bookedOn, {
    documentId: cancellation.id,
    documentDate: cancellation.documentDate,
  })

  await returnLateTax(tx, tenantId, chart, cancelled, cancellation, bookedOn)

  return reversal
}

/**
 * A final invoice issued under accrual accounting moved the tax of payments
 * that came in after the work to the work and reversed what those payments
 * had booked (#327). Cancelled, it takes the tax of the work back; the tax of
 * those payments falls due again, as it did when they came in, with a booking
 * of the cancellation on its day for each of them. Their bookings cannot be
 * booked a second time, and a reversal is not reversed.
 *
 * Each of those bookings names its payment and allocation, so that reversing
 * the payment later reverses it too, and the tax goes with the money.
 */
async function returnLateTax(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  cancelled: DocumentId,
  cancellation: { readonly id: DocumentId; readonly documentDate: IsoDate },
  bookedOn: IsoDate,
): Promise<void> {
  const reversals = await tx
    .select({
      id: journalEntries.id,
      paymentId: journalEntries.paymentId,
      allocationId: journalEntries.allocationId,
    })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.documentId, cancelled),
        eq(journalEntries.kind, 'reversal'),
        isNotNull(journalEntries.allocationId),
      ),
    )
    .orderBy(asc(journalEntries.year), asc(journalEntries.number))

  for (const row of reversals) {
    const booked = await bookingOf(tx, row.id as JournalEntryId)
    // What the reversal booked, turned round: the booking of the payment again.
    const lines: JournalLine[] = (booked?.lines ?? []).map((line) => ({
      account: line.account,
      side: line.side === 'debit' ? 'credit' : 'debit',
      amountCents: line.amountCents,
      taxKey: line.taxKey,
    }))

    if (lines.length === 0) {
      continue
    }

    await book(tx, {
      tenantId,
      chart,
      documentId: cancellation.id,
      paymentId: row.paymentId as string,
      allocationId: row.allocationId as string,
      draft: {
        kind: 'regular',
        bookedOn,
        documentDate: cancellation.documentDate,
        text: 'Steuer der Abschlagszahlung wieder fällig',
        lines,
      },
    })
  }
}
