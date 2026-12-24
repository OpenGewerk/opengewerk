import {
  accountFor,
  amountTooLarge,
  berlinClock,
  type CashEntry,
  type CashEntryKind,
  cashEntryKindLabels,
  cashEntryProblem,
  type CashMovement,
  cashPosting,
  type CashPosting,
  ChartError,
  type CashReceiptTax,
  type Chart,
  firstBelowNothing,
  type IsoDate,
  type JournalEntryId,
  largestPaymentCents,
  type PaymentAccount,
  shippedRules,
  type TenantId,
  type WrittenCashEntryKind,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'

import { carryRefundLink } from '../bank/bank.js'
import { chosenChartOf, firstOpenDayFrom } from '../database/document-bookings.js'
import { book, BookingRefused, bookingOf, reverse } from '../database/journal.js'
import { parameterAt } from '../database/parameters.js'
import {
  cashEntries,
  cashNotes,
  customers,
  documents,
  jobs,
  journalEntries,
  journalLines,
  paymentAllocations,
  payments,
  suppliers,
} from '../database/schema/index.js'
import { incomingInvoices, incomingPayments } from '../database/schema/incoming-invoices.js'
import {
  euros,
  type OpenInvoice,
  openItems,
  PaymentRefused,
  recordPayment,
  refundCredit,
  requestKey,
  reversePayment,
  setOffClaim,
} from '../payments/payments.js'
import {
  approveIncomingInvoice,
  cancelIncomingPayment,
  IncomingInvoiceRefused,
  payIncomingInvoice,
} from '../purchase/incoming-invoices.js'
import {
  customerRestricted,
  inTheLists,
  namedCustomerProblem,
  notRestricted,
} from '../privacy/customer-erasure.js'

/**
 * The cash book of #336 (decided by Moritz on 15.12.2026): every movement of
 * cash on a line of its own, numbered from 1 per business, booked and locked
 * the moment it is written. A wrong line is cancelled by a reversal, and the
 * balance falls below nothing on no day.
 *
 * Every write holds the cash book of the business for the rest of its
 * transaction: the number, the balance and the line belong together, and two
 * writes at the same moment would otherwise draw one number twice or judge the
 * balance each without the other.
 */

/** A line or a note the cash book turned away, with the sentence for the office. */
export class CashBookRefused extends Error {}

async function holdCashBook(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cash:${tenantId}`}, 0))`)
}

/**
 * Holds the cash book without waiting, for a write that has locked other
 * rows already: whether it holds it now. Waiting there, it would wait for a
 * write of the book that waits for one of those rows.
 */
