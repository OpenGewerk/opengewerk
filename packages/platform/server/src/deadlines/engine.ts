import {
  addInterval,
  berlinClock,
  type DeadlineKind,
  type DeadlineRegistry,
  type DeadlineSetting,
  intervalOf,
  type IsoDate,
  leadOf,
  morningMinute,
  reminderAction,
  remindOn,
  type TenantId,
} from '@opengewerk/platform-domain'
import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm'

import type { Actor, Database, TenantTransaction } from '../database/database.js'
import { everyTenant } from '../database/every-tenant.js'
import type {
  DeadlineRow,
  DeadlinesTable,
  OwnDeadlineColumns,
} from '../database/schema/deadlines.js'
import { type RepeatingJob, startRepeating } from '../start/repeat.js'
import { type MayAnswer, responsibleFor } from './responsible.js'
import { recordDeadlinePass } from './runs.js'
import { deadlineSettingsOf } from './settings.js'

/**
 * The most reminders one pass makes for one tenant; the others wait for the
 * next pass, a minute later, the earliest due first. A pass goes over every
 * tenant one after the other, and a change of an interval makes every open
 * deadline of a kind due at once, each with a transaction and what its
 * actions write: without a bound one tenant held up the reminders of all
 * the others for as long as that took.
 */
export const mostRemindersPerPass = 100

/**
 * Where the last pass of a tenant stopped at the bound, by the engine that
 * ran it: the place of the last deadline it tried, in the order the pass
 * reads them. The next pass goes on after it and comes round to the start
 * again, so that deadlines whose reminder fails every time, and which stay
 * due and first, do not keep the ones after them waiting for ever
 * (opengewerk-haustechnik#31). Kept in the process, which runs the passes.
 */
const stoppedAt = new WeakMap<object, Map<TenantId, string>>()

/** The place of a deadline in the order of a pass: due day, then id. */
function placeOf(deadline: KeptDeadline): string {
  return `${String(deadline.dueOn)}|${deadline.id}`
}

/**
 * A deadline as its source asks for it right now: what the engine compares
 * with the deadline it keeps, to write it, move it or let it drop.
 */
export interface ExpectedDeadline<Values extends object = Record<never, never>> {
  /** The record the deadline follows, one deadline per kind and source. */
  readonly sourceId: string
  /** What the source is called in the list and in what the deadline makes. */
  readonly sourceLabel: string
  /** The day of the source the due day is counted from. */
  readonly anchorOn: IsoDate
  /** The due day, where the source names it; null where the interval of the kind counts. */
  readonly namedDueOn: IsoDate | null
  /** The person the source names, for a kind whose responsible is `source`. */
  readonly naturalUserId: string | null
  /**
   * What else the deadline hangs on, in the columns of the application's own:
   * written with the deadline and followed like everything else it takes from
   * its source.
   */
  readonly values: Values
}

/**
 * The question one source asks the data of a tenant. With `only`, the engine
 * wants to know of one source alone (opengewerk#1310): a query that goes over
 * much to answer may narrow itself to it, any other answers as always.
 */
export type SourceQuery<Values extends object = Record<never, never>> = (
  tx: TenantTransaction,
  only?: string,
) => Promise<readonly ExpectedDeadline<Values>[]>

/** A deadline as the engine reads it, with the columns of the application beside its own. */
export type KeptDeadline = DeadlineRow & Readonly<Record<string, unknown>>

/** What an action of the application is given, in the transaction that marks the deadline reminded. */
export interface DeadlineActionContext<Kind extends DeadlineKind, Row = KeptDeadline> {
  readonly tx: TenantTransaction
  readonly tenantId: TenantId
  readonly kind: Kind
  readonly setting: DeadlineSetting | null
  /** The deadline, marked reminded for its due day, with the columns of the application. */
  readonly deadline: Row
  /** Who answers for it now, null only in a tenant where nobody can. */
  readonly responsible: string | null
  readonly now: Date
}

/**
 * What an action of the application does, once per due day. If it fails, the
 * whole of it rolls back, the mark included, and the next run tries again.
 */
export type DeadlineActionHandler<Kind extends DeadlineKind, Row = KeptDeadline> = (
  context: DeadlineActionContext<Kind, Row>,
) => Promise<void>

/** What the application is given to lock before a deadline is claimed (`lockAhead`). */
export interface DeadlineLockContext<Kind extends DeadlineKind, Row = KeptDeadline> {
  readonly tx: TenantTransaction
  readonly tenantId: TenantId
  readonly kind: Kind
  /** The deadline as the pass read it, not yet claimed. */
  readonly deadline: Row
}

