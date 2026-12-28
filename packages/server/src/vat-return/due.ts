import {
  type AllocationBooking,
  allocationBookingOf,
  type BilledAmount,
  bookedTaxationOf,
  type ByRateNet,
  type Chart,
  chartStart,
  currentContent,
  type DocumentContent,
  type IsoDate,
  type JournalLine,
  type OwnPart,
  supplyDateOf,
  type VatBooking,
  type VatSource,
  withoutTaxOf,
} from '@opengewerk/domain'
import {
  discountShares,
  type IncomingPosition,
  incomingRates,
  incomingTaxDay,
  isOwnTax,
  type OwnTax,
  ownTaxCents,
  ownTaxDay,
  ownTaxesByRule,
} from '@opengewerk/domain/incoming-invoice'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { auditEntries } from '@opengewerk/platform-server/schema'
import { and, asc, eq, gte, isNotNull, isNull, lte, or, type SQL, sql } from 'drizzle-orm'
import { alias, type PgColumn } from 'drizzle-orm/pg-core'

import { journalDays } from '../database/document-bookings.js'
import { parameterAt } from '../database/parameters.js'
import {
  documents,
  documentSnapshots,
  journalEntries,
  journalLines,
  paymentAllocations,
  payments,
} from '../database/schema/index.js'
import {
  incomingInvoicePositions,
  incomingInvoices,
  incomingPayments,
} from '../database/schema/incoming-invoices.js'
import { sharesOfReleases } from '../payments/payments.js'

/**
 * What the books hand to the VAT return of a period (#342): every booking of it
 * with what it books, and what payments made due without any tax. How much of
 * it is a base and how much a tax is `vatAmountsOf` in `domain`; here the
 * documents, payments and suppliers behind the bookings are found.
 *
 * Read in lists and not one by one: a quarter of a busy business has thousands
 * of bookings.
 */

type Ids = ReadonlySet<string>

/** One parameter for a list, however long it is. */
const among = (column: PgColumn, ids: Ids): SQL =>
  sql`${column} = any(${`{${[...ids].join(',')}}`}::uuid[])`

const given = (values: Iterable<string | null | undefined>): Ids =>
  new Set([...values].filter((value): value is string => typeof value === 'string'))

type Line = Pick<JournalLine, 'account' | 'side' | 'amountCents'>

interface EntryRow {
  readonly id: string
  readonly kind: string
  readonly bookedOn: string
  readonly documentId: string | null
  readonly paymentId: string | null
  readonly allocationId: string | null
  readonly reversesId: string | null
  readonly cashAccounting: boolean | null
}

const entryColumns = {
  id: journalEntries.id,
  kind: journalEntries.kind,
  bookedOn: journalEntries.bookedOn,
  documentId: journalEntries.documentId,
  paymentId: journalEntries.paymentId,
  allocationId: journalEntries.allocationId,
  reversesId: journalEntries.reversesId,
  cashAccounting: journalEntries.cashAccounting,
} as const

async function linesOf(tx: TenantTransaction, ids: Ids): Promise<ReadonlyMap<string, Line[]>> {
  const found = new Map<string, Line[]>()

  if (ids.size > 0) {
    const rows = await tx
      .select({
        entryId: journalLines.entryId,
        account: journalLines.account,
        side: journalLines.side,
        amountCents: journalLines.amountCents,
      })
      .from(journalLines)
      .where(among(journalLines.entryId, ids))

    for (const { entryId, account, side, amountCents } of rows) {
      const lines = found.get(entryId) ?? []

      lines.push({ account, side: side as Line['side'], amountCents })
      found.set(entryId, lines)
    }
  }

  return found
}

/** An issued document as the return reads it. */
interface Issued {
  readonly id: string
  readonly kind: DocumentContent['kind']
  readonly content: DocumentContent
  /** The invoice a Rechnungskorrektur lessens. */
  readonly invoiceId: string | null
  readonly booked: boolean
  readonly cashAccounting: boolean
}

/**
 * Documents with the taxation they were booked under: kept with the booking
 * since #1230, else told by its lines, else by the setting for the day of the
 * work, as the payments on them find it (`allocationBookingFor`).
 */