export async function triedCashBook(tx: TenantTransaction, tenantId: TenantId): Promise<boolean> {
  const { rows } = await tx.execute<{ held: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`cash:${tenantId}`}, 0)) as held`,
  )

  return rows[0]?.held === true
}

async function chartOrRefuse(tx: TenantTransaction): Promise<Chart> {
  const chart = await chosenChartOf(tx)

  if (chart === null) {
    throw new CashBookRefused(
      'Das Kassenbuch bucht jede Zeile. Erst unter Einstellungen den Kontenrahmen wählen.',
    )
  }

  return chart
}

/**
 * The opening bookings on the cash account with their reversals: the balance
 * the book starts from, a cash balance taken over from earlier books. In the
 * order of the journal, so that the balance after each is the same at every
 * reading.
 */
async function openingsOf(tx: TenantTransaction, chart: Chart | null): Promise<CashMovement[]> {
  if (chart === null) {
    return []
  }

  const { rows } = await tx.execute<{
    id: string
    booked_on: string
    account: string
    side: string
    amount_cents: number | string
  }>(sql`
    select e.id, e.booked_on::text as booked_on, l.account, l.side, l.amount_cents
      from ${journalEntries} e
      join ${journalLines} l on l.entry_id = e.id
     where e.kind = 'opening'
        or (e.kind = 'reversal'
            and exists (select 1 from ${journalEntries} o where o.id = e.reverses_id and o.kind = 'opening'))
     order by e.booked_on, e.year, e.number, l.id`)

  // One movement for each booking, whatever its lines on the cash account,
  // as the journal checks it when it books.
  const byEntry = new Map<string, CashMovement>()

  for (const row of rows) {
    const day = row.booked_on as IsoDate

    if (row.account !== accountFor(chart, 'cash', day).number) {
      continue
    }

    const amountCents = (row.side === 'debit' ? 1 : -1) * Number(row.amount_cents)
    const before = byEntry.get(row.id)

    byEntry.set(row.id, { on: day, amountCents: (before?.amountCents ?? 0) + amountCents })
  }

  return [...byEntry.values()].filter((movement) => movement.amountCents !== 0)
}

function dayInWords(day: IsoDate): string {
  const [year, month, date] = day.split('-')

  return `${date ?? ''}.${month ?? ''}.${year ?? ''}`
}

/**
 * Refuses what would leave the cash below nothing after some line or opening.
 * Counted as the book counts: a day its openings first, then its lines by
 * number. What is added is a new line, last on its day, or an opening, after
 * the openings of its day and before its lines.
 */
async function balanceOrRefuse(
  tx: TenantTransaction,
  chart: Chart | null,
  added: readonly CashMovement[],
  addedAs: 'line' | 'opening' = 'line',
): Promise<void> {
  const openings = await openingsOf(tx, chart)
  const lines = await tx
    .select({ on: cashEntries.on, amountCents: cashEntries.amountCents })
    .from(cashEntries)
    .orderBy(asc(cashEntries.number))
  const written = lines.map((line) => ({ on: line.on as IsoDate, amountCents: line.amountCents }))

  // What brings money in leaves no balance worse than it was.
  if (added.every((movement) => movement.amountCents >= 0)) {
    return
  }

  const below = firstBelowNothing(
    addedAs === 'opening'
      ? [...openings, ...added, ...written]
      : [...openings, ...written, ...added],
    new Set(added),
  )

  if (below !== null) {
    throw new CashBookRefused(
      `Der Bestand der Kasse fiele am ${dayInWords(below.on)} unter null. Ohne diesen Eintrag sind dann ` +
        `${euros(below.withoutCents)} darin. Eine Kasse mit Minusbestand gibt es nicht; ` +
        'fehlt eine Einlage oder Abhebung, zuerst sie eintragen.',
    )
  }
}

/**
 * Whether the cash would stay at or above nothing on every day with these
 * movements added, for the reversal of an opening booking on the cash
 * account in the journal (#336). Holds the cash book like every write.
 */
export async function cashBalanceProblem(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  added: readonly CashMovement[],
): Promise<string | null> {
  await holdCashBook(tx, tenantId)

  try {
    await balanceOrRefuse(tx, chart, added, 'opening')

    return null
  } catch (error) {
    if (error instanceof CashBookRefused) {
      return error.message
    }

    throw error
  }
}

async function nextNumber(tx: TenantTransaction): Promise<number> {
  const [row] = await tx
    .select({ last: sql<number | null>`max(${cashEntries.number})` })
    .from(cashEntries)

  return Number(row?.last ?? 0) + 1
}

type EntryRow = typeof cashEntries.$inferSelect

const rebookedPrefix = 'neu erfasst als Guthaben, Schlussrechnung '

/**
 * The text of the line a cancelled final invoice writes again (#336), with
 * the number of the invoice, or without it for a customer restricted on a
 * request for deletion (#1289), whose invoices no list names.
 */
function rebookedText(number: string | null): string {
  return number === null ? `${rebookedPrefix}storniert` : `${rebookedPrefix}${number} storniert`
}

function asEntry(row: EntryRow, reversedBy: string | null): CashEntry {
  return {
    id: row.id,
    number: row.number,
    kind: row.kind as CashEntryKind,
    on: row.on as IsoDate,
    amountCents: row.amountCents,
    text: row.text,
    tax: (row.tax as CashReceiptTax | null) ?? null,
    paymentId: row.paymentId ?? null,
    noteId: row.noteId ?? null,
    incomingPaymentId: row.incomingPaymentId ?? null,
    customerId: row.customerId ?? null,
    reverses: row.reversesId ?? null,
    reversedBy,
  }
}

async function writeLine(
  tx: TenantTransaction,
  tenantId: TenantId,
  line: {
    /** The key of the form it came from, which becomes its id. */
    readonly id?: string | null
    readonly kind: CashEntryKind
    readonly on: IsoDate
    readonly amountCents: number
    readonly text: string
    readonly tax?: CashReceiptTax | null
    readonly paymentId?: string | null
    readonly noteId?: string | null
    readonly incomingPaymentId?: string | null
    readonly customerId?: string | null
    readonly reversesId?: string | null
    readonly journalEntryId?: string | null
    readonly number: number
  },
): Promise<EntryRow> {
  const [row] = await tx
    .insert(cashEntries)
    .values({
      ...(line.id === undefined || line.id === null ? {} : { id: line.id as never }),
      tenantId,
      number: line.number,
      kind: line.kind,
      on: line.on,
      amountCents: line.amountCents,
      text: line.text,
      tax: line.tax ?? null,
      paymentId: (line.paymentId ?? null) as never,
      noteId: (line.noteId ?? null) as never,
      incomingPaymentId: (line.incomingPaymentId ?? null) as never,
      customerId: (line.customerId ?? null) as never,
      reversesId: line.reversesId ?? null,
      journalEntryId: line.journalEntryId ?? null,
    })
    .returning()

  if (!row) {
    throw new Error('A line of the cash book came back empty from its insert.')
  }

  return row
}

/** Books a line that books on its own, on the first open day from its own. */
async function bookLine(
  tx: TenantTransaction,
  tenantId: TenantId,
  chart: Chart,
  line: {
    readonly posting: CashPosting
    readonly on: IsoDate
    readonly number: number
    readonly amountCents: number
  },
): Promise<string> {
  try {
    const draft = cashPosting(chart, {
      ...line,
      bookedOn: await firstOpenDayFrom(tx, chart, line.on),
    })
    const entry = await book(tx, { tenantId, chart, draft })

    return entry.id
  } catch (error) {
    // A day the chart has no account for, or one the journal refuses: the
    // sentence of the journal, as a refusal of the book.
    if (error instanceof BookingRefused || error instanceof ChartError) {
      throw new CashBookRefused(error.message)
    }

    throw error
  }
}

/** The rate of a tax on a day, in basis points, from the shipped rules. */
function basisPointsOn(tax: CashReceiptTax, on: IsoDate): number {
  if (tax !== 'standard' && tax !== 'reduced') {
    return 0
  }

  const value = shippedRules.valueAt(
    tax === 'standard' ? 'vat.standard' : 'vat.reduced',
    'basis_points',
    on,
  )

  if (typeof value !== 'number') {
    throw new CashBookRefused('Für diesen Tag ist kein Steuersatz hinterlegt.')
  }

  return value
}

/**
 * Writes a line the office typed (`writtenCashEntryKinds`), with its booking.
 * An invoice paid in cash is a payment on the cash account, spread on that
 * invoice, recorded by the payments of #327 with everything they check.
 */
export async function writeCashEntry(
  tx: TenantTransaction,
  tenantId: TenantId,
  input: {
    readonly kind: unknown
    readonly on: unknown
    readonly amountCents: unknown
    readonly text: unknown
    readonly tax?: unknown
    readonly documentId?: unknown
    /** The customer a line without an invoice is about (#1291). */
    readonly customerId?: unknown
    /**
     * Drawn by the form once: a line sent again after a lost answer is
     * written once, and the answer is the line written the first time.
     */
    readonly key?: unknown
  },
  today: IsoDate,
): Promise<CashEntry> {
  const problem = cashEntryProblem(input, today)

  if (problem !== null) {
    throw new CashBookRefused(problem)
  }

  const kind = input.kind as WrittenCashEntryKind
  const on = input.on as IsoDate
  const magnitude = input.amountCents as number
  const text = (input.text as string).trim()
  const tax = kind === 'receipt' ? (input.tax as CashReceiptTax) : null
  const customerId = input.customerId ?? null
  const chart = await chartOrRefuse(tx)

  await holdCashBook(tx, tenantId)

  const out = kind === 'withdrawal' || kind === 'to_bank'
  const amountCents = out ? -magnitude : magnitude
  const key = typeof input.key === 'string' && isUuid(input.key) ? input.key.toLowerCase() : null

  if (input.key !== undefined && input.key !== null && key === null) {
    throw new CashBookRefused('Der Schlüssel des Formulars ist keine Kennung.')
  }

  // The line is drawn from the key and the business, as a payment is: the
  // same key sent by another business names another line, so that a key says
  // nothing about whether a line of another business has it.
  const id = key === null ? null : requestKey(key, tenantId, 'cash-book-line')

  // Sent again after a lost answer: what the first request wrote. Asked with
  // the cash book held, so that the same request sent while the first still
  // ran waits for it and finds it.
  if (id !== null) {
    const [earlier] = await tx
      .select()
      .from(cashEntries)
      .where(eq(cashEntries.id, id as never))

    if (earlier) {
      // The invoice the line paid when it was written: the allocation written
      // with its payment, not one a set-off added since.
      const [paid] =
        earlier.paymentId === null
          ? []
          : await tx
              .select({ documentId: paymentAllocations.documentId })
              .from(paymentAllocations)
              .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
              .where(
                and(
                  eq(paymentAllocations.paymentId, earlier.paymentId),
                  eq(paymentAllocations.kind, 'invoice'),
                  sql`${paymentAllocations.createdAt} = ${payments.createdAt}`,
                ),
              )

      if (
        earlier.kind !== kind ||
        earlier.on !== on ||
        earlier.amountCents !== amountCents ||
        earlier.text !== text ||
        (earlier.tax ?? null) !== tax ||
        (earlier.customerId ?? null) !==
          (typeof customerId === 'string' ? customerId.toLowerCase() : customerId) ||
        (kind === 'invoice' &&
          String(paid?.documentId ?? '').toLowerCase() !== String(input.documentId).toLowerCase())
      ) {
        throw new CashBookRefused(
          'Aus diesem Formular ist schon ein anderer Eintrag gebucht. Bitte die Seite neu laden.',
        )
      }

      // Restricted on a request for deletion or marked deleted since, the
      // customer is named no more than in the book itself.
      const hidden =
        earlier.customerId !== null && (await namedCustomerProblem(tx, earlier.customerId)) !== null

      return { ...asEntry(earlier, null), ...(hidden ? { customerId: null } : {}) }
    }
  }

  await balanceOrRefuse(tx, chart, [{ on, amountCents }])

  if (customerId !== null) {
    const unnamed = await namedCustomerProblem(tx, customerId)

    if (unnamed !== null) {
      throw new CashBookRefused(unnamed)
    }
  }

  const number = await nextNumber(tx)

  if (kind === 'invoice') {
    const documentId = input.documentId

    if (typeof documentId !== 'string' || !isUuid(documentId)) {
      throw new CashBookRefused('Zu einer Rechnung, die bar bezahlt wurde, gehört die Rechnung.')
    }

    const [invoice] = await tx
      .select({ customerId: documents.customerId })
      .from(documents)
      .where(and(eq(documents.id, documentId as never), isNull(documents.deletedAt)))

    if (!invoice) {
      throw new CashBookRefused('Diese Rechnung gibt es nicht.')
    }

    try {
      const { payment } = await recordPayment(
        tx,
        tenantId,
        {
          customerId: invoice.customerId,
          amountCents: magnitude,
          receivedOn: on,
          shares: [{ documentId, amountCents: magnitude }],
          ...(key === null ? {} : { key }),
        },
        today,
        'cash-book',
        'cash',
      )

      return asEntry(
        await writeLine(tx, tenantId, {
          id,
          kind,
          on,
          amountCents,
          text,
          paymentId: payment.id,
          number,
        }),
        null,
      )
    } catch (error) {
      if (error instanceof PaymentRefused) {
        throw new CashBookRefused(error.message)
      }

      throw error
    }
  }

  if (tax !== null) {
    const claimed = (await parameterAt(tx, 'small_business.claimed', on))?.value === 1

    if (claimed && tax !== 'small_business') {
      throw new CashBookRefused(
        'An diesem Tag gilt die Kleinunternehmerregelung: eine Bareinnahme ist dann ohne Umsatzsteuer.',
      )
    }

    if (!claimed && tax === 'small_business') {
      throw new CashBookRefused('An diesem Tag gilt die Kleinunternehmerregelung nicht.')
    }
  }

  const posting: CashPosting =
    kind === 'receipt'
      ? { kind, tax: tax as CashReceiptTax, basisPoints: basisPointsOn(tax as CashReceiptTax, on) }
      : { kind }
  const journalEntryId = await bookLine(tx, tenantId, chart, {
    posting,
    on,
    number,
    amountCents: magnitude,
  })

  return asEntry(
    await writeLine(tx, tenantId, {
      id,
      kind,
      on,
      amountCents,
      text,
      tax,
      customerId: customerId as string | null,
      journalEntryId,
      number,
    }),
    null,
  )
}

/**
 * Pays an invoice of a supplier out of the cash (#1324): the payment, its
 * booking and the line of the book in one transaction. With `approve` the
 * invoice is let through in the same step, for a purchase at a counter. The
 * cash book is held before the invoice is locked, as the reversal of a line
 * does it, so that neither waits for the other.
 */
export async function payIncomingInvoiceInCash(
  tx: TenantTransaction,
  identity: { readonly tenantId: TenantId; readonly userId: string },
  invoiceId: string,
  input: Readonly<Record<string, unknown>>,
  today: IsoDate,
  approve: boolean,
): Promise<{ readonly id: string } | null> {
  const { tenantId } = identity
  const chart = await chartOrRefuse(tx)

  // An invoice may ask for more than a line of the cash book holds.
  if ((input['amountCents'] as number) > largestPaymentCents) {
    throw new CashBookRefused(amountTooLarge)
  }

  await holdCashBook(tx, tenantId)

  if (
    approve &&
    (await approveIncomingInvoice(
      tx,
      identity,
      invoiceId,
      { version: input['version'] },
      today,
    )) === null
  ) {
    return null
  }

  const payment = await payIncomingInvoice(
    tx,
    tenantId,
    invoiceId,
    // Let through, the invoice counts one up.
    approve ? { ...input, version: (input['version'] as number) + 1 } : input,
    today,
    'cash',
  )

  if (payment === null) {
    return null
  }

  // Both checked by the payment.
  const on = input['paidOn'] as IsoDate
  const amountCents = (payment.creditNote ? 1 : -1) * (input['amountCents'] as number)

  await balanceOrRefuse(tx, chart, [{ on, amountCents }])
  await writeLine(tx, tenantId, {
    kind: 'supplier',
    on,
    amountCents,
    text: '',
    incomingPaymentId: payment.id,
    number: await nextNumber(tx),
  })

  return { id: payment.id }
}

/**
 * Cancels a line with a line of its own, on a day, that names it, takes the
 * opposite amount and reverses what it booked: the payment of an invoice paid
 * in cash with all of its bookings, the booking of every other kind. Money
 * from a technician goes back with its payment, and the note stands open
 * again, as money the technician still holds. What the payment paid back of
 * its credit stays (#1318): the customer owes it from then on. The invoice of
 * a supplier is open again (#1324).
 */
export async function reverseCashEntry(
  tx: TenantTransaction,
  tenantId: TenantId,
  entryId: string,
  today: IsoDate,
  /** Who cancels it, kept with the payment of a supplier's invoice. */
  userId: string | null = null,
  /** Whether a note the line took stays taken, by a line written in its place. */
  noteStays = false,
): Promise<CashEntry> {
  if (!isUuid(entryId)) {
    throw new CashBookRefused('Diese Zeile gibt es nicht.')
  }

  const chart = await chartOrRefuse(tx)

  await holdCashBook(tx, tenantId)

  const [found] = await tx
    .select()
    .from(cashEntries)
    .where(eq(cashEntries.id, entryId as never))

  if (!found) {
    throw new CashBookRefused('Diese Zeile gibt es nicht.')
  }

  if (found.kind === 'reversal') {
    throw new CashBookRefused('Ein Storno wird nicht storniert. Die Zeile neu eintragen.')
  }

  const [already] = await tx
    .select({ id: cashEntries.id })
    .from(cashEntries)
    .where(eq(cashEntries.reversesId, found.id))

  if (already) {
    throw new CashBookRefused('Diese Zeile ist schon storniert.')
  }

  if (today < found.on) {
    throw new CashBookRefused('Ein Storno steht nicht vor der Zeile, die es aufhebt.')
  }

  await balanceOrRefuse(tx, chart, [{ on: today, amountCents: -found.amountCents }])

  if (found.paymentId !== null) {
    try {
      // What it paid back stays paid back (#1318), unless a line in its place
      // pays it back again from the payment written for it.
      await reversePayment(tx, tenantId, found.paymentId, today, {}, true, !noteStays, noteStays)
    } catch (error) {
      if (error instanceof PaymentRefused) {
        throw new CashBookRefused(error.message)
      }

      throw error
    }
  }

  if (found.incomingPaymentId !== null) {
    const [payment] = await tx
      .select({ invoiceId: incomingPayments.invoiceId })
      .from(incomingPayments)
      .where(eq(incomingPayments.id, found.incomingPaymentId))

    try {
      const cancelled =
        payment === undefined
          ? null
          : await cancelIncomingPayment(
              tx,
              { tenantId, userId },
              payment.invoiceId,
              found.incomingPaymentId,
              today,
            )

      if (cancelled === null) {
        throw new Error('The payment of a line of the cash book is gone.')
      }
    } catch (error) {
      if (error instanceof IncomingInvoiceRefused) {
        throw new CashBookRefused(error.message)
      }

      throw error
    }
  }

  let journalEntryId: string | null = null

  if (found.journalEntryId !== null) {
    const original = await bookingOf(tx, found.journalEntryId as JournalEntryId)

    if (original === null) {
      throw new Error('The booking of a line of the cash book is gone.')
    }

    const reversal = await reverse(
      tx,
      tenantId,
      original,
      chart,
      await firstOpenDayFrom(tx, chart, today),
    )

    journalEntryId = reversal.id
  }

  if (found.noteId !== null && !noteStays) {
    await tx
      .update(cashNotes)
      .set({ takenAt: null })
      .where(eq(cashNotes.id, found.noteId as never))
  }

  const row = await writeLine(tx, tenantId, {
    kind: 'reversal',
    on: today,
    amountCents: -found.amountCents,
    text: `Storno von Nr. ${String(found.number)}`,
    reversesId: found.id,
    journalEntryId,
    number: await nextNumber(tx),
  })

  return asEntry(row, null)
}

/**
 * Takes a payment in cash out of a cancelled final invoice (#336). A
 * cancellation moves no cash: the money stays where it is, in the cash or
 * already at the bank. So the payment is recorded again as the customer's
 * credit, on the same account, with a line of its own, and then the line of
 * the old payment is reversed with it: a new line and its reversal, both
 * today, that leave the cash as it was. A note the old line took stays taken
 * by the new one.
 *
 * Recorded again, the payment keeps the day it came in on, which a discount
 * asks about when its credit is set off later, and is booked today, the day
 * of its line and of the reversal of the old one: the journal moves nothing
 * on any day before, the cash follows the book, and money in transit stays as
 * it was.
 */
export async function rebookCashPayment(
  tx: TenantTransaction,
  tenantId: TenantId,
  paymentId: string,
  today: IsoDate,
  cancelled: string,
): Promise<void> {
  const chart = await chartOrRefuse(tx)

  await holdCashBook(tx, tenantId)

  const [line] = await tx
    .select()
    .from(cashEntries)
    .where(eq(cashEntries.paymentId, paymentId as never))
  const [old] = await tx
    .select({
      customerId: payments.customerId,
      amountCents: payments.amountCents,
      receivedOn: payments.receivedOn,
      account: payments.account,
    })
    .from(payments)
    .where(eq(payments.id, paymentId as never))

  if (!line || !old) {
    throw new Error('A payment in cash has no line in the cash book.')
  }

  const account = old.account as PaymentAccount
  let again: string
  let claimed: { readonly claimPaymentId: string | null; readonly amountCents: number }[]

  try {
    const { payment } = await recordPayment(
      tx,
      tenantId,
      {
        customerId: old.customerId,
        amountCents: old.amountCents,
        receivedOn: old.receivedOn as IsoDate,
        shares: [],
      },
      today,
      '',
      account,
      { bookedFrom: today },
    )

    again = payment.id

    // What was paid back of it stays paid back: the money left the bank. Paid
    // back again from the payment in its place, while the reversal of the old
    // one gives the old refund back, both today.
    // One by one, for each may have settled a transaction of the bank.
    const refunds = await tx
      .select({ id: paymentAllocations.id, amountCents: paymentAllocations.amountCents })
      .from(paymentAllocations)
      .where(
        and(
          eq(paymentAllocations.paymentId, paymentId as never),
          eq(paymentAllocations.kind, 'refund'),
        ),
      )
      .orderBy(asc(paymentAllocations.id))

    for (const { id, amountCents } of refunds) {
      const refund = await refundCredit(tx, tenantId, again, { amountCents, on: today }, today)

      await carryRefundLink(tx, tenantId, id, refund.id)
    }

    // What of it covered a claim (#1318) covers it again from the payment in
    // its place, once the old one is reversed below.
    claimed = await tx
      .select({
        claimPaymentId: paymentAllocations.claimPaymentId,
        amountCents: paymentAllocations.amountCents,
      })
      .from(paymentAllocations)
      .where(
        and(
          eq(paymentAllocations.paymentId, paymentId as never),
          eq(paymentAllocations.kind, 'claim'),
        ),
      )
  } catch (error) {
    if (error instanceof PaymentRefused) {
      throw new CashBookRefused(error.message)
    }

    throw error
  }

  const number = await nextNumber(tx)
  const journalEntryId =
    line.kind === 'handover'
      ? await bookLine(tx, tenantId, chart, {
          posting: { kind: 'handover' },
          on: today,
          number,
          amountCents: line.amountCents,
        })
      : null

  await writeLine(tx, tenantId, {
    kind: line.kind as CashEntryKind,
    on: today,
    amountCents: line.amountCents,
    text: rebookedText(cancelled),
    paymentId: again,
    noteId: line.noteId,
    journalEntryId,
    number,
  })
  await reverseCashEntry(tx, tenantId, line.id, today, null, true)

  try {
    for (const claim of claimed) {
      await setOffClaim(
        tx,
        tenantId,
        again,
        { claimPaymentId: claim.claimPaymentId, amountCents: claim.amountCents, on: today },
        today,
      )
    }
  } catch (error) {
    if (error instanceof PaymentRefused) {
      throw new CashBookRefused(error.message)
    }

    throw error
  }
}

/**
 * The office takes the money a technician noted (#336): a payment on money in
 * transit on the day the customer paid, on an invoice of the job's customer or
 * as his credit, and a line on the day of handing over that moves it into the
 * cash. The note is taken from then on.
 *
 * It is taken as the list showed it: its version goes with it (#1321). A note
 * that was taken and given back by a reversal since is open again, but whoever
 * opened the dialog did so before that reversal and does not know of it.
 */
export async function takeCashNote(
  tx: TenantTransaction,
  tenantId: TenantId,
  noteId: string,
  input: { readonly documentId?: unknown; readonly on: unknown; readonly version: unknown },
  today: IsoDate,
): Promise<CashEntry> {
  if (!isUuid(noteId)) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht.')
  }

  // A page from before #1321 names none, and nothing says what it showed.
  if (!Number.isInteger(input.version)) {
    throw new CashBookRefused(
      'Welchen Stand des Vermerks der Dialog gezeigt hat, kam nicht mit. Lade die Seite neu und nimm das Geld dann entgegen.',
    )
  }

  const chart = await chartOrRefuse(tx)

  await holdCashBook(tx, tenantId)

  const [note] = await tx
    .select()
    .from(cashNotes)
    .where(eq(cashNotes.id, noteId as never))
    .for('update')

  if (!note || note.deletedAt !== null) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht mehr; der Monteur hat ihn entfernt.')
  }

  if (note.takenAt !== null) {
    throw new CashBookRefused('Dieses Geld hat das Büro schon entgegengenommen.')
  }

  if (note.version !== input.version) {
    throw new CashBookRefused(
      'Der Vermerk hat sich geändert, seit der Dialog geöffnet wurde, etwa weil das Geld entgegengenommen und die Zeile storniert wurde. Schließe den Dialog, sieh im Kassenbuch nach und öffne ihn dann neu.',
    )
  }

  const received = berlinClock(note.receivedAt).day
  const on = input.on

  if (
    typeof on !== 'string' ||
    cashEntryProblem({ kind: 'from_bank', on, amountCents: 1, text: '' }, today) !== null
  ) {
    throw new CashBookRefused('Der Tag der Übergabe ist ein Tag, der nicht in der Zukunft liegt.')
  }

  if (on < received) {
    throw new CashBookRefused(
      `Übergeben wird das Geld frühestens am Tag, an dem der Kunde gezahlt hat, dem ${dayInWords(received)}.`,
    )
  }

  const [job] = await tx
    .select({ customerId: jobs.customerId })
    .from(jobs)
    .where(eq(jobs.id, note.jobId))

  if (!job) {
    throw new CashBookRefused('Den Auftrag dieses Vermerks gibt es nicht mehr.')
  }

  const documentId = input.documentId ?? null

  if (documentId !== null && (typeof documentId !== 'string' || !isUuid(documentId))) {
    throw new CashBookRefused('Diese Rechnung gibt es nicht.')
  }

  await balanceOrRefuse(tx, chart, [{ on: on as IsoDate, amountCents: note.amountCents }])

  let paymentId: string

  try {
    const { payment } = await recordPayment(
      tx,
      tenantId,
      {
        customerId: job.customerId,
        amountCents: note.amountCents,
        receivedOn: received,
        shares: documentId === null ? [] : [{ documentId, amountCents: note.amountCents }],
      },
      today,
      '',
      'transit',
      // Cash the technician has in hand: taken also for a customer marked
      // deleted or restricted since, onto one of his invoices (#1289) or as
      // credit that is only paid back. Of a restricted one, what goes beyond
      // the invoice is that credit; of any other, the taking is refused.
      (await customerRestricted(tx, job.customerId)) ? { upToOpen: true } : {},
    )

    paymentId = payment.id
  } catch (error) {
    if (error instanceof PaymentRefused) {
      throw new CashBookRefused(error.message)
    }

    throw error
  }

  const number = await nextNumber(tx)
  const journalEntryId = await bookLine(tx, tenantId, chart, {
    posting: { kind: 'handover' },
    on: on as IsoDate,
    number,
    amountCents: note.amountCents,
  })

  await tx.update(cashNotes).set({ takenAt: new Date() }).where(eq(cashNotes.id, note.id))

  return asEntry(
    await writeLine(tx, tenantId, {
      kind: 'handover',
      on: on as IsoDate,
      amountCents: note.amountCents,
      text: `beim Kunden erhalten am ${dayInWords(received)}`,
      paymentId,
      noteId: note.id,
      journalEntryId,
      number,
    }),
    null,
  )
}

/**
 * The open invoices a note can be taken onto (#1289): those of the job's
 * customer, also of one restricted on a request for deletion, whose invoices
 * no list shows. The cash is in hand and pays what he owes; what goes
 * beyond his invoice, or all of it taken without one, is credit that is
 * paid back.
 */
export async function cashNoteInvoices(
  tx: TenantTransaction,
  noteId: string,
  today: IsoDate,
): Promise<{ readonly restricted: boolean; readonly invoices: readonly OpenInvoice[] }> {
  if (!isUuid(noteId)) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht.')
  }

  const [note] = await tx
    .select({ jobId: cashNotes.jobId, takenAt: cashNotes.takenAt, deletedAt: cashNotes.deletedAt })
    .from(cashNotes)
    .where(eq(cashNotes.id, noteId as never))

  if (!note || note.deletedAt !== null) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht mehr; der Monteur hat ihn entfernt.')
  }

  if (note.takenAt !== null) {
    throw new CashBookRefused('Dieses Geld hat das Büro schon entgegengenommen.')
  }

  const [job] = await tx
    .select({ customerId: jobs.customerId })
    .from(jobs)
    .where(eq(jobs.id, note.jobId))

  if (!job) {
    throw new CashBookRefused('Den Auftrag dieses Vermerks gibt es nicht mehr.')
  }

  const { invoices } = await openItems(tx, today, job.customerId, { withRestricted: true })

  return { restricted: await customerRestricted(tx, job.customerId), invoices }
}

/**
 * Removes a note its author wrote, while the office has not taken the money.
 * The database answers both questions as well; asked here first for the
 * sentence.
 */
export async function removeCashNote(
  tx: TenantTransaction,
  noteId: string,
  userId: string,
): Promise<void> {
  if (!isUuid(noteId)) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht.')
  }

  const [note] = await tx
    .select()
    .from(cashNotes)
    .where(eq(cashNotes.id, noteId as never))
    .for('update')

  if (!note || note.deletedAt !== null) {
    throw new CashBookRefused('Diesen Vermerk gibt es nicht mehr.')
  }

  if (note.takenAt !== null) {
    throw new CashBookRefused(
      'Das Büro hat dieses Geld schon entgegengenommen; der Vermerk bleibt.',
    )
  }

  if (note.createdBy !== userId) {
    throw new CashBookRefused('Einen Vermerk über Bargeld entfernt nur, wer ihn geschrieben hat.')
  }

  await tx.update(cashNotes).set({ deletedAt: new Date() }).where(eq(cashNotes.id, note.id))
}

/** A line as the office reads it, with what it was for. */
export interface CashBookLine extends CashEntry {
  readonly label: string
  /** The number of the invoice a line paid, or null. */
  readonly invoiceNumber: string | null
  /** The supplier whose invoice a line paid (#1324), or null. */
  readonly supplierName: string | null
  /** The name of the customer it is about (#1291), as long as he is in the lists. */
  readonly customerName: string | null
  /** The balance after the line, counting every line and opening before it. */
  readonly balanceCents: number
}

/** A note of cash still with a technician, as the office reads it. */
export interface OpenCashNote {
  readonly id: string
  readonly jobId: string
  readonly amountCents: number
  readonly receivedAt: string
  readonly createdBy: string | null
  readonly customerId: string
  /** The version shown, which taking it names (#1321). */
  readonly version: number
}

/** What the screen shows of a month: the lines with their balances, where it started, and the notes still out. */
/**
 * An opening booking on the cash account, or its reversal, in the month: a
 * cash balance taken over from earlier books, which the journal holds and the
 * book shows among its lines, with the balance after it.
 */
export interface CashOpening {
  readonly on: IsoDate
  readonly amountCents: number
  readonly balanceCents: number
}

export interface CashBookMonth {
  readonly month: string
  readonly openingCents: number
  readonly lines: readonly CashBookLine[]
  /** Stands before the lines of its day. */
  readonly openings: readonly CashOpening[]
  /** The first month with a line or an opening, `YYYY-MM`, or null: how far back the book goes. */
  readonly firstMonth: string | null
  readonly todayCents: number
  readonly notes: readonly OpenCashNote[]
}

/** The lines of a month (`YYYY-MM`), with the balance before it and after each line. */
export async function cashBookOf(
  tx: TenantTransaction,
  month: string,
  today: IsoDate,
): Promise<CashBookMonth> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new CashBookRefused('Ein Monat ist Jahr und Monat, etwa 2026-10.')
  }

  const chart = await chosenChartOf(tx)
  const openings = await openingsOf(tx, chart)
  const rows = await tx
    .select()
    .from(cashEntries)
    .orderBy(asc(cashEntries.on), asc(cashEntries.number))
  const movements: CashMovement[] = [
    ...rows.map((row) => ({ on: row.on as IsoDate, amountCents: row.amountCents })),
    ...openings,
  ]
  const first = `${month}-01` as IsoDate
  const reversedBy = new Map(
    rows.flatMap((row) => (row.reversesId === null ? [] : [[row.reversesId, row.id] as const])),
  )
  const ofMonth = rows.filter((row) => row.on.startsWith(month))
  const paymentIds = [
    ...new Set(ofMonth.flatMap((row) => (row.paymentId === null ? [] : [row.paymentId]))),
  ]
  const invoices =
    paymentIds.length === 0
      ? []
      : await tx
          .select({ paymentId: paymentAllocations.paymentId, number: documents.number })
          .from(paymentAllocations)
          .innerJoin(documents, eq(documents.id, paymentAllocations.documentId))
          .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
          .where(
            and(
              inArray(paymentAllocations.paymentId, paymentIds as never[]),
              eq(paymentAllocations.kind, 'invoice'),
              // The invoice the line paid when it was written, not one a
              // set-off of its credit added since.
              sql`${paymentAllocations.createdAt} = ${payments.createdAt}`,
              // Restricted on a request for deletion, a customer goes from
              // every list (#1169), his invoice numbers in the cash book too
              // (#1289); the line itself stays, as the cash moved.
              notRestricted(sql`${documents.customerId}`),
            ),
          )
  const invoiceOf = new Map(invoices.map((row) => [row.paymentId as string, row.number]))
  // The payments of a customer restricted on a request for deletion: a text
  // the cash book wrote itself names his invoice, and it is read without it.
  const restricted = new Set(
    paymentIds.length === 0
      ? []
      : (
          await tx
            .select({ id: payments.id })
            .from(payments)
            .where(
              and(
                inArray(payments.id, paymentIds as never[]),
                sql`not ${notRestricted(sql`${payments.customerId}`)}`,
              ),
            )
        ).map((row) => row.id as string),
  )
  // The customers the lines of the month name (#1291), as far as the lists
  // still show them: one restricted or marked deleted goes, the line stays.
  const named = [
    ...new Set(ofMonth.flatMap((row) => (row.customerId === null ? [] : [row.customerId]))),
  ]
  const shown = new Map(
    named.length === 0
      ? []
      : (
          await tx
            .select({ id: customers.id, name: customers.name })
            .from(customers)
            .where(and(inArray(customers.id, named), inTheLists(customers.id)))
        ).map((row) => [row.id as string, row.name] as const),
  )
  const incomingIds = ofMonth.flatMap((row) =>
    row.incomingPaymentId === null ? [] : [row.incomingPaymentId],
  )
  const bought = new Map(
    incomingIds.length === 0
      ? []
      : (
          await tx
            .select({
              id: incomingPayments.id,
              number: incomingInvoices.number,
              supplier: suppliers.name,
            })
            .from(incomingPayments)
            .innerJoin(incomingInvoices, eq(incomingInvoices.id, incomingPayments.invoiceId))
            .innerJoin(suppliers, eq(suppliers.id, incomingInvoices.supplierId))
            .where(inArray(incomingPayments.id, incomingIds))
        ).map((row) => [row.id, row] as const),
  )
  const textOf = (row: EntryRow) =>
    row.paymentId !== null &&
    restricted.has(row.paymentId) &&
    row.text.startsWith(rebookedPrefix) &&
    row.text.endsWith(' storniert')
      ? rebookedText(null)
      : row.text
  const sum = (list: readonly CashMovement[]) =>
    list.reduce((total, movement) => total + movement.amountCents, 0)
  // One pass in the order the balance counts: a day its openings first, in
  // the order of the journal, then its lines by number. The balance after a
  // line or an opening is everything before it in that order.
  const openingsOfMonth = openings.filter((opening) => opening.on.startsWith(month))
  const ordered = [
    ...openings.map((opening, index) => ({ on: opening.on, rank: 0, order: index, opening })),
    ...rows.map((row) => ({ on: row.on as IsoDate, rank: 1, order: row.number, row })),
  ].sort((a, b) =>
    a.on !== b.on
      ? a.on < b.on
        ? -1
        : 1
      : a.rank !== b.rank
        ? a.rank - b.rank
        : a.order - b.order,
  )
  const after = new Map<object, number>()
  let running = 0

  for (const item of ordered) {
    running += 'row' in item ? item.row.amountCents : item.opening.amountCents
    after.set('row' in item ? item.row : item.opening, running)
  }

  const lines: CashBookLine[] = ofMonth.map((row) => ({
    ...asEntry(row, reversedBy.get(row.id) ?? null),
    customerId: row.customerId !== null && shown.has(row.customerId) ? row.customerId : null,
    customerName: row.customerId === null ? null : (shown.get(row.customerId) ?? null),
    text: textOf(row),
    label: cashEntryKindLabels[row.kind as CashEntryKind],
    invoiceNumber:
      row.incomingPaymentId !== null
        ? (bought.get(row.incomingPaymentId)?.number ?? null)
        : row.paymentId === null
          ? null
          : (invoiceOf.get(row.paymentId) ?? null),
    supplierName:
      row.incomingPaymentId === null ? null : (bought.get(row.incomingPaymentId)?.supplier ?? null),
    balanceCents: after.get(row) ?? 0,
  }))
  const notes = await tx
    .select({
      id: cashNotes.id,
      jobId: cashNotes.jobId,
      amountCents: cashNotes.amountCents,
      receivedAt: cashNotes.receivedAt,
      createdBy: cashNotes.createdBy,
      customerId: jobs.customerId,
      version: cashNotes.version,
    })
    .from(cashNotes)
    .innerJoin(jobs, eq(jobs.id, cashNotes.jobId))
    .where(and(isNull(cashNotes.deletedAt), isNull(cashNotes.takenAt)))
    .orderBy(asc(cashNotes.receivedAt))

  const firstDay = [rows[0]?.on, ...openings.map((opening) => opening.on)]
    .filter((on): on is string => on !== undefined)
    .sort()[0]

  return {
    month,
    firstMonth: firstDay === undefined ? null : firstDay.slice(0, 7),
    openingCents: sum(movements.filter((movement) => movement.on < first)),
    lines,
    openings: openingsOfMonth.map((opening) => ({
      ...opening,
      balanceCents: after.get(opening) ?? 0,
    })),
    todayCents: sum(movements.filter((movement) => movement.on <= today)),
    notes: notes.map((note) => ({ ...note, receivedAt: note.receivedAt.toISOString() })),
  }
}