/** The actions of a kind that the application carries out: every one but the reminder. */
export type ApplicationDeadlineActions<Kind extends DeadlineKind> = Exclude<
  Kind['actions'][number],
  typeof reminderAction
>

/** What the engine is told by an application, and what a test brings of its own. */
export interface DeadlineEngine<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns = Record<never, never>,
  Values extends object = Record<never, never>,
> {
  readonly database: Database
  /** The deadlines of the application, made by `deadlinesSchema` with its columns. */
  readonly table: DeadlinesTable<Own>
  readonly registry: DeadlineRegistry<Kind>
  /** Every source a kind may name, by that name. */
  readonly sources: Readonly<Record<Kind['source'], SourceQuery<Values>>>
  /**
   * Locks, before a deadline is claimed, the rows its actions key onto or
   * lock for update, in the transaction of the claim. The claim marks the
   * deadline, and with that first logged change it takes the write locks of
   * the tenant. A transaction that locks one of those rows for update before
   * its first logged change, as a deletion locks what it deletes, would then
   * wait for the pass while the pass waits for the row, as soon as an action
   * keys onto it (opengewerk#1174). Locked first, the row comes before the
   * write locks here as it does there.
   */
  readonly lockAhead?: (
    context: DeadlineLockContext<Kind, DeadlinesTable<Own>['$inferSelect']>,
  ) => Promise<void>
  /**
   * Locks, before the pass that follows the sources writes its first row, what
   * those writes and `complete` key onto or close, in its transaction. The
   * first write takes the write locks of the tenant; a transaction that locks
   * one of these rows for update before its first logged change, as a
   * deletion locks what it deletes, would then wait for the pass while the
   * pass waits for the row (opengewerk#1208). Given the deadlines the pass
   * writes, as they are and as they will be, and called also when there are
   * none, since `complete` may still close some.
   */
  readonly lockAheadOfWrites?: (
    tx: TenantTransaction,
    rows: readonly Readonly<Record<string, unknown>>[],
  ) => Promise<void>
  /**
   * What follows when a pass drops open deadlines because their sources ask
   * for them no more, in its transaction, with the rows it dropped:
   * the task a reminder made for one is still open, and nobody need see to a
   * thing that is settled (opengewerk#1166).
   */
  readonly afterDropped?: (
    tx: TenantTransaction,
    rows: readonly DeadlinesTable<Own>['$inferSelect'][],
  ) => Promise<void>
  /**
   * What follows when a pass moves an open deadline to another day, in its
   * transaction, with the row as it was and as it is now: the task a reminder
   * made is the one of the old day, and nothing reminds of that day any more
   * (opengewerk#1310). Back on a day it was reminded for, it is not reminded
   * again, and whatever ended with the move has to be there again. The row as
   * it was is sure only where `lockAheadOfWrites` holds it: without, a pass
   * reminding of it at the same moment may have changed it.
   */
  readonly afterMoved?: (
    tx: TenantTransaction,
    before: DeadlinesTable<Own>['$inferSelect'],
    after: DeadlinesTable<Own>['$inferSelect'],
  ) => Promise<void>
  /**
   * What follows when a pass opens a deadline again, dropped or done before,
   * in its transaction, with the row as it is now.
   */
  readonly afterReopened?: (
    tx: TenantTransaction,
    row: DeadlinesTable<Own>['$inferSelect'],
  ) => Promise<void>
  /** What each action does, by its name; the reminder is written by the notifications. */
  readonly actions: Readonly<
    Record<
      ApplicationDeadlineActions<Kind>,
      DeadlineActionHandler<Kind, DeadlinesTable<Own>['$inferSelect']>
    >
  >
  /**
   * What follows from the rest of the application once the sources are in:
   * a deadline whose task somebody did is done, for one. Run at the end of the
   * pass that follows the sources, in its transaction.
   */
  readonly complete?: (tx: TenantTransaction, now: Date) => Promise<void>
  /** The sentence the log says when the deadlines of one tenant could not be gone through. */
  readonly sentences: { readonly tenantFailed: (tenantId: TenantId) => string }
  /**
   * The way into a transaction of one tenant for a pass, `database.forTenant`
   * unless the application gives another. A pass runs for nobody in
   * particular, so an application whose tables keep more apart than the
   * tenant, its areas for one, opens what the pass may see here; the routes
   * of the deadlines stay on the transaction of the person who asked.
   */
  readonly inTenant?: <Result>(
    actor: Actor,
    work: (tx: TenantTransaction) => Promise<Result>,
  ) => Promise<Result>
  readonly now?: () => Date
  /**
   * Whether a kind waits for its day whatever lead is set (#1330): one whose
   * action cannot be done early, as a deletion that is refused before it is
   * due. A lead brought it forward, and the claim of the deadline was spent
   * on nothing, or the pass failed every minute until the day.
   */
  readonly waitsForTheDay?: (kind: Kind) => boolean
  /** `mostRemindersPerPass`, unless a test asks for fewer. */
  readonly mostRemindersPerPass?: number
  /** Where a failure is said; the log, unless a test listens. */
  readonly complain?: (line: string, error: unknown) => void
  /**
   * Who of the people that come into question may be reminded of a deadline,
   * where the application keeps its deadlines in places not everybody sees
   * (opengewerk-haustechnik#473). Without it, everybody who works here may.
   */
  readonly mayAnswer?: MayAnswer<DeadlinesTable<Own>['$inferSelect']>
}