async function issuedOf(
  tx: TenantTransaction,
  chart: Chart,
  ids: Ids,
): Promise<ReadonlyMap<string, Issued>> {
  const found = new Map<string, Issued>()

  if (ids.size === 0) {
    return found
  }

  const rows = await tx
    .select({
      id: documents.id,
      kind: documents.kind,
      invoiceId: documents.predecessorDocumentId,
      content: documentSnapshots.content,
    })
    .from(documents)
    .innerJoin(documentSnapshots, eq(documentSnapshots.documentId, documents.id))
    .where(among(documents.id, ids))
  const bookings = await tx
    .select(entryColumns)
    .from(journalEntries)
    .where(
      and(
        among(journalEntries.documentId, ids),
        isNull(journalEntries.allocationId),
        eq(journalEntries.kind, 'regular'),
      ),
    )
  const untold = given(
    bookings.filter((each) => each.cashAccounting === null).map((each) => each.id),
  )
  const lines = await linesOf(tx, untold)
  // The first booking of each document, as a search would find it, looked up once.
  const bookingOf = new Map<string, (typeof bookings)[number]>()

  for (const each of bookings) {
    if (each.documentId !== null && !bookingOf.has(each.documentId)) {
      bookingOf.set(each.documentId, each)
    }
  }

  for (const row of rows) {
    const content = currentContent(row.content)
    const booking = bookingOf.get(row.id)
    const told =
      booking === undefined
        ? null
        : (booking.cashAccounting ??
          bookedTaxationOf(
            chart,
            (lines.get(booking.id) ?? []).map((line) => ({
              ...line,
              bookedOn: booking.bookedOn as IsoDate,
            })),
          ))

    found.set(row.id, {
      id: row.id,
      kind: row.kind,
      content,
      invoiceId: row.invoiceId,
      booked: booking !== undefined,
      cashAccounting:
        told ??
        (await parameterAt(tx, 'cash_accounting.permitted', supplyDateOf(content)))?.value === 1,
    })
  }

  return found
}

const bookingOn = (invoice: Issued): AllocationBooking =>
  allocationBookingOf({
    kind: invoice.kind,
    taxTreatment: invoice.content.taxTreatment,
    booked: invoice.booked,
    cashAccounting: invoice.cashAccounting,
  })

/** Whether the tax of an invoice falls due with the payment. */
function waitsForPayment(
  invoices: ReadonlyMap<string, Issued>,
  documentId: string | null,
): boolean {
  const invoice = invoices.get(documentId ?? '')

  return invoice !== undefined && bookingOn(invoice) === 'tax'
}

const allocationColumns = {
  id: paymentAllocations.id,
  kind: paymentAllocations.kind,
  paymentId: paymentAllocations.paymentId,
  documentId: paymentAllocations.documentId,
  allocatedOn: paymentAllocations.allocatedOn,
  createdAt: paymentAllocations.createdAt,
  split: paymentAllocations.split,
  discountSplit: paymentAllocations.discountSplit,
  returnedSplit: paymentAllocations.returnedSplit,
} as const

type AllocationRow = Pick<typeof paymentAllocations.$inferSelect, keyof typeof allocationColumns>

const amountOf = (value: unknown): BilledAmount | null => value as BilledAmount | null

/** `left` and `right` rate by rate, the right one with a sign. */
function combined(left: BilledAmount, right: BilledAmount, sign: 1 | -1): BilledAmount {
  const rates = [...new Set([...left.byRate, ...right.byRate].map((each) => each.rate))]
  const byRate = rates.flatMap((rate) => {
    const one = left.byRate.find((each) => each.rate === rate)
    const other = right.byRate.find((each) => each.rate === rate)
    const named = one ?? other
    const sum = (of: 'netCents' | 'taxCents' | 'grossCents') =>
      (one?.[of] ?? 0) + sign * (other?.[of] ?? 0)

    return named === undefined
      ? []
      : [
          {
            ...named,
            netCents: sum('netCents'),
            taxCents: sum('taxCents'),
            grossCents: sum('grossCents'),
          },
        ]
  })

  return {
    netCents: left.netCents + sign * right.netCents,
    taxCents: left.taxCents + sign * right.taxCents,
    grossCents: left.grossCents + sign * right.grossCents,
    byRate,
  }
}

const nothing: BilledAmount = { netCents: 0, taxCents: 0, grossCents: 0, byRate: [] }

