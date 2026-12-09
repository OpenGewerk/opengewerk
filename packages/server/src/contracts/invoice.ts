import {
  afterEndMark,
  daysUntilEnd,
  type IsoDate,
  type JobId,
  keptUntilEnd,
  type VatRate,
  visitDescription,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, desc, eq, exists, isNull, or, sql } from 'drizzle-orm'

import { documentLines, documents, jobs, maintenanceContracts } from '../database/schema/index.js'

/** The one line of an invoice out of the reports of a maintenance at a flat price. */
export interface ContractFlatLine {
  readonly kind: 'item'
  readonly designation: string
  readonly description: string
  readonly quantityMilli: number
  readonly unit: 'flat_rate'
  readonly unitPriceCents: number
  readonly vatRate: 'standard'
  readonly netCents: number
}

/**
 * The line of the invoice out of the reports of a maintenance (#294) whose
 * contract has a flat price per maintenance, or null: for a job no contract
 * made, for a contract at effort, whose invoice comes out of the report as
 * usual, and for one paid per period, which the recurring invoice bills.
 *
 * The flat price takes the place of the lines of the report: the services it
 * covers are what the report writes down. What came on top the office adds
 * to the draft, which is what an invoice out of a report is until it is
 * issued.
 */
export async function contractFlatLineFor(
  tx: TenantTransaction,
  jobId: string | null,
): Promise<ContractFlatLine | null> {
  if (jobId === null || !isUuid(jobId)) {
    return null
  }

  const [found] = await tx
    .select({
      dueOn: jobs.maintenanceDueOn,
      number: maintenanceContracts.number,
      designation: maintenanceContracts.designation,
      services: maintenanceContracts.services,
      priceKind: maintenanceContracts.priceKind,
      flatCents: maintenanceContracts.flatCents,
      paymentRhythm: maintenanceContracts.paymentRhythm,
    })
    .from(jobs)
    .innerJoin(maintenanceContracts, eq(maintenanceContracts.id, jobs.maintenanceContractId))
    .where(eq(jobs.id, jobId as JobId))

  if (
    !found ||
    found.dueOn === null ||
    found.priceKind !== 'flat' ||
    found.flatCents === null ||
    found.paymentRhythm !== 'visit'
  ) {
    return null
  }

  return {
    kind: 'item',
    designation: found.designation,
    description: visitDescription(found, found.dueOn as IsoDate),
    quantityMilli: 1000,
    unit: 'flat_rate',
    unitPriceCents: found.flatCents,
    vatRate: 'standard',
    netCents: found.flatCents,
  }
}

/** A line of a Rechnungskorrektur that takes back what a period bills after its contract ended. */
export interface AfterEndLine {
  readonly kind: 'item'
  readonly designation: string
  readonly description: string
  readonly quantityMilli: number
  readonly unit: 'flat_rate'
  readonly unitPriceCents: number
  readonly vatRate: VatRate
  readonly netCents: number
}

/**
 * What a recurring invoice bills after its contract ended, all from one
 * reading of the end: the lines that take it back, the end, the days kept of
 * the period and the net amounts kept and taken back.
 */
export interface AfterEndRest {
  readonly lines: readonly AfterEndLine[]
  readonly endsOn: IsoDate
  readonly keptDays: number
  readonly allDays: number
  readonly keptCents: number
  readonly backCents: number
}

/**
 * The lines of a Rechnungskorrektur of an issued recurring invoice whose
 * contract ends within its period (#1040): for each line of the invoice what
 * it bills after the end, with the sign turned. A line with a minus, a
 * discount say, gives back its part after the end too, so that what stays is
 * the same share of each. Of each line the part up to
 * the end stays billed, by the day and rounded to the cent (`keptUntilEnd`,
 * decided by Moritz on 27.11.2026); the office may change the amount before
 * issuing. Null where the invoice is no such one: not a recurring invoice of
 * a contract, or one whose contract does not end before its period does.
 */