/** What one pass did, for the tests and for nothing else. */
export interface DeadlineReport {
  readonly created: number
  readonly moved: number
  readonly dropped: number
  readonly reopened: number
  readonly reminded: number
}

/** The due day a source asks for: the day it names, or its anchor and the interval of the kind. */
function dueOf(
  kind: DeadlineKind,
  setting: DeadlineSetting | null,
  expected: ExpectedDeadline<object>,
): IsoDate {
  return (
    expected.namedDueOn ?? addInterval(expected.anchorOn, intervalOf(kind, setting) ?? { days: 0 })
  )
}

/** The values a deadline takes over from its source on every pass. */
function fromSource(expected: ExpectedDeadline<object>, dueOn: IsoDate): Record<string, unknown> {
  return {
    ...expected.values,
    sourceLabel: expected.sourceLabel,
    anchorOn: expected.anchorOn,
    dueOn,
    naturalUserId: expected.naturalUserId,
  }
}

function differs(current: KeptDeadline, next: Record<string, unknown>): boolean {
  return Object.entries(next).some(([field, value]) => current[field] !== value)
}

/** The sources changed while the pass locked what it planned to write. */
class PlanChanged extends Error {
  constructor() {
    super('The sources of the deadlines kept changing while the pass locked them')
  }
}

/** How often a pass starts over when its sources changed under its locks. */
const plansPerPass = 3

/**
 * The rows a plan touches as one text, in no order: the sources and the
 * deadlines come without one, and the same rows in another order are the
 * same plan.
 */
function rowsKey(rows: readonly Record<string, unknown>[]): string {
  return JSON.stringify(rows.map((row) => JSON.stringify(row)).sort())
}

/**
 * Brings the deadlines of one tenant in line with their sources.
 *
 * A source that asks for a deadline nobody keeps gets one. An open deadline
 * follows its source: a new day, a new name, another record it hangs on. One
 * whose source asks no more drops out, and comes back when the source asks
 * again. One a person has marked done stays done, unless its source starts
 * over from a new day; the tenant changing the interval of the kind moves only
 * the open ones, since a done deadline was done for its day.
 */
export async function reconcileDeadlines<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns,
  Values extends object,
