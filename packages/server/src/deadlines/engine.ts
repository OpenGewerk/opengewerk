import {
  berlinClock,
  type CustomerId,
  type DeadlineKind,
  type DeadlineRegistry,
  endsWithItsRecord,
  erasureKindOfDeadline,
  type InstallationId,
  type IsoDate,
  type JobId,
  type MaintenanceContractId,
  sharesTasksBySite,
  type SiteId,
  taskTitleOf,
  type TenantId,
  visitDescription,
} from '@opengewerk/domain'
import {
  type Database,
  type DeadlineEngine,
  type DeadlineReport,
  type RepeatingJob,
  runDeadlineCycle as runFoundationCycle,
  runDeadlinesOf as runFoundationDeadlinesOf,
  type SourceQuery,
  everyTenant,
  startRepeating,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm'

import { contractInvoice } from '../contracts/recurring.js'
import { remindByThemselves } from '../dunning/by-itself.js'
import { assignNumber } from '../database/number-ranges.js'
import type { ApplicationDeadlineColumns } from '../database/schema/deadlines.js'
import { deadlines, jobs, maintenanceContracts, sites, tasks } from '../database/schema/index.js'
import { remindCustomer } from '../notifications/customer-reminder.js'
import { carryWithTheMonth, eraseByItself, lockErasureTarget } from '../privacy/erasure.js'
import { finishErasedAccounts } from '../privacy/staff-erasure.js'
import { compareProceduresOfTheDay, type ProcedureInstance } from '../procedures/procedures.js'
import { grantDeemedEducationLeave } from '../absences/education-leave.js'
import { forgetEarlierMarks } from '../notifications/infected-file.js'
import { notifyPush } from '../notifications/occasions.js'
import { todayInGermany } from '../today.js'
import { mayAnswer } from './may-answer.js'
import { deadlineKinds } from './registry.js'
import { deadlineSourceQueries, type DeadlineValues } from './sources.js'

export type { DeadlineReport } from '@opengewerk/platform-server'

/** A deletion is refused before its day (#1330): it waits for it, whatever lead is set for the kind. */
export const waitsForTheDay = (kind: DeadlineKind): boolean =>
  (kind.actions as readonly string[]).includes('erasure')

export type DeadlineRow = typeof deadlines.$inferSelect

/**
 * The task the reminder of a deadline made for the due day it has now. An
 * older one was for an older day and is left as it is.
 */
export function taskOfTheDay(row: DeadlineRow): DeadlineRow['taskId'] {
  return row.taskId !== null && row.remindedFor === row.dueOn ? row.taskId : null
}

/**
 * Closes the tasks the reminders of these deadlines made for their day, as
 * the rows say it: not one that is done already, and not one a deadline still
 * open shares for that day (#1166).
 */
export async function closeTasksOfTheirDay(
  tx: TenantTransaction,
  rows: readonly DeadlineRow[],
): Promise<void> {
  const done = rows.map(taskOfTheDay).filter((task) => task !== null)

  if (done.length > 0) {
    await tx
      .update(tasks)
      .set({ status: 'done' })
      .where(
        and(
          inArray(tasks.id, done),
          eq(tasks.status, 'open'),
          isNull(tasks.deletedAt),
          sql`not exists (select 1 from ${deadlines} shared
                           where shared.task_id = ${tasks.id} and shared.status = 'open'
                             and shared.reminded_for = shared.due_on)`,
        ),
      )
  }
}

/** Opens the task the reminder of a deadline made for its day again, if it is done. */
export async function openTaskOfItsDay(tx: TenantTransaction, row: DeadlineRow): Promise<void> {
  const task = taskOfTheDay(row)

  if (task !== null) {
    await tx
      .update(tasks)
      .set({ status: 'open' })
      .where(and(eq(tasks.id, task), eq(tasks.status, 'done'), isNull(tasks.deletedAt)))
  }
}

/**
 * What the action `status` does for a kind: a change of state at its source,
 * in the transaction that marks the deadline reminded. A kind that names the
 * action brings its handler; a kind without one stops the run with an error
 * rather than claim it changed something. `today` is the day in Germany the
 * run happens on, from the clock of the run (#1017).
 */
export type StatusHandler = (
  tx: TenantTransaction,
  deadline: DeadlineRow,
  today: IsoDate,
  /** The moment `today` is the day of, for an issue the handler writes. */
  now: Date,
) => Promise<void>

/**
 * The status handlers of the kinds this instance knows, by kind: the invoice
 * of a period of a maintenance contract (#295) is the first; the
 * subcontractors of phase 4 bring more.
 */
export const statusHandlers: Readonly<Record<string, StatusHandler>> = {
  'maintenance.invoice': contractInvoice,
}

/** What the engine needs, handed in so that a test can bring kinds, sources and a clock of its own. */
export interface DeadlineJob {
  readonly database: Database
  readonly registry?: DeadlineRegistry
  readonly sources?: Readonly<Record<string, SourceQuery<DeadlineValues>>>
  readonly statusHandlers?: Readonly<Record<string, StatusHandler>>
  readonly now?: () => Date
  /** What the instance says of itself, for the documentation of the procedures (#346); left out, it is not compared. */
  readonly instance?: () => Promise<ProcedureInstance>
}

/** The sentence of the engine that names a business. */
const sentences = {
  tenantFailed: (tenantId: TenantId) =>
    `Die Fristen des Betriebs ${tenantId} ließen sich nicht abgleichen.`,
}

/**
 * The engine of the foundation (ADR 0010, opengewerk-haustechnik#24) over the
 * kinds, sources and actions of this application.
 *
 * - `task`: a task for the responsible person, due on the day the deadline
 *   is, written by nobody: the transaction acts for no person, and the
 *   trigger of 0019 leaves `created_by` empty (#80). A kind whose task names
 *   the site and not the source (`{objekt}`, #303) hangs a deadline on the
 *   open task of the same kind its person already has at that site for that
 *   day, so that the appliances of a customer due together are one task;
 *   once it is done, so are all of them.
 * - `service_job`: a service job in draft at the customer and site of the
 *   source, for the office to plan. The maintenance of a contract (#294)
 *   names the contract and its day, which is the proposal on the planning
 *   board, takes the contract's name and installation and lists the
 *   services the contract includes.
 * - `status`: the handler the kind names.
 * - `customer_reminder`: a mail to the customer of the source, or a task to
 *   call them, where they may be reminded (#316, `remindCustomer`).
 *
 * And a deadline whose reminder made a task that is done is done as well:
 * whoever did the task has done what the deadline asked, and nobody should
 * have to say so twice. Not one that ends with a record at its source
 * (#1307): the task of an inspection says that somebody arranged it, and the
 * deadline waits for its day.
 */
function bound(
  job: DeadlineJob,
): DeadlineEngine<DeadlineKind, ApplicationDeadlineColumns, DeadlineValues> {
  const handlers = job.statusHandlers ?? statusHandlers
  // The deadlines `complete` may close, per pass: those `lockAheadOfWrites`
  // locked along with their customers and sites.
  const closing = new WeakMap<TenantTransaction, Set<string>>()
  // And the tasks of requests for deletion it may close: those it locked.
  const answering = new WeakMap<TenantTransaction, Set<string>>()
  const registry = job.registry ?? deadlineKinds
  const endWithRecord = registry.kinds.filter(endsWithItsRecord).map((kind) => kind.key)

  return {
    database: job.database,
    table: deadlines,
    mayAnswer,
    waitsForTheDay,
    registry,
    sources: (job.sources ?? deadlineSourceQueries) as Readonly<
      Record<DeadlineKind['source'], SourceQuery<DeadlineValues>>
    >,
    // The task a reminder made for its day, when the deadline drops out: done,
    // unless a deadline that is still open shares it for that day; and open
    // again when the deadline comes back for the same day (#1166). One that
    // moved to another day since is no longer reminded for its day, and the
    // task of the old day would otherwise stay open for good.
    afterDropped: closeTasksOfTheirDay,
    // Moved while it is open, its task is the one of a day nobody is reminded
    // of any more, and the new day brings its own (#1310). Moved back to the
    // day it was reminded for, that day brings none again: its task is open
    // again, or `complete` would take it for the work of somebody.
    afterMoved: async (tx, before, after) => {
      await closeTasksOfTheirDay(tx, [before])
      await openTaskOfItsDay(tx, after)
    },
    afterReopened: openTaskOfItsDay,
    // The customers and sites of the deadlines the pass writes and of those
    // `complete` closes, then the deadlines sharing a task with them, each in
    // the order of their ids, before the first write (#1208). The task of a
    // request for deletion `complete` closes names no customer.
    lockAheadOfWrites: async (tx, rows) => {
      // One parameter per list, however many deadlines a pass writes.
      const idsOf = (column: string) =>
        sql`${`{${[
          ...new Set(
            rows
              .map((row) => row[column])
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.toLowerCase()),
          ),
        ].join(',')}}`}::uuid[]`
      // The deadlines `complete` will close, read once, so that every lock
      // below takes the same ones and `complete` closes none it did not lock.
      // One whose task is done after this is closed by the next pass.
      const { rows: done } = await tx.execute<{ id: string }>(sql`
        select d.id from ${deadlines} d
          join ${tasks} t on t.id = d.task_id and t.tenant_id = d.tenant_id
         where t.status = 'done'
           and d.status = 'open' and d.reminded_for = d.due_on
           and not (d.kind = any(${`{${endWithRecord.join(',')}}`}::text[]))`)
      const locked = closing.get(tx) ?? new Set<string>()

      for (const { id } of done) {
        locked.add(id)
      }

      closing.set(tx, locked)

      const closed = sql`(select id, customer_id, site_id, document_id from ${deadlines}
                          where id = any(${`{${[...locked].join(',')}}`}::uuid[]))`
      // The tasks of answered requests for deletion `complete` will close,
      // read once as well, with the tasks of the deadlines the pass writes:
      // it drops a request answered meanwhile itself. One opened again after
      // this is closed by the next pass.
      const { rows: open } = await tx.execute<{ id: string }>(sql`
        select d.task_id as id from ${deadlines} d
          join ${tasks} t on t.id = d.task_id and t.tenant_id = d.tenant_id
         where d.kind = 'privacy.erasure_request' and d.status = 'dropped' and t.status = 'open'`)
      const tasksToClose = answering.get(tx) ?? new Set<string>()

      for (const id of [
        ...open.map((row) => row.id),
        ...rows.map((row) => row['taskId']).filter((id): id is string => typeof id === 'string'),
      ]) {
        tasksToClose.add(id.toLowerCase())
      }

      answering.set(tx, tasksToClose)

      await tx.execute(sql`
        select id from customers
         where id = any(${idsOf('customerId')})
            -- The customer of a deadline that hangs on a document alone, as
            -- an overdue invoice does: a deletion of him reaches it by it.
            or id in (select customer_id from documents where id = any(${idsOf('documentId')}))
            or id in (select customer_id from ${closed} as c)
            or id in (select customer_id from documents
                       where id in (select document_id from ${closed} as c))
         order by id
           for key share`)
      await tx.execute(sql`
        select id from sites
         where id = any(${idsOf('siteId')})
            or id in (select site_id from ${closed} as c)
         order by id
           for key share`)
      // The deadlines it writes and those `complete` closes, which a person
      // changes the other way round, the row first and the write locks after
      // it; and those that share a task with one it drops: whether one of
      // them is open decides whether the task is done (`afterDropped`), and
      // one opened again meanwhile must not find the task closed under it.
      // For update and not for share, so that a second pass, were there ever
      // two at once, waits here instead of meeting this one on the update.
      await tx.execute(sql`
        select id from ${deadlines}
         where id = any(${idsOf('id')})
            or task_id = any(${idsOf('taskId')})
            or id in (select id from ${closed} as c)
         order by id
           for no key update`)
      // Then the tasks of their day, which `afterDropped`, `afterMoved` and
      // `afterReopened` close and open, and those of requests for deletion `complete` closes:
      // a device or a person writes a task the same way round.
      await tx.execute(sql`
        select id from ${tasks}
         where id = any(${`{${[...tasksToClose].join(',')}}`}::uuid[])
         order by id
           for no key update`)
    },
    lockAhead: async ({ tx, kind, deadline }) => {
      // An automatic deletion locks what it deletes for update: first, as a
      // deletion by hand does, and before the share locks below.
      const erasureKind = (kind.actions as readonly string[]).includes('erasure')
        ? erasureKindOfDeadline(kind.key)
        : null

      if (erasureKind !== null) {
        await lockErasureTarget(tx, erasureKind, deadline.sourceId)
      }

      // The customer and the site a task, a service job, a mail or a document
      // of the actions keys onto. A deadline of a job or a document carries
      // its customer, so this is also the customer whose deletion labels it.
      if (deadline.customerId !== null) {
        await tx.execute(
          sql`select id from customers where id = ${deadline.customerId}::uuid for key share`,
        )
      }

      if (deadline.siteId !== null) {
        await tx.execute(
          sql`select id from sites where id = ${deadline.siteId}::uuid for key share`,
        )
      }
    },
    actions: {
      task: async ({ tx, tenantId, kind, deadline, responsible }) => {
        if (responsible === null) {
          return
        }

        const [site] =
          deadline.siteId === null
            ? []
            : await tx
                .select({ designation: sites.designation })
                .from(sites)
                .where(eq(sites.id, deadline.siteId as SiteId))
        const title = taskTitleOf(kind, deadline.sourceLabel, site?.designation ?? null)

        if (sharesTasksBySite(kind) && deadline.siteId !== null) {
          const [shared] = await tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.title, title),
                eq(tasks.notes, kind.title),
                eq(tasks.assigneeUserId, responsible),
                eq(tasks.siteId, deadline.siteId as SiteId),
                eq(tasks.dueOn, deadline.dueOn),
                ne(tasks.status, 'done'),
                isNull(tasks.createdBy),
                isNull(tasks.deletedAt),
              ),
            )
            .limit(1)

          if (shared) {
            await tx
              .update(deadlines)
              .set({ taskId: shared.id })
              .where(eq(deadlines.id, deadline.id))

            return
          }
        }

        const [task] = await tx
          .insert(tasks)
          .values({
            tenantId,
            title,
            notes: kind.title,
            dueOn: deadline.dueOn,
            assigneeUserId: responsible,
            customerId: deadline.customerId as CustomerId | null,
            siteId: deadline.siteId as SiteId | null,
            jobId: deadline.jobId as JobId | null,
          })
          .returning({ id: tasks.id })

        if (task) {
          await tx.update(deadlines).set({ taskId: task.id }).where(eq(deadlines.id, deadline.id))
        }
      },
      service_job: async ({ tx, tenantId, kind, deadline, now }) => {
        if (deadline.customerId === null) {
          return
        }

        const [contract] =
          kind.source === 'maintenance_visit'
            ? await tx
                .select({
                  id: maintenanceContracts.id,
                  number: maintenanceContracts.number,
                  designation: maintenanceContracts.designation,
                  services: maintenanceContracts.services,
                })
                .from(maintenanceContracts)
                .where(
                  eq(maintenanceContracts.id, String(deadline.sourceId) as MaintenanceContractId),
                )
            : []

        await tx.insert(jobs).values({
          tenantId,
          customerId: deadline.customerId as CustomerId,
          siteId: deadline.siteId as SiteId | null,
          kind: 'service',
          designation: contract?.designation ?? `${kind.title}: ${deadline.sourceLabel}`,
          number: await assignNumber(tx, tenantId, 'job', now),
          ...(contract
            ? {
                installationId: deadline.installationId as InstallationId | null,
                description: visitDescription(contract, deadline.dueOn as IsoDate),
                maintenanceContractId: contract.id,
                maintenanceDueOn: deadline.dueOn,
              }
            : {}),
        })
      },
      status: async ({ tx, kind, deadline }) => {
        const handler = handlers[kind.key]

        if (!handler) {
          throw new Error(`The deadline kind ${kind.key} changes a status and has no handler`)
        }

        // The day the handler runs on, not the one the pass of the business
        // began on: a pass that began before midnight would date a recurring
        // invoice it makes after midnight the day before (#1017).
        const now = job.now ? job.now() : new Date()

        await handler(tx, deadline, berlinClock(now).day, now)
      },
      customer_reminder: async ({ tx, tenantId, kind, deadline, responsible, now }) => {
        await remindCustomer(tx, { tenantId, kind, deadline, responsible, now })
      },
      erasure: async ({ tx, tenantId, kind, deadline, now }) => {
        const erasureKind = erasureKindOfDeadline(kind.key)

        if (erasureKind === null) {
          throw new Error(`The deadline kind ${kind.key} deletes and is no kind of erasure`)
        }

        await eraseByItself(tx, {
          tenantId,
          kind: erasureKind,
          sourceId: deadline.sourceId,
          today: berlinClock(now).day,
        })
      },
    },
    complete: async (tx, now) => {
      const locked = [...(closing.get(tx) ?? [])]
      const lockedTasks = [...(answering.get(tx) ?? [])]

      closing.delete(tx)
      answering.delete(tx)
      // The task its reminder made is done: so is the deadline, by whoever did
      // it. Only one `lockAheadOfWrites` locked with its customer and site
      // (#1208); the next pass closes the others. A task somebody deleted, also
      // while the pass waited for those locks, says nothing about the work.
      await tx.execute(sql`
        update ${deadlines}
           set status = 'done', closed_at = ${now}, closed_by = done_task.updated_by, updated_at = ${now}
          from ${tasks} as done_task
         where done_task.id = ${deadlines.taskId}
           and done_task.tenant_id = ${deadlines.tenantId}
           and done_task.status = 'done'
           and done_task.deleted_at is null
           and ${deadlines.status} = 'open'
           and ${deadlines.remindedFor} = ${deadlines.dueOn}
           and ${deadlines.id} = any(${`{${locked.join(',')}}`}::uuid[])
      `)
      // A request for deletion answered: its task is done with it, also one
      // made in the pass the answer came in or left open before an update.
      // Its deadline drops with the answer, and only that says it is
      // answered: one ticked off as done leaves a task opened again open.
      // The task hangs on no customer whose deletion or restriction would
      // take it along (GHSA-pp52-55hm-2pv7).
      await tx.execute(sql`
        update ${tasks}
           set status = 'done'
          from ${deadlines} as answered
         where answered.task_id = ${tasks.id}
           and answered.tenant_id = ${tasks.tenantId}
           and answered.kind = 'privacy.erasure_request'
           and answered.status = 'dropped'
           and ${tasks.status} = 'open'
           and ${tasks.id} = any(${`{${lockedTasks.join(',')}}`}::uuid[])
      `)
      // A task of a request for deletion on a customer, made by the version
      // before 0169 while the update ran, loses him here, logged, so that a
      // device that held it lets it go (GHSA-pp52-55hm-2pv7).
      await tx.execute(sql`
        update ${tasks}
           set customer_id = null
          from ${deadlines} as asked
         where asked.task_id = ${tasks.id}
           and asked.tenant_id = ${tasks.tenantId}
           and asked.kind = 'privacy.erasure_request'
           and ${tasks.customerId} is not null
      `)
      // So does such a deadline, also one that dropped with the answer
      // before a pass of this version took its values over.
      await tx.execute(sql`
        update ${deadlines}
           set customer_id = null
         where ${deadlines.kind} = 'privacy.erasure_request'
           and ${deadlines.customerId} is not null
      `)
    },
    sentences,
    ...(job.now ? { now: job.now } : {}),
  }
}