export async function afterEndLinesFor(
  tx: TenantTransaction,
  invoice: {
    readonly id: string
    readonly kind: string
    readonly maintenanceContractId: string | null
    readonly serviceFrom: string | null
    readonly serviceUntil: string | null
  },
): Promise<AfterEndRest | null> {
  if (
    invoice.kind !== 'recurring_invoice' ||
    invoice.maintenanceContractId === null ||
    invoice.serviceFrom === null ||
    invoice.serviceUntil === null
  ) {
    return null
  }

  const [contract] = await tx
    .select({ endsOn: maintenanceContracts.endsOn })
    .from(maintenanceContracts)
    .where(eq(maintenanceContracts.id, invoice.maintenanceContractId as never))

  const endsOn = (contract?.endsOn ?? null) as IsoDate | null
  const period = { from: invoice.serviceFrom as IsoDate, until: invoice.serviceUntil as IsoDate }

  if (endsOn === null || endsOn >= period.until) {
    return null
  }

  const lines = await tx
    .select()
    .from(documentLines)
    .where(and(eq(documentLines.documentId, invoice.id as never), isNull(documentLines.deletedAt)))
    .orderBy(asc(documentLines.position), asc(documentLines.id))
  const { kept, all } = daysUntilEnd(period, endsOn)
  // The line names the end after its own designation, within the 1000
  // characters a designation may have.
  const after = afterEndMark(endsOn)

  const items = lines.filter((line) => line.kind === 'item')
  const rest = items.flatMap((line) => {
    const back = line.netCents - keptUntilEnd(line.netCents, period, endsOn)

    return back === 0
      ? []
      : [
          {
            kind: 'item' as const,
            designation: `${line.designation.slice(0, 1000 - after.length)}${after}`,
            description: `Anteilig nach Tagen: ${kept} von ${all} Tagen bleiben berechnet.`,
            quantityMilli: 1000,
            unit: 'flat_rate' as const,
            unitPriceCents: -back,
            vatRate: line.vatRate as VatRate,
            netCents: -back,
          },
        ]
  })
  const backCents = rest.reduce((sum, line) => sum - line.netCents, 0)

  return {
    lines: rest,
    endsOn,
    keptDays: kept,
    allDays: all,
    keptCents: items.reduce((sum, line) => sum + line.netCents, 0) - backCents,
    backCents,
  }
}

/** `afterEndMarked` for PostgreSQL, as a regular expression of its own. */
const markedPattern = ', nach dem Vertragsende am [0-9]{2}[.][0-9]{2}[.][0-9]{4}$'

/**
 * Which Rechnungskorrektur of a recurring invoice already takes back what it
 * bills after the end of its contract (#1040): an issued one with a line that
 * carries the mark of `afterEndMark`, for whatever end and at whatever amount
 * the office set, or else a draft, which the office issues or deletes before
 * it makes another. Null where there is none. One about something else, a
 * goodwill credit or a discount, does not count. Once one is issued, none
 * comes over the rest again, also after the end moved: what differs then the
 * office puts right itself.
 */
export async function correctionAfterNotice(
  tx: TenantTransaction,
  invoiceId: string,
): Promise<{ readonly id: string; readonly status: 'issued' | 'draft' } | null> {
  const found = await tx
    .select({ id: documents.id, status: documents.status })
    .from(documents)
    .where(
      and(
        eq(documents.predecessorDocumentId, invoiceId as never),
        eq(documents.kind, 'credit_note'),
        isNull(documents.deletedAt),
        or(
          eq(documents.status, 'draft'),
          and(
            eq(documents.status, 'issued'),
            exists(
              tx
                .select({ id: documentLines.id })
                .from(documentLines)
                .where(
                  and(
                    eq(documentLines.documentId, documents.id),
                    isNull(documentLines.deletedAt),
                    sql`${documentLines.designation} ~ ${markedPattern}`,
                  ),
                ),
            ),
          ),
        ),
      ),
    )
  const issued = found.find((row) => row.status === 'issued')
  const draft = found.find((row) => row.status === 'draft')
  const taken = issued ?? draft

  return taken ? { id: taken.id, status: taken.status as 'issued' | 'draft' } : null
}