const sumOf = (parts: readonly { readonly split: BilledAmount }[]): BilledAmount | null =>
  parts.length === 0
    ? null
    : parts.map((part) => part.split).reduce((sum, split) => combined(sum, split, 1))

/**
 * What an allocation can have made due: what it pays, what it gives back of a
 * part paid before, a cash discount, and the three together where one booking
 * holds them. Which it is the tax that was booked decides (`vatAmountsOf`).
 */
function candidatesOf(row: AllocationRow, given: BilledAmount | null): readonly BilledAmount[] {
  const paid = amountOf(row.split) ?? nothing
  const returned = given ?? nothing
  const discount = amountOf(row.discountSplit) ?? nothing

  return [
    combined(paid, returned, -1),
    combined(nothing, discount, -1),
    paid,
    combined(nothing, returned, -1),
    combined(combined(paid, returned, -1), discount, -1),
  ]
}

/** A part given back of what a Rechnungskorrektur released, and its invoice. */
interface GivenBack {
  readonly documentId: string
  readonly split: BilledAmount
}

const byId = (left: { readonly id: string }, right: { readonly id: string }): number =>
  left.id < right.id ? -1 : 1

/**
 * What refunds and settings off gave back, by allocation and invoice (#330):
 * the releases of their payment in the order they were written, each used up
 * before the next, as `sharesOfReleases` shared them out when it was booked.
 * The income statement goes by them too.
 */
export async function givenBackOf(
  tx: TenantTransaction,
  paymentIds: Ids,
): Promise<ReadonlyMap<string, readonly GivenBack[]>> {
  const found = new Map<string, readonly GivenBack[]>()

  if (paymentIds.size === 0) {
    return found
  }

  const rows = await tx
    .select({
      id: paymentAllocations.id,
      kind: paymentAllocations.kind,
      paymentId: paymentAllocations.paymentId,
      documentId: paymentAllocations.documentId,
      split: paymentAllocations.split,
      returnedSplit: paymentAllocations.returnedSplit,
      createdAt: paymentAllocations.createdAt,
    })
    .from(paymentAllocations)
    .where(
      and(
        among(paymentAllocations.paymentId, paymentIds),
        or(eq(paymentAllocations.kind, 'release'), isNotNull(paymentAllocations.returnedSplit)),
      ),
    )
    // Here and not below: a Date holds milliseconds, the database more.
    // First its place in the log of the business, written under its chain and so
    // in the order the writings happened: also for a row from before `asWritten`,
    // whose time is the start of its transaction and may stand before one that
    // went first. The first entry only, so that no row comes twice.
    .orderBy(
      sql`(select min(${auditEntries.sequence}) from ${auditEntries}
            where ${auditEntries.tenantId} = ${paymentAllocations.tenantId}
              and ${auditEntries.tableName} = 'payment_allocations'
              and ${auditEntries.recordId} = ${paymentAllocations.id}
              and ${auditEntries.operation} = 'insert') asc nulls last`,
      asc(paymentAllocations.createdAt),
      asc(paymentAllocations.id),
    )

  for (const paymentId of paymentIds) {
    const own = rows.filter((row) => row.paymentId === paymentId)
    // The id of a release runs with the time. That of a refund or a setting off
    // comes from the key of its request and says nothing of it; its time was
    // taken while the payment was held (`asWritten`).
    const given = own.filter((row) => row.kind !== 'release')
    const releases = own.toSorted(byId).flatMap((row) => {
      const split = amountOf(row.split)

      return row.kind === 'release' && row.documentId !== null && split !== null
        ? [{ documentId: row.documentId as string, split }]
        : []
    })
    let usedUp = 0

    for (const row of given) {
      const cents = amountOf(row.returnedSplit)?.grossCents ?? 0

      if (cents !== 0) {
        found.set(
          row.id,
          sharesOfReleases(releases, usedUp, cents).map(({ release, split }) => ({
            documentId: release.documentId,
            split,
          })),
        )
        usedUp += cents
      }
    }
  }

  return found
}

/**
 * What the business owes the tax for itself in the bookings of incoming
 * invoices, by booking. Goods at the zero rate book no tax: those of an
 * invoice are read off it (`zeroGoodsOf`), what a discount takes back of them
 * goes with the payment.
 */
