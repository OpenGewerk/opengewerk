import {
  afterEndMark,
  daysUntilEnd,
  type IsoDate,
  lastServiceDay,
  type RenewalKind,
  type JobId,
  keptUntilEnd,
  type VatRate,
  visitDescription,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm'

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

  // The end of a notice, or of a first term that does not renew (#1249).
  const endsOn = await contractEndOf(tx, invoice.maintenanceContractId)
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
 * comes over the rest again; after the end moved, `endMovedFor` puts the
 * difference right (#1239).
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

/**
 * The last day of a contract: the day a notice ends it, the end of its first
 * term where it does not renew, or null while it runs on (#1249). A notice
 * taken back does not let one that does not renew run on.
 */
async function contractEndOf(tx: TenantTransaction, contractId: string): Promise<IsoDate | null> {
  const [contract] = await tx
    .select({
      startsOn: maintenanceContracts.startsOn,
      termMonths: maintenanceContracts.termMonths,
      renewal: maintenanceContracts.renewal,
      renewalMonths: maintenanceContracts.renewalMonths,
      noticeMonths: maintenanceContracts.noticeMonths,
      endsOn: maintenanceContracts.endsOn,
    })
    .from(maintenanceContracts)
    .where(eq(maintenanceContracts.id, contractId as never))

  return contract
    ? lastServiceDay({
        startsOn: contract.startsOn as IsoDate,
        termMonths: contract.termMonths,
        renewal: contract.renewal as RenewalKind,
        renewalMonths: contract.renewalMonths,
        noticeMonths: contract.noticeMonths,
        endsOn: contract.endsOn as IsoDate | null,
      })
    : null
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
  /**
   * The invoice a correction puts right: the one that bills these days, the
   * recurring invoice or an invoice that billed them again (#1244). Where the
   * days of the new end reach back past such an invoice, its own days come
   * first, and the rest is the next step.
   */
  readonly target: { readonly id: string; readonly number: string | null }
  /**
   * What issued corrections about something else took back of the invoice a
   * correction puts right, net, not reckoned into the step (as for #1040):
   * a price put right would count by the day, goodwill would not, and the
   * office decides at the amount of the draft.
   */
  readonly earlierCents: number
  /** Whether, once this step is issued, a further one has an amount to take back (#1249). */
  readonly restAfter: boolean
  /** The lines, with the sign the document takes them with: a minus on a correction. */
  readonly lines: readonly AfterEndLine[]
}

/** The end a designation of a correction over the rest names, read back from `afterEndMark`. */
const markedEnd = /, nach dem Vertragsende am (\d{2})\.(\d{2})\.(\d{4})$/u

/** The day before a day. */
function dayBefore(day: IsoDate): IsoDate {
  const previous = new Date(`${day}T12:00:00Z`)

  previous.setUTCDate(previous.getUTCDate() - 1)

  return previous.toISOString().slice(0, 10) as IsoDate
}

/**
 * The invoices that bill a recurring invoice again (#1239), issued and not
 * cancelled, with the last day each bills: one of a single day names no end
 * (#1245). Locked for share where a route acts on them (#1246): a
 * cancellation, which locks one for update, waits for the route or the route
 * for it, and whichever comes second sees what the first left.
 */
export async function rebillsOf(
  tx: TenantTransaction,
  invoiceId: string,
  lock = false,
): Promise<
  readonly {
    readonly id: string
    readonly number: string | null
    readonly issuedAt: Date | null
    readonly from: IsoDate
    readonly until: IsoDate
  }[]
> {
  const query = tx
    .select({
      id: documents.id,
      number: documents.number,
      issuedAt: documents.issuedAt,
      serviceFrom: documents.serviceFrom,
      serviceUntil: documents.serviceUntil,
    })
    .from(documents)
    .where(
      and(
        eq(documents.rebilledInvoiceId, invoiceId as never),
        eq(documents.kind, 'final_invoice'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
      ),
    )
    .orderBy(desc(documents.issuedAt))
  const rows = lock ? await query.for('share') : await query

  return rows.flatMap((row) =>
    row.serviceFrom === null
      ? []
      : [
          {
            id: row.id,
            number: row.number,
            issuedAt: row.issuedAt,
            from: row.serviceFrom as IsoDate,
            until: (row.serviceUntil ?? row.serviceFrom) as IsoDate,
          },
        ],
  )
}

/**
 * What changed after the rest of an issued recurring invoice was put right
 * (#1239), or null: no issued Rechnungskorrektur over the rest, or the end of
 * today is the one put right last. Which end that is says the document issued
 * last of those that put it right: a correction over the rest, of the
 * recurring invoice or of an invoice that billed it again, by the end its
 * lines name, and an invoice that bills it again (`rebilled_invoice_id`) by
 * the last day of its period.
 */
export async function endMovedFor(
  tx: TenantTransaction,
  invoice: {
    readonly id: string
    readonly number: string | null
    readonly kind: string
    readonly maintenanceContractId: string | null
    readonly serviceFrom: string | null
    readonly serviceUntil: string | null
  },
  lock = false,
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
  const rebills = await rebillsOf(tx, invoice.id, lock)
  // The lines of the issued corrections over the rest, of the recurring
  // invoice and of the invoices that billed it again, the latest first.
  const taken = await tx
    .select({
      id: documents.id,
      number: documents.number,
      issuedAt: documents.issuedAt,
      predecessor: documents.predecessorDocumentId,
      designation: documentLines.designation,
      netCents: documentLines.netCents,
    })
    .from(documents)
    .innerJoin(documentLines, eq(documentLines.documentId, documents.id))
    .where(
      and(
        inArray(documents.predecessorDocumentId, [
          invoice.id,
          ...rebills.map((rebill) => rebill.id),
        ] as never[]),
        eq(documents.kind, 'credit_note'),
        eq(documents.status, 'issued'),
        isNull(documents.deletedAt),
        isNull(documentLines.deletedAt),
        sql`${documentLines.designation} ~ ${markedPattern}`,
      ),
    )
    .orderBy(desc(documents.issuedAt), asc(documentLines.position))

  // Only once the recurring invoice itself was put right.
  if (!taken.some((line) => line.predecessor === invoice.id)) {
    return null
  }

  const lastTaken = taken[0]
  const lastBilled = rebills[0]
  const byBill =
    lastBilled !== undefined &&
    lastTaken !== undefined &&
    (lastBilled.issuedAt?.getTime() ?? 0) > (lastTaken.issuedAt?.getTime() ?? 0)
  const read = markedEnd.exec(lastTaken?.designation ?? '')
  const settledEnd = byBill
    ? lastBilled.until
    : read
      ? (`${read[3]}-${read[2]}-${read[1]}` as IsoDate)
      : null

  if (settledEnd === null) {
    return null
  }

  const ends = await contractEndOf(tx, invoice.maintenanceContractId)
  // Past the period the contract no longer ends within it: all of it stays billed.
  const endsOn = ends === null || ends >= period.until ? null : ends
  const end = endsOn ?? period.until

  if (end === settledEnd) {
    return null
  }

  const earlier = end < settledEnd
  const lines = await tx
    .select()
    .from(documentLines)
    .where(and(eq(documentLines.documentId, invoice.id as never), isNull(documentLines.deletedAt)))
    .orderBy(asc(documentLines.position), asc(documentLines.id))
  const items = lines.filter((line) => line.kind === 'item')

  // The step a draft takes: the days from `reach` to `upTo` at `target`.
  // Moved earlier, the days go back to the invoice that bills them: an
  // invoice that billed them again where the end put right lies in its
  // period, and only as far back as its first day, by its own lines and
  // amounts (#1244); the rest is the next step. A step that comes to nought
  // at it leaves its days and goes on before it, so that what is open at
  // the recurring invoice is not hidden behind it.
  const stepFrom = async (upTo: IsoDate) => {
    const holder = earlier
      ? rebills.find((rebill) => rebill.from <= upTo && upTo <= rebill.until)
      : undefined

    const reach =
      holder !== undefined && end < dayBefore(holder.from) ? dayBefore(holder.from) : end
    const target = holder ?? { id: invoice.id, number: invoice.number }

    // The lines and the period the step reckons by: an invoice that billed
    // the days again by its own, as the office issued it.
    const own =
      holder === undefined
        ? items
        : (
            await tx
              .select()
              .from(documentLines)
              .where(
                and(
                  eq(documentLines.documentId, holder.id as never),
                  isNull(documentLines.deletedAt),
                ),
              )
              .orderBy(asc(documentLines.position), asc(documentLines.id))
          ).filter((line) => line.kind === 'item')
    const over = holder === undefined ? period : { from: holder.from, until: holder.until }
    const { kept, all } = daysUntilEnd(over, reach)
    const { kept: keptBefore } = daysUntilEnd(over, upTo)
    const after = dayAfter(earlier ? reach : upTo)
    // Never before the period: an end before it took back all of it, and
    // the days before it the recurring invoice never billed (#1247).
    const from = after < period.from ? period.from : after
    const until = earlier ? upTo : end

    const lines = own.flatMap((line) => {
      // What stays billed by the end put right less what stays by the new
      // one: more than nought where the end moved earlier.
      const more =
        keptUntilEnd(line.netCents, over, upTo) - keptUntilEnd(line.netCents, over, reach)

      if (more === 0) {
        return []
      }

      const mark = earlier ? afterEndMark(reach) : `, ${germanDay(from)} bis ${germanDay(until)}`

      return [
        {
          kind: 'item' as const,
          designation: `${line.designation.slice(0, 1000 - mark.length)}${mark}`,
          description: earlier
            ? `Anteilig nach Tagen: ${String(kept)} statt ${String(keptBefore)} von ${String(all)} Tagen ${holder === undefined ? '' : 'dieser Rechnung '}bleiben berechnet.`
            : `Zur Dauerrechnung ${invoice.number ?? ''}: ${String(kept - keptBefore)} von ${String(all)} Tagen werden anteilig wieder berechnet.`,
          quantityMilli: 1000,
          unit: 'flat_rate' as const,
          // A correction takes back with a minus, an invoice bills with a plus.
          unitPriceCents: -more,
          vatRate: line.vatRate as VatRate,
          netCents: -more,
        },
      ]
    })

    return { upTo, reach, target, lines }
  }

  let step = await stepFrom(settledEnd)

  while (step.lines.length === 0 && earlier && step.reach !== end) {
    step = await stepFrom(step.reach)
  }

  const { upTo, reach, target, lines: moved } = step

  if (moved.length === 0) {
    return null
  }

  // What the next step would take back once this one is issued.
  let next = step

  while (earlier && next.reach !== end) {
    next = await stepFrom(next.reach)

    if (next.lines.length > 0) {
      break
    }
  }

  const restAfter = next !== step && next.lines.length > 0

  const after = dayAfter(earlier ? reach : upTo)
  const from = after < period.from ? period.from : after
  const until = earlier ? upTo : end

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
  // Corrections of the target about something else, for the notice.
  const [other] = earlier
    ? await tx
        .select({ cents: sql<string>`coalesce(-sum(${documentLines.netCents}), 0)` })
        .from(documentLines)
        .innerJoin(documents, eq(documents.id, documentLines.documentId))
        .where(
          and(
            eq(documents.predecessorDocumentId, target.id as never),
            eq(documents.kind, 'credit_note'),
            eq(documents.status, 'issued'),
            isNull(documents.deletedAt),
            isNull(documentLines.deletedAt),
            sql`${documentLines.designation} !~ ${markedPattern}`,
          ),
        )
    : []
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
    target: { id: target.id, number: target.number },
    earlierCents: Number(other?.cents ?? 0),
    restAfter,
    lines: moved,
  }
}