>(
  engine: DeadlineEngine<Kind, Own, Values>,
  tx: TenantTransaction,
  tenantId: TenantId,
  now: Date,
): Promise<Omit<DeadlineReport, 'reminded'>> {
  // The columns every table of deadlines has; the application's own come
  // with the values of its sources.
  const table = engine.table as unknown as DeadlinesTable

  // What the pass will write, planned first and written after the locks
  // (`lockAheadOfWrites`), the rows it writes about and what it will report.
  const plan = async () => {
    const report = { created: 0, moved: 0, dropped: 0, reopened: 0 }
    const settings = await deadlineSettingsOf(tx)
    const kept = (await tx.select().from(table)) as KeptDeadline[]
    const writes: (() => Promise<void>)[] = []
    const touched: Record<string, unknown>[] = []

    for (const kind of engine.registry.kinds) {
      const query = engine.sources[kind.source as Kind['source']] as SourceQuery<Values> | undefined

      if (!query) {
        throw new Error(`No source ${kind.source} for the deadline kind ${kind.key}`)
      }

      const setting = settings.get(kind.key) ?? null
      const bySource = new Map(
        kept.filter((row) => row.kind === kind.key).map((row) => [row.sourceId as string, row]),
      )

      for (const expected of await query(tx)) {
        const next = fromSource(expected, dueOf(kind, setting, expected))
        const current = bySource.get(expected.sourceId)
        bySource.delete(expected.sourceId)

        if (!current) {
          touched.push(next)
          writes.push(async () => {
            await tx.insert(table).values({
              ...next,
              tenantId,
              kind: kind.key,
              sourceId: expected.sourceId,
            } as DeadlinesTable['$inferInsert'])
          })
          report.created += 1

          continue
        }

        const reopen =
          current.status === 'dropped' ||
          (current.status === 'done' && current.anchorOn !== next['anchorOn'])

        if (reopen) {
          touched.push(current, next)
          writes.push(async () => {
            const [reopened] = (await tx
              .update(table)
              .set({ ...next, status: 'open', closedAt: null, closedBy: null, updatedAt: now })
              .where(eq(table.id, current.id))
              .returning()) as KeptDeadline[]

            if (reopened) {
              await (
                engine.afterReopened as
                  ((tx: TenantTransaction, row: KeptDeadline) => Promise<void>) | undefined
              )?.(tx, reopened)
            }
          })
          report.reopened += 1
        } else if (current.status === 'open' && differs(current, next)) {
          touched.push(current, next)
          writes.push(async () => {
            const [moved] = (await tx
              .update(table)
              .set({ ...next, updatedAt: now })
              .where(eq(table.id, current.id))
              .returning()) as KeptDeadline[]

            if (moved && current.dueOn !== moved.dueOn) {
              await (
                engine.afterMoved as
                  | ((
                      tx: TenantTransaction,
                      before: KeptDeadline,
                      after: KeptDeadline,
                    ) => Promise<void>)
                  | undefined
              )?.(tx, current, moved)
            }
          })
          report.moved += 1
        }
      }

      const gone = [...bySource.values()].filter((row) => row.status === 'open')

      if (gone.length > 0) {
        touched.push(...gone)
        writes.push(async () => {
          // Only what is still open: one somebody marked done since it was read
          // stays done.
          const dropped = (await tx
            .update(table)
            .set({ status: 'dropped', closedAt: now, closedBy: null, updatedAt: now })
            .where(
              and(
                inArray(
                  table.id,
                  gone.map((row) => row.id),
                ),
                eq(table.status, 'open'),
              ),
            )
            .returning()) as KeptDeadline[]

          await (
            engine.afterDropped as
              ((tx: TenantTransaction, rows: readonly KeptDeadline[]) => Promise<void>) | undefined
          )?.(tx, dropped)
          report.dropped += dropped.length
        })
      }
    }

    return { report, writes, touched }
  }

  // The rows come before the write locks of the tenant, as a deletion takes
  // them (opengewerk#1208): the first write takes those locks, and a key that
  // a later write checks, or a row `complete` closes, would otherwise wait for
  // a deletion that waits for the pass.
  const lockAhead = engine.lockAheadOfWrites as
    ((tx: TenantTransaction, rows: readonly Record<string, unknown>[]) => Promise<void>) | undefined
  let planned = await plan()

  await lockAhead?.(tx, planned.touched)

  // The pass may have waited for those locks while a deletion emptied a
  // source or a deadline: what it writes is planned again under them, so that
  // it writes nothing it read before a wait. A plan that names other rows
  // would want other locks, and to take them now, under the tasks it holds,
  // would lock out of order again: the transaction starts over instead
  // (`runDeadlinesOf`).
  if (lockAhead && planned.touched.length > 0) {
    const again = await plan()

    if (rowsKey(again.touched) !== rowsKey(planned.touched)) {
      throw new PlanChanged()
    }

    planned = again
  }

  const { report } = planned

  for (const write of planned.writes) {
    await write()
  }

  await engine.complete?.(tx, now)

  return report
}

/**
 * Carries out the actions of one deadline whose lead has come, once.
 *
 * The update that marks it reminded for its due day is the claim: of two runs
 * at the same moment one gets the row back and the other nothing, and the one
 * that gets it does the rest in the same transaction. If any action fails,
 * the whole of it rolls back, the mark included, and the next run tries again.
 *
 * The reminder is no action here. The jobs that send, one for mail and one
 * for push, each know whether they have a way to the person; they find the
 * deadline by its mark.
 */