async function ownPartsOf(
  tx: TenantTransaction,
  entryIds: Ids,
): Promise<ReadonlyMap<string, readonly OwnPart[]>> {
  const found = new Map<string, readonly OwnPart[]>()

  if (entryIds.size === 0) {
    return found
  }

  const invoices = await tx
    .select({
      id: incomingInvoices.id,
      creditNote: incomingInvoices.creditNote,
      journalEntryId: incomingInvoices.journalEntryId,
      ownTaxEntryId: incomingInvoices.ownTaxEntryId,
      serviceTaxEntryId: incomingInvoices.serviceTaxEntryId,
      issuedOn: incomingInvoices.issuedOn,
      suppliedOn: incomingInvoices.suppliedOn,
    })
    .from(incomingInvoices)
    .where(
      or(
        among(incomingInvoices.journalEntryId, entryIds),
        among(incomingInvoices.ownTaxEntryId, entryIds),
        among(incomingInvoices.serviceTaxEntryId, entryIds),
      ),
    )
  const paid = await tx
    .select({
      invoiceId: incomingPayments.invoiceId,
      discountCents: incomingPayments.discountCents,
      journalEntryId: incomingPayments.journalEntryId,
    })
    .from(incomingPayments)
    .where(among(incomingPayments.journalEntryId, entryIds))
  const invoiceIds = given([
    ...invoices.map((each) => each.id),
    ...paid.map((each) => each.invoiceId),
  ])
  const positions = new Map<string, IncomingPosition[]>()

  for (const { invoiceId, ...position } of invoiceIds.size === 0
    ? []
    : await tx
        .select({
          invoiceId: incomingInvoicePositions.invoiceId,
          account: incomingInvoicePositions.account,
          tax: incomingInvoicePositions.tax,
          netCents: incomingInvoicePositions.netCents,
          taxCents: incomingInvoicePositions.taxCents,
          jobId: incomingInvoicePositions.jobId,
        })
        .from(incomingInvoicePositions)
        .where(among(incomingInvoicePositions.invoiceId, invoiceIds))
        .orderBy(asc(incomingInvoicePositions.position))) {
    positions.set(invoiceId, [...(positions.get(invoiceId) ?? []), position])
  }

  const owedOn = (parts: readonly IncomingPosition[], sign: 1 | -1): readonly OwnPart[] =>
    parts.flatMap(({ tax, netCents }) =>
      isOwnTax(tax) || tax === 'eu_zero' ? [{ tax, netCents: sign * netCents }] : [],
    )

  for (const invoice of invoices) {
    const owed = owedOn(positions.get(invoice.id) ?? [], invoice.creditNote ? -1 : 1)
    const withInvoice: OwnPart[] = []
    const rates = incomingRates(
      incomingTaxDay({
        issuedOn: invoice.issuedOn as IsoDate,
        suppliedOn: invoice.suppliedOn as IsoDate | null,
      }),
    )
    const taxed = (taxes: readonly OwnTax[]) =>
      owed.some((part) => taxes.some((tax) => tax === part.tax) && ownTaxCents(part, rates) !== 0)

    // The base goes with the tax, where that has a booking of its own.
    for (const [entryId, taxes] of [
      // Approved before 0209, the tax of a service stands in the one booking there was. One
      // of a cent or two has no tax to book, and its base stays with the invoice.
      [
        invoice.serviceTaxEntryId ?? (taxed(ownTaxesByRule.service) ? invoice.ownTaxEntryId : null),
        ownTaxesByRule.service,
      ],
      [invoice.ownTaxEntryId, ownTaxesByRule.others],
    ] as const) {
      const parts = owed.filter((part) => taxes.some((tax) => tax === part.tax))

      if (entryId === null) {
        withInvoice.push(...parts)
      } else {
        found.set(entryId, [...(found.get(entryId) ?? []), ...parts])
      }
    }

    if (invoice.journalEntryId !== null) {
      found.set(invoice.journalEntryId, withInvoice)
    }
  }

  for (const payment of paid) {
    const taken = discountShares(positions.get(payment.invoiceId) ?? [], payment.discountCents)

    found.set(payment.journalEntryId, owedOn(taken, -1))
  }

  return found
}

/**
 * The progress invoices of these documents that have no booking of their own,
 * by number: issued before the business chose its chart.
 */