/**
 * One pass over one business: first the sources, then what has come within
 * its lead. How a pass goes is the foundation's, `runDeadlinesOf` there.
 */
export async function runDeadlinesOf(
  job: DeadlineJob,
  tenantId: TenantId,
  now: Date,
): Promise<DeadlineReport> {
  await carryWithTheMonth(job.database, tenantId, now)

  const report = await runFoundationDeadlinesOf(bound(job), tenantId, now)

  await finishErasedAccounts(job.database, tenantId)
  await remindByThemselves(job.database, tenantId, now)

  return report
}

/**
 * One pass over every business. A business whose pass fails does not stop
 * the others, and how each pass ended is written down for the office.
 *
 * After the passes and outside their transactions, the accounts behind the
 * files the deletion concept took by itself (#846): the foundation opens
 * transactions of its own for an account. A business whose step fails does
 * not stop the others, and the next cycle tries it again.
 */
export async function runDeadlineCycle(job: DeadlineJob): Promise<DeadlineReport> {
  // The time accounts are summed up to the new month (#1329) before anything
  // is deleted by itself: a deletion would otherwise do so where the server did
  // not run at the turn of the month, and the change log would say with what.
  for (const tenantId of await everyTenant(job.database)) {
    try {
      await carryWithTheMonth(job.database, tenantId, job.now ? job.now() : new Date())
    } catch (error) {
      console.error(
        `Die Zeitkonten des Betriebs ${tenantId} sind nicht bis zum neuen Monat festgehalten.`,
        error,
      )
    }
  }

  const report = await runFoundationCycle(bound(job))

  for (const tenantId of await everyTenant(job.database)) {
    try {
      await finishErasedAccounts(job.database, tenantId)
    } catch (error) {
      console.error(
        `Die Konten gelöschter Akten des Betriebs ${tenantId} sind nicht bereinigt.`,
        error,
      )
    }

    // The marks of the days before that somebody was told of a refused file by push (#1299).
    try {
      await forgetEarlierMarks(
        job.database,
        tenantId,
        todayInGermany(job.now ? job.now() : new Date()),
      )
    } catch (error) {
      console.error(
        `Die Marken abgewiesener Dateien des Betriebs ${tenantId} sind nicht bereinigt.`,
        error,
      )
    }

    // Leave for further education that counts as granted by law, since the
    // office did not turn it down in time (#1294), and the message of it to
    // whoever asked, as if the office had approved it.
    try {
      const now = job.now ? job.now() : new Date()

      for (const absenceId of await grantDeemedEducationLeave(job.database, tenantId, now)) {
        try {
          await notifyPush(
            job.database,
            tenantId,
            { kind: 'leave_decision', absenceId, decision: 'approved' },
            { now },
          )
        } catch (error) {
          console.error(
            `Die Nachricht zum bewilligten Bildungsurlaub ${absenceId} des Betriebs ${tenantId} fehlt.`,
            error,
          )
        }
      }
    } catch (error) {
      console.error(
        `Der Bildungsurlaub des Betriebs ${tenantId} ist nicht als bewilligt eingetragen.`,
        error,
      )
    }

    // The customers dunned by themselves (#328), with the moment of the pass.
    try {
      await remindByThemselves(job.database, tenantId, job.now ? job.now() : new Date())
    } catch (error) {
      console.error(
        `Die automatischen Mahnungen des Betriebs ${tenantId} sind nicht geschrieben.`,
        error,
      )
    }

    if (job.instance !== undefined) {
      try {
        await compareProceduresOfTheDay(
          job.database,
          tenantId,
          job.instance,
          job.now ? job.now() : new Date(),
        )
      } catch (error) {
        console.error(
          `Die Verfahrensdokumentation des Betriebs ${tenantId} ist nicht abgeglichen.`,
          error,
        )
      }
    }
  }

  return report
}

/** Runs the engine every minute, one pass after the other and never two at once. */
export function startDeadlineWorker(
  // Left out here, no business would get a new version of its documentation, and nobody would be told.
  job: DeadlineJob & Required<Pick<DeadlineJob, 'instance'>>,
  intervalMs = 60_000,
): RepeatingJob {
  return startRepeating({
    run: () => runDeadlineCycle(job),
    intervalMs,
    firstAfterMs: 10_000,
    failure: 'Der Abgleich der Fristen ist gescheitert.',
  })
}