async function remindOne<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns,
  Values extends object,
>(
  engine: DeadlineEngine<Kind, Own, Values>,
  tx: TenantTransaction,
  tenantId: TenantId,
  kind: Kind,
  setting: DeadlineSetting | null,
  deadline: KeptDeadline,
  now: Date,
): Promise<boolean> {
  const table = engine.table as unknown as DeadlinesTable

  await (
    engine.lockAhead as
      ((context: DeadlineLockContext<Kind, KeptDeadline>) => Promise<void>) | undefined
  )?.({ tx, tenantId, kind, deadline })

  // Asked once more, under those locks (opengewerk#1310): the pass read the
  // sources in a transaction before this one, and a source gone or moved
  // since is nothing to remind of. The next pass lets the deadline drop or
  // moves it.
  const query = engine.sources[kind.source as Kind['source']] as SourceQuery<Values> | undefined
  const asked = (await query?.(tx, deadline.sourceId))?.find(
    (expected) => expected.sourceId === deadline.sourceId,
  )

  if (asked === undefined || dueOf(kind, setting, asked) !== deadline.dueOn) {
    return false
  }

  const [claimed] = (await tx
    .update(table)
    .set({ remindedFor: deadline.dueOn, remindedAt: now, updatedAt: now })
    .where(
      and(
        eq(table.id, deadline.id),
        eq(table.status, 'open'),
        eq(table.dueOn, deadline.dueOn),
        or(isNull(table.remindedFor), ne(table.remindedFor, deadline.dueOn)),
      ),
    )
    .returning()) as KeptDeadline[]

  if (!claimed) {
    return false
  }

  const responsible = await responsibleFor(
    tx,
    tenantId,
    kind,
    setting,
    claimed,
    engine.mayAnswer as MayAnswer<KeptDeadline> | undefined,
  )

  for (const action of kind.actions) {
    if (action === reminderAction) {
      continue
    }

    // The row is the application's own, with its columns; read back from the
    // table it handed in, so the conversion only says what the row is.
    const handler = engine.actions[action as ApplicationDeadlineActions<Kind>] as unknown as
      DeadlineActionHandler<Kind, KeptDeadline> | undefined

    if (!handler) {
      throw new Error(
        `The deadline kind ${kind.key} names the action ${action}, which has no handler`,
      )
    }

    await handler({ tx, tenantId, kind, setting, deadline: claimed, responsible, now })
  }

  return true
}

/**
 * One pass over one tenant: first the sources, then what has come within its
 * lead. The first transaction writes the deadlines, then each reminder gets a
 * transaction of its own, so that one that fails does not hold up the others;
 * the pass fails all the same, with what went wrong, once the others are made.
 *
 * Deadlines follow their sources at any hour, but a reminder waits for the
 * morning of its day (`morningMinute`): whatever it makes is then under
 * nothing that came after it when the day starts.
 */
export async function runDeadlinesOf<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns,
  Values extends object,