/** A day as it is written in German, 31.10.2027. */
function germanDay(day: IsoDate): string {
  return day.split('-').reverse().join('.')
}

/** The day after a day. */
function dayAfter(day: IsoDate): IsoDate {
  const next = new Date(`${day}T12:00:00Z`)

  next.setUTCDate(next.getUTCDate() + 1)

  return next.toISOString().slice(0, 10) as IsoDate
}

/**
 * What changed for a recurring invoice whose rest after the end of its
 * contract was put right, once the end moved after it (#1239). The difference
 * is worked out by the day between the end that was put right and the end of
 * today, line by line, so that an amount the office changed before issuing
 * stays as it was.
 */
export interface EndMoved {
  /** A Rechnungskorrektur takes back more, the end lies earlier; an invoice bills days again, it lies later. */
  readonly kind: 'correction' | 'invoice'
  /** The end that was put right, the last day of the period where an invoice billed all of it again. */
  readonly settledEnd: IsoDate
  /** The number of the document that put it right last, and whether it was a correction or an invoice. */
  readonly settledBy: string | null
  readonly settledKind: 'correction' | 'invoice'
  /** The end of today, null where the contract no longer ends within the period. */
  readonly endsOn: IsoDate | null
  /** What issued corrections over the rest took back, less what invoices billed again, net. */
  readonly takenCents: number
  /** What is to be taken back after the end of today, net, by the day. */
  readonly dueCents: number
  /** What the lines take back more or bill again, net. */
  readonly differenceCents: number
  /** The days the difference covers. */
  readonly from: IsoDate
  readonly until: IsoDate
  /** The lines, with the sign the document takes them with: a minus on a correction. */
  readonly lines: readonly AfterEndLine[]
}

/** The end a designation of a correction over the rest names, read back from `afterEndMark`. */
const markedEnd = /, nach dem Vertragsende am (\d{2})\.(\d{2})\.(\d{4})$/u

/**
 * What changed after the rest of an issued recurring invoice was put right
 * (#1239), or null: no issued Rechnungskorrektur over the rest, or the end of
 * today is the one put right last. Which end that is says the document issued
 * last of those that put it right: a correction over the rest by the end its
 * lines name, an invoice that bills the invoice again (`rebilled_invoice_id`)
 * by the end of its period.
 */