async function outsideJournalOf(
  tx: TenantTransaction,
  issued: Iterable<Issued>,
): Promise<ReadonlySet<string>> {
  const numbers = given(
    [...issued].flatMap((each) => each.content.deductions.map((deduction) => deduction.number)),
  )

  if (numbers.size === 0) {
    return numbers
  }

  const booked = await tx
    .select({ number: documents.number })
    .from(documents)
    .innerJoin(
      journalEntries,
      and(
        eq(journalEntries.documentId, documents.id),
        isNull(journalEntries.allocationId),
        eq(journalEntries.kind, 'regular'),
      ),
    )
    .where(
      sql`${documents.number} in (select jsonb_array_elements_text(${JSON.stringify([...numbers])}::jsonb))`,
    )
  const inJournal = given(booked.map((row) => row.number))

  return new Set([...numbers].filter((number) => !inJournal.has(number)))
}

/** The bookings of a period with what they book. */
export async function vatBookingsOf(
  tx: TenantTransaction,
  chart: Chart,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly VatBooking[]> {
  const entries: readonly EntryRow[] = await tx
    .select(entryColumns)
    .from(journalEntries)
    .where(and(gte(journalEntries.bookedOn, from), lte(journalEntries.bookedOn, until)))
    .orderBy(asc(journalEntries.year), asc(journalEntries.number))
  const cancelled = given(entries.map((entry) => entry.reversesId))
  const originals = new Map<string, EntryRow>(
    (cancelled.size === 0
      ? []
      : await tx
          .select(entryColumns)
          .from(journalEntries)
          .where(among(journalEntries.id, cancelled))
    ).map((entry) => [entry.id, entry]),
  )
  // What a reversal takes back is what the booking it cancels brought.
  const read = entries.flatMap((entry) => {
    const original = entry.reversesId === null ? entry : originals.get(entry.reversesId)

    // The opening of the books holds tax of returns from before it.
    return original === undefined || original.kind === 'opening' ? [] : [{ entry, original }]
  })
  const lines = await linesOf(tx, given(read.map(({ entry }) => entry.id)))
  const allocations = new Map<string, AllocationRow>()
  const allocationIds = given(read.map(({ original }) => original.allocationId))

  for (const row of allocationIds.size === 0
    ? []
    : await tx
        .select(allocationColumns)
        .from(paymentAllocations)
        .where(among(paymentAllocations.id, allocationIds))) {
    allocations.set(row.id, row)
  }

  const givenBack = await givenBackOf(
    tx,
    given(
      [...allocations.values()]
        .filter((row) => row.returnedSplit !== null)
        .map((row) => row.paymentId),
    ),
  )
  const booked = await issuedOf(
    tx,
    chart,
    given(
      read
        .filter(({ original }) => original.allocationId === null)
        .map(({ original }) => original.documentId),
    ),
  )
  const invoices = await issuedOf(
    tx,
    chart,
    given([
      ...[...booked.values()].map((each) => each.invoiceId),
      ...[...allocations.values()].map((row) => row.documentId),
      ...[...givenBack.values()].flat().map((part) => part.documentId),
    ]),
  )
  const outside = await outsideJournalOf(tx, booked.values())
  const late = await lateOf(tx, new Set(booked.keys()))
  const purchases = await ownPartsOf(
    tx,
    given(
      read
        .filter(({ original }) => original.documentId === null && original.paymentId === null)
        .map(({ original }) => original.id),
    ),
  )

  const sourceOf = (original: EntryRow): VatSource | null => {
    if (original.allocationId !== null) {
      const row = allocations.get(original.allocationId)

      if (row === undefined) {
        return null
      }

      const parts = givenBack.get(row.id) ?? []
      const withTax = parts.filter((part) => waitsForPayment(invoices, part.documentId))
      const invoice = invoices.get(row.documentId ?? (withTax[0] ?? parts[0])?.documentId ?? '')

      return {
        kind: 'allocation',
        booking: invoice === undefined ? 'none' : bookingOn(invoice),
        progress: invoice?.kind === 'progress_invoice',
        // Of a give-back over several invoices, only what is taxed with the money.
        candidates: candidatesOf(row, sumOf(withTax.length === 0 ? parts : withTax)),
      }
    }

    const purchase = purchases.get(original.id)

    if (purchase !== undefined) {
      return { kind: 'purchase', own: purchase }
    }

    const document = original.documentId === null ? undefined : booked.get(original.documentId)

    if (document === undefined) {
      return null
    }

    if (document.kind === 'credit_note') {
      const invoice = invoices.get(document.invoiceId ?? '')
      const progress = invoice?.kind === 'progress_invoice'

      return {
        kind: 'correction',
        progress,
        withPayment:
          progress ||
          (original.cashAccounting ?? invoice?.cashAccounting ?? document.cashAccounting),
      }
    }

    return {
      kind: 'document',
      document: document.content,
      cashAccounting: document.cashAccounting,
      outsideJournal: [...outside],
      late: late.get(document.id) ?? [],
    }
  }

  return [
    ...read.map(({ entry, original }) => ({
      bookedOn: entry.bookedOn as IsoDate,
      lines: lines.get(entry.id) ?? [],
      source: sourceOf(original),
      reversal: entry.reversesId !== null,
    })),
    ...(await zeroGoodsOf(tx, chart, from, until)),
  ]
}

/**
 * Goods from the EU at the zero rate on the invoices of suppliers (#1349), on
 * the day their tax would arise. No tax, no booking, and the one of the
 * invoice may stand in another month: so they are read off the invoices, as a
 * booking of nothing on the day it would stand, and one more where the invoice
 * was cancelled. A credit note takes them back when it is booked, like a tax.
 */
async function zeroGoodsOf(
  tx: TenantTransaction,
  chart: Chart,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly VatBooking[]> {
  const booking = alias(journalEntries, 'booking')
  const reversal = alias(journalEntries, 'reversal')
  const rows = await tx
    .select({
      creditNote: incomingInvoices.creditNote,
      issuedOn: incomingInvoices.issuedOn,
      suppliedOn: incomingInvoices.suppliedOn,
      netCents: incomingInvoicePositions.netCents,
      bookedOn: booking.bookedOn,
      bookedAt: booking.createdAt,
      reversedOn: reversal.bookedOn,
      reversedAt: reversal.createdAt,
    })
    .from(incomingInvoicePositions)
    .innerJoin(incomingInvoices, eq(incomingInvoices.id, incomingInvoicePositions.invoiceId))
    .innerJoin(booking, eq(booking.id, incomingInvoices.journalEntryId))
    .leftJoin(reversal, eq(reversal.reversesId, booking.id))
    .where(
      and(
        eq(incomingInvoicePositions.tax, 'eu_zero'),
        // Not the day of the invoice: billed late, the tax arises before it.
        lte(sql`coalesce(${incomingInvoices.suppliedOn}, ${incomingInvoices.issuedOn})`, until),
      ),
    )

  if (rows.length === 0) {
    return []
  }

  const dayOf = await journalDays(tx, chart)

  return rows.flatMap((row): readonly VatBooking[] => {
    const arises = ownTaxDay(
      { issuedOn: row.issuedOn as IsoDate, suppliedOn: row.suppliedOn as IsoDate | null },
      'eu_zero',
    )
    const day = row.creditNote ? (row.bookedOn as IsoDate) : dayOf(arises, row.bookedAt)
    const back =
      row.reversedAt === null
        ? null
        : row.creditNote
          ? (row.reversedOn as IsoDate)
          : dayOf(day, row.reversedAt)
    const of = (bookedOn: IsoDate | null, reverses: boolean): readonly VatBooking[] =>
      bookedOn === null || bookedOn < from || until < bookedOn
        ? []
        : [
            {
              bookedOn,
              lines: [],
              source: {
                kind: 'purchase',
                own: [{ tax: 'eu_zero', netCents: (row.creditNote ? -1 : 1) * row.netCents }],
              },
              reversal: reverses,
            },
          ]

    return [...of(day, false), ...of(back, true)]
  })
}

/** The first day goods at the zero rate stand on, or null without any: no booking says it. */
export async function zeroGoodsSince(tx: TenantTransaction, chart: Chart): Promise<IsoDate | null> {
  const goods = await zeroGoodsOf(tx, chart, chartStart(chart), '9999-12-31' as IsoDate)

  return goods.map(({ bookedOn }) => bookedOn).sort()[0] ?? null
}

/**
 * What came in on the progress invoices of a final invoice after its work, by
 * final invoice: it reversed what those payments had booked and names itself
 * in the reversal (`bookDocument`).
 */
async function lateOf(
  tx: TenantTransaction,
  documentIds: Ids,
): Promise<ReadonlyMap<string, BilledAmount[]>> {
  const found = new Map<string, BilledAmount[]>()

  if (documentIds.size > 0) {
    const rows = await tx
      .select({ documentId: journalEntries.documentId, split: paymentAllocations.split })
      .from(journalEntries)
      .innerJoin(paymentAllocations, eq(paymentAllocations.id, journalEntries.allocationId))
      .where(
        and(
          among(journalEntries.documentId, documentIds),
          isNotNull(journalEntries.allocationId),
          eq(journalEntries.kind, 'reversal'),
        ),
      )

    for (const { documentId, split } of rows) {
      const amount = amountOf(split)

      if (documentId !== null && amount !== null) {
        found.set(documentId, [...(found.get(documentId) ?? []), amount])
      }
    }
  }

  return found
}

/**
 * What payments made due without any tax in a period (`withoutTaxOf`): at 0 %,
 * and the cents whose tax rounds to nothing. They book nothing, so they are
 * read off the payments themselves, on the day their booking would stand.
 */
export async function untaxedPaymentsOf(
  tx: TenantTransaction,
  chart: Chart,
  from: IsoDate,
  until: IsoDate,
): Promise<readonly ByRateNet[]> {
  const receipt = alias(journalEntries, 'receipt')
  const reversal = alias(journalEntries, 'reversal')
  const own = alias(journalEntries, 'own')
  const rows = await tx
    .select({
      ...allocationColumns,
      receiptAt: receipt.createdAt,
      ownOn: own.bookedOn,
      reversedOn: reversal.bookedOn,
    })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .innerJoin(
      receipt,
      and(
        eq(receipt.paymentId, payments.id),
        isNull(receipt.allocationId),
        eq(receipt.kind, 'regular'),
      ),
    )
    .leftJoin(reversal, eq(reversal.reversesId, receipt.id))
    .leftJoin(
      own,
      and(
        eq(own.allocationId, paymentAllocations.id),
        isNull(own.documentId),
        eq(own.kind, 'regular'),
      ),
    )
    .where(
      and(
        // A claim is covered out of a credit, which may be what was given back (#1318).
        sql`${paymentAllocations.kind} in ('invoice', 'refund', 'reshare', 'claim')`,
        or(
          and(
            lte(paymentAllocations.allocatedOn, until),
            // Recorded late, it stands in a month after its own. Months begin at
            // midnight in Germany, as a closing does, not at that of the database.
            or(
              gte(paymentAllocations.allocatedOn, from),
              sql`greatest(${paymentAllocations.createdAt}, ${receipt.createdAt}) >= (${from}::date)::timestamp at time zone 'Europe/Berlin'`,
            ),
          ),
          and(gte(reversal.bookedOn, from), lte(reversal.bookedOn, until)),
        ),
      ),
    )

  if (rows.length === 0) {
    return []
  }

  const givenBack = await givenBackOf(
    tx,
    given(rows.filter((row) => row.returnedSplit !== null).map((row) => row.paymentId)),
  )
  const invoices = await issuedOf(
    tx,
    chart,
    given([
      ...rows.map((row) => row.documentId),
      ...[...givenBack.values()].flat().map((part) => part.documentId),
    ]),
  )
  const dayOf = await journalDays(tx, chart)
  const within = (day: string | null) => day !== null && from <= day && day <= until

  return rows.flatMap((row) => {
    const part = withoutTaxOf(
      waitsForPayment(invoices, row.documentId) ? amountOf(row.split) : null,
      sumOf(
        (givenBack.get(row.id) ?? []).filter((each) => waitsForPayment(invoices, each.documentId)),
      ),
    )
    const at = row.receiptAt > row.createdAt ? row.receiptAt : row.createdAt
    const day = row.ownOn ?? dayOf(row.allocatedOn as IsoDate, at)
    const back = Object.fromEntries(
      Object.entries(part).map(([rate, cents]) => [rate, -cents]),
    ) as ByRateNet

    return [...(within(day) ? [part] : []), ...(within(row.reversedOn) ? [back] : [])]
  })
}