>(
  engine: DeadlineEngine<Kind, Own, Values>,
  tenantId: TenantId,
  now: Date,
): Promise<DeadlineReport> {
  const table = engine.table as unknown as DeadlinesTable
  const actor = { tenantId, reason: 'deadline' }
  const inTenant =
    engine.inTenant ??
    (<Result>(who: Actor, work: (tx: TenantTransaction) => Promise<Result>) =>
      engine.database.forTenant(who, work))
  const { day: today, minute } = berlinClock(now)

  // A pass whose sources changed while it locked starts over in a new
  // transaction; sources that keep changing fail it, and the next pass tries
  // again.
  const reconciled = async (attempt: number): Promise<Omit<DeadlineReport, 'reminded'>> => {
    try {
      return await inTenant(actor, (tx) => reconcileDeadlines(engine, tx, tenantId, now))
    } catch (error) {
      if (error instanceof PlanChanged && attempt + 1 < plansPerPass) {
        return reconciled(attempt + 1)
      }

      throw error
    }
  }
  const found = await reconciled(0)

  if (minute < morningMinute) {
    return { ...found, reminded: 0 }
  }

  const { due, settings } = await inTenant(actor, async (tx) => ({
    due: (await tx
      .select()
      .from(table)
      .where(
        and(
          eq(table.status, 'open'),
          or(isNull(table.remindedFor), ne(table.remindedFor, table.dueOn)),
        ),
      )
      .orderBy(asc(table.dueOn), asc(table.id))) as KeptDeadline[],
    settings: await deadlineSettingsOf(tx),
  }))

  const most = engine.mostRemindersPerPass ?? mostRemindersPerPass
  const stops = stoppedAt.get(engine) ?? new Map<TenantId, string>()
  const after = stops.get(tenantId)
  const from = after === undefined ? 0 : due.findIndex((deadline) => placeOf(deadline) > after)
  const turn = from <= 0 ? due : [...due.slice(from), ...due.slice(0, from)]
  let tried = 0
  let last: string | undefined
  let reminded = 0
  const failures: unknown[] = []

  stoppedAt.set(engine, stops)
  stops.delete(tenantId)

  for (const deadline of turn) {
    const kind = engine.registry.kind(deadline.kind)

    // A kind the instance no longer knows, because a package was taken out,
    // reminds of nothing; its deadlines stay as they are.
    if (!kind) {
      continue
    }

    const setting = settings.get(kind.key) ?? null

    const lead =
      engine.waitsForTheDay?.(kind) === true ? 0 : leadOf(kind, setting, deadline.leadDays)

    if (remindOn(deadline.dueOn as IsoDate, lead) > today) {
      continue
    }

    // The rest in the next pass, failed ones counted: a reminder that fails
    // costs its transaction as well. The next pass goes on after the last
    // one tried.
    if (tried === most) {
      if (last !== undefined) {
        stops.set(tenantId, last)
      }

      break
    }

    tried += 1
    last = placeOf(deadline)

    try {
      const done = await inTenant(actor, (tx) =>
        remindOne(engine, tx, tenantId, kind, setting, deadline, now),
      )

      if (done) {
        reminded += 1
      }
    } catch (error) {
      // Until opengewerk-haustechnik#31 the first failure ended the pass, and
      // since a failed reminder stays due, the same one stopped the same
      // others every minute for as long as its cause lasted.
      failures.push(error)
    }
  }

  // The others have been made; the pass still counts as failed, so that it is
  // seen where people work and in the log, and the next one tries again.
  if (failures.length === 1) {
    throw failures[0]
  }

  if (failures.length > 1) {
    throw new AggregateError(failures, `${String(failures.length)} Erinnerungen sind gescheitert.`)
  }

  return { ...found, reminded }
}

/**
 * One pass over every tenant. A tenant whose pass fails does not stop the
 * others; what went wrong goes to the log, and the next pass tries again,
 * because nothing was lost: a reminder that did not happen is still due.
 *
 * How each pass ended is written down for the tenant (`deadline_runs`), so
 * that a pass that failed, or none at all, is seen where people work.
 */
export async function runDeadlineCycle<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns,
  Values extends object,
>(engine: DeadlineEngine<Kind, Own, Values>): Promise<DeadlineReport> {
  const clock = engine.now ?? (() => new Date())
  const complain = engine.complain ?? console.error
  const total = { created: 0, moved: 0, dropped: 0, reopened: 0, reminded: 0 }

  for (const tenantId of await everyTenant(engine.database)) {
    try {
      const report = await runDeadlinesOf(engine, tenantId, clock())

      total.created += report.created
      total.moved += report.moved
      total.dropped += report.dropped
      total.reopened += report.reopened
      total.reminded += report.reminded

      await recordDeadlinePass(engine.database, tenantId, 'succeeded', clock())
    } catch (error) {
      complain(engine.sentences.tenantFailed(tenantId), error)

      try {
        await recordDeadlinePass(engine.database, tenantId, 'failed', clock())
      } catch (recordError) {
        complain(engine.sentences.tenantFailed(tenantId), recordError)
      }
    }
  }

  return total
}

/**
 * Runs the engine every minute, one pass after the other and never two at
 * once. A pass follows the sources and reminds, so a source that asked a
 * moment ago has its deadline within the minute.
 *
 * `stop` waits for a pass that is running, so that shutting down does not cut
 * a reminder off between its mark and what it makes.
 */
export function startDeadlineWorker<
  Kind extends DeadlineKind,
  Own extends OwnDeadlineColumns,
  Values extends object,
>(engine: DeadlineEngine<Kind, Own, Values>, intervalMs = 60_000): RepeatingJob {
  return startRepeating({
    run: () => runDeadlineCycle(engine),
    intervalMs,
    firstAfterMs: 10_000,
    failure: 'Der Abgleich der Fristen ist gescheitert.',
    ...(engine.complain ? { complain: engine.complain } : {}),
  })
}