export async function endMovedFor(
  tx: TenantTransaction,
  invoice: {
    readonly id: string
    readonly kind: string
    readonly maintenanceContractId: string | null
    readonly serviceFrom: string | null
    readonly serviceUntil: string | null
  },
): Promise<EndMoved | null> {
  if (
    invoice.kind !== 'recurring_invoice' ||
    invoice.maintenanceContractId === null ||
    invoice.serviceFrom === null ||
    invoice.serviceUntil === null
  ) {
    return null
  }

  const period = { from: invoice.serviceFrom as IsoDate, until: invoice.serviceUntil as IsoDate }
  // The lines of the issued corrections over the rest, the latest first.
  const taken = await tx
    .select({
      id: documents.id,
      number: documents.number,
      issuedAt: documents.issuedAt,
      designation: documentLines.designation,
      netCents: documentLines.netCents,
    })
    .from(documents)
    .innerJoin(documentLines, eq(documentLines.documentId, documents.id))
    .where(
      and(
        eq(documents.predecessorDocumentId, invoice.id as never),
        eq(documents.kind, 'credit_note'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        isNull(documentLines.deletedAt),
        sql`${documentLines.designation} ~ ${markedPattern}`,
      ),
    )
    .orderBy(desc(documents.issuedAt), asc(documentLines.position))

  if (taken.length === 0) {
    return null
  }

  // The issued invoices that bill it again, the latest first.
  const billed = await tx
    .select({
      id: documents.id,
      number: documents.number,
      issuedAt: documents.issuedAt,
      serviceUntil: documents.serviceUntil,
    })
    .from(documents)
    .where(
      and(
        eq(documents.rebilledInvoiceId, invoice.id as never),
        eq(documents.kind, 'final_invoice'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )
    .orderBy(desc(documents.issuedAt))

  const lastTaken = taken[0]
  const lastBilled = billed[0]
  const byBill =
    lastBilled !== undefined &&
    lastTaken !== undefined &&
    (lastBilled.issuedAt?.getTime() ?? 0) > (lastTaken.issuedAt?.getTime() ?? 0)
  const read = markedEnd.exec(lastTaken?.designation ?? '')
  const settledEnd = byBill
    ? ((lastBilled.serviceUntil ?? period.until) as IsoDate)
    : read
      ? (`${read[3]}-${read[2]}-${read[1]}` as IsoDate)
      : null

  if (settledEnd === null) {
    return null
  }

  const [contract] = await tx
    .select({ endsOn: maintenanceContracts.endsOn })
    .from(maintenanceContracts)
    .where(eq(maintenanceContracts.id, invoice.maintenanceContractId as never))
  const ends = (contract?.endsOn ?? null) as IsoDate | null
  // Past the period the contract no longer ends within it: all of it stays billed.
  const endsOn = ends === null || ends >= period.until ? null : ends
  const end = endsOn ?? period.until

  if (end === settledEnd) {
    return null
  }

  const lines = await tx
    .select()
    .from(documentLines)
    .where(and(eq(documentLines.documentId, invoice.id as never), isNull(documentLines.deletedAt)))
    .orderBy(asc(documentLines.position), asc(documentLines.id))
  const items = lines.filter((line) => line.kind === 'item')
  const earlier = end < settledEnd
  const from = earlier ? dayAfter(end) : dayAfter(settledEnd)
  const until = earlier ? settledEnd : end
  const { kept, all } = daysUntilEnd(period, end)
  const { kept: keptBefore } = daysUntilEnd(period, settledEnd)
  const moved = items.flatMap((line) => {
    // What stays billed by the end put right less what stays by the end of
    // today: more than nought where the end moved earlier.
    const more =
      keptUntilEnd(line.netCents, period, settledEnd) - keptUntilEnd(line.netCents, period, end)

    if (more === 0) {
      return []
    }

    const mark = earlier ? afterEndMark(end) : `, ${germanDay(from)} bis ${germanDay(until)}`

    return [
      {
        kind: 'item' as const,
        designation: `${line.designation.slice(0, 1000 - mark.length)}${mark}`,
        description: earlier
          ? `Anteilig nach Tagen: ${String(kept)} statt ${String(keptBefore)} von ${String(all)} Tagen bleiben berechnet.`
          : `Anteilig nach Tagen: ${String(kept - keptBefore)} von ${String(all)} Tagen der Dauerrechnung werden wieder berechnet.`,
        quantityMilli: 1000,
        unit: 'flat_rate' as const,
        // A correction takes back with a minus, an invoice bills with a plus.
        unitPriceCents: -more,
        vatRate: line.vatRate as VatRate,
        netCents: -more,
      },
    ]
  })

  if (moved.length === 0) {
    return null
  }

  // What the invoices that bill it again billed, net.
  const [again] = await tx
    .select({ cents: sql<string>`coalesce(sum(${documentLines.netCents}), 0)` })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(
      and(
        eq(documents.rebilledInvoiceId, invoice.id as never),
        eq(documents.kind, 'final_invoice'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        isNull(documentLines.deletedAt),
      ),
    )
  const takenCents = taken.reduce((sum, line) => sum - line.netCents, 0) - Number(again?.cents ?? 0)
  const dueCents = items.reduce(
    (sum, line) => sum + line.netCents - keptUntilEnd(line.netCents, period, end),
    0,
  )

  return {
    kind: earlier ? 'correction' : 'invoice',
    settledEnd,
    settledBy: (byBill ? lastBilled.number : lastTaken?.number) ?? null,
    settledKind: byBill ? 'invoice' : 'correction',
    endsOn,
    takenCents,
    dueCents,
    differenceCents: Math.abs(moved.reduce((sum, line) => sum + line.netCents, 0)),
    from,
    until,
    lines: moved,
  }
}
