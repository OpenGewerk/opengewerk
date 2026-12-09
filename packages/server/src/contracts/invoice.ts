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
import { and, asc, eq, exists, isNull, or, sql } from 'drizzle-orm'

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

/**
 * Which Rechnungskorrektur of a recurring invoice already takes back what it
 * bills after the end of its contract (#1040): an issued one with a line that
 * names this end (`afterEndMark`), at whatever amount the office set, or else
 * a draft, which the office issues or deletes before it makes another. Null
 * where there is none. An issued one about something else, a goodwill credit
 * or a discount, does not count, before the notice or after it.
 */
export async function correctionAfterNotice(
  tx: TenantTransaction,
  invoice: { readonly id: string; readonly maintenanceContractId: string | null },
): Promise<{ readonly id: string; readonly status: 'issued' | 'draft' } | null> {
  if (invoice.maintenanceContractId === null) {
    return null
  }

  const [contract] = await tx
    .select({ endsOn: maintenanceContracts.endsOn })
    .from(maintenanceContracts)
    .where(eq(maintenanceContracts.id, invoice.maintenanceContractId as never))

  if (!contract?.endsOn) {
    return null
  }

  const mark = afterEndMark(contract.endsOn as IsoDate)
  const found = await tx
    .select({ id: documents.id, status: documents.status })
    .from(documents)
    .where(
      and(
        eq(documents.predecessorDocumentId, invoice.id as never),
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
                    sql`right(${documentLines.designation}, ${mark.length}) = ${mark}`,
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
