import type {
  CustomerId,
  DeadlineKind,
  DocumentId,
  InstallationId,
  JobId,
  SiteId,
  TaskId,
  TenantId,
} from '@opengewerk/domain'
import {
  endsWithItsRecord,
  erasureKinds,
  erasureKindWords,
  type Identity,
  isAllowed,
} from '@opengewerk/domain'
import {
  type DeadlineEntry,
  type DeadlineKindEntry,
  type DeadlineRules,
  deadlineSettingsOf,
  responsibleFor,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, eq, inArray, sql } from 'drizzle-orm'

import type { ApplicationDeadlineColumns } from '../database/schema/deadlines.js'
import { customers, deadlines, tasks } from '../database/schema/index.js'
import { type DeadlineRow, taskOfTheDay, waitsForTheDay } from './engine.js'
import { incomingPaymentKind, mayAnswerDeadline } from './payment-access.js'
import { deadlineKinds } from './registry.js'

/** One deadline as the office of a business reads it in the list "Fristen". */
export interface BusinessDeadlineEntry extends Omit<DeadlineEntry, 'source'> {
  /** The trade package the kind comes from, or null for the core. */
  readonly trade: string | null
  readonly source: {
    readonly label: string
    readonly documentId: DocumentId | null
    readonly installationId: InstallationId | null
    /** The maintenance contract a deadline of a contract follows (#294), so the list leads to it. */
    readonly contractId: string | null
    /** The inspection of a state a deadline follows (#1307), so the list asks for its day. */
    readonly stateDutyId: string | null
    /** The invoice of a supplier to pay (#338), so the list leads to it. */
    readonly incomingInvoiceId: string | null
  }
  readonly customer: { readonly id: CustomerId; readonly name: string } | null
  readonly siteId: SiteId | null
  readonly jobId: JobId | null
  readonly taskId: TaskId | null
}

/** A kind of deadline as the office of a business reads it, with its trade. */
export interface BusinessDeadlineKindEntry extends DeadlineKindEntry {
  readonly trade: string | null
}

/** Hands the open task of a deadline to whoever answers for it now. */
async function handTaskOn(
  tx: TenantTransaction,
  tenantId: TenantId,
  row: DeadlineRow,
): Promise<void> {
  const task = taskOfTheDay(row)
  const kind = deadlineKinds.kind(row.kind)

  if (task === null || !kind) {
    return
  }

  const setting = (await deadlineSettingsOf(tx)).get(kind.key) ?? null
  const responsible = await responsibleFor(tx, tenantId, kind, setting, row, mayAnswerDeadline)

  if (responsible !== null) {
    await tx
      .update(tasks)
      .set({ assigneeUserId: responsible })
      .where(and(eq(tasks.id, task), eq(tasks.status, 'open')))
  }
}

/**
 * The deadlines of a business as the routes of the foundation show them
 * (ADR 0010, opengewerk-haustechnik#24), with what this application adds.
 *
 * An entry of the list names the trade of its kind, what its source is, a
 * document or an installation, and the customer, site, job and task it hangs
 * on; the customer by name, read in one query for the whole list and found
 * by the search of the list on the server. The task its reminder made goes
 * with the deadline: it changes hands with a new person, is done when the
 * deadline is marked done, and opens again with it. Left done, the next pass
 * of the engine would find the task done and close the deadline again within
 * the minute.
 */
export const deadlineRules: DeadlineRules<DeadlineKind, ApplicationDeadlineColumns> = {
  table: deadlines,
  registry: deadlineKinds,
  waitsForTheDay,
  mayAnswer: mayAnswerDeadline,
  describe: async (tx, rows) => {
    const customerIds = [
      ...new Set(rows.flatMap((row) => (row.customerId === null ? [] : [row.customerId]))),
    ]
    const names =
      customerIds.length === 0
        ? []
        : await tx
            .select({ id: customers.id, name: customers.name })
            .from(customers)
            .where(inArray(customers.id, customerIds as CustomerId[]))
    const nameOf = new Map<string, string>(names.map((row) => [row.id, row.name]))

    return (row) => {
      const name = row.customerId === null ? undefined : nameOf.get(row.customerId)

      return {
        trade: deadlineKinds.kind(row.kind)?.trade ?? null,
        source: {
          label: row.sourceLabel,
          documentId: row.documentId,
          installationId: row.installationId,
          contractId: deadlineKinds.kind(row.kind)?.source.startsWith('maintenance_')
            ? row.sourceId
            : null,
          stateDutyId:
            deadlineKinds.kind(row.kind)?.source === 'state_inspection' ? row.sourceId : null,
          incomingInvoiceId:
            deadlineKinds.kind(row.kind)?.source === 'payable' ? row.sourceId : null,
        },
        customer:
          row.customerId !== null && name !== undefined ? { id: row.customerId, name } : null,
        siteId: row.siteId,
        jobId: row.jobId,
        taskId: row.taskId,
      }
    }
  },
  searchIn: (pattern) =>
    sql`exists (select 1 from ${customers} where ${customers.id} = ${deadlines.customerId} and ${customers.name} ilike ${pattern})`,
  kindFields: (kind) => ({ trade: kind.trade }),
  // A deadline of the deletion concept says what falls due to whoever may read
  // its kind and to nobody else (#846): a sickness due is a health datum, and
  // the file and the years of a person are for whoever reads the files.
  // A request for access is for whoever may give access (#318).
  hiddenFrom: (identity) => [
    ...erasureKinds
      .filter(
        (kind) => !isAllowed(identity as Pick<Identity, 'rights'>, erasureKindWords[kind].read),
      )
      .map((kind) => erasureKindWords[kind].deadline),
    ...(isAllowed(identity as Pick<Identity, 'rights'>, 'privacy.access')
      ? []
      : ['privacy.access_request']),
    // A request for deletion is for whoever records the requests (GHSA-pp52-55hm-2pv7).
    ...(isAllowed(identity as Pick<Identity, 'rights'>, 'customer.write')
      ? []
      : ['privacy.erasure_request']),
    // Whether an invoice is paid is for whoever may read payments (#327).
    ...(isAllowed(identity as Pick<Identity, 'rights'>, 'payment.read') ? [] : ['invoice.overdue']),
    // What the business owes is for whoever may read the invoices it gets (#338).
    ...(isAllowed(identity as Pick<Identity, 'rights'>, 'incoming_invoice.read')
      ? []
      : [incomingPaymentKind]),
  ],
  afterResponsible: handTaskOn,
  // The next inspection counts from the day of this one (#1307), which the
  // list asks for instead of "Erledigt"; a page from before the update is
  // told so.
  doneProblem: (row) => {
    const kind = deadlineKinds.kind(row.kind)

    return kind !== null && endsWithItsRecord(kind)
      ? 'Diese Frist ist mit dem Tag der Prüfung erledigt. Lade die Seite neu und trage ihn ein, dann wandert sie auf die nächste Prüfung.'
      : null
  },
  afterDone: async (tx, row) => {
    const task = taskOfTheDay(row)

    if (task !== null) {
      await tx
        .update(tasks)
        .set({ status: 'done' })
        .where(and(eq(tasks.id, task), eq(tasks.status, 'open')))
    }
  },
  afterReopen: async (tx, row) => {
    const task = taskOfTheDay(row)

    if (task !== null) {
      await tx
        .update(tasks)
        .set({ status: 'open' })
        .where(and(eq(tasks.id, task), eq(tasks.status, 'done')))
    }
  },
  sentences: {
    notAColleague:
      'Die Person aus responsibleUserId arbeitet nicht in diesem Betrieb oder ist gesperrt.',
  },
}
