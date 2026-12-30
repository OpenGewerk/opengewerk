import {
  addMonths,
  customerErasureDueOn,
  customerErasureLabel,
  customerHoldSentence,
  type DueErasure,
  type Erasure,
  type ErasureAutomation,
  type ErasureId,
  type ErasureKind,
  erasureKindWords,
  type IsoDate,
  personErasureLabel,
  personHoldSentence,
  prospectErasureLabel,
  prospectSourceLabel,
  type RestsConfirmed,
  sicknessErasureLabel,
  siteHoldSentence,
  staffYearErasureLabel,
  bankStatementErasureLabel,
  type TenantId,
} from '@opengewerk/domain'
import {
  type Database,
  databaseCode,
  holdTenantWrites,
  idArray,
  leadsItsTenant,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { auditEntries, auditRedactions, memberships } from '@opengewerk/platform-server/schema'
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm'

import {
  customers,
  deadlines,
  erasureAutomations,
  erasureRequests,
  erasures,
  prospects,
} from '../database/schema/index.js'
import {
  answerRequestTask,
  contactMonthsOf,
  customerStandings,
  emptyCustomer,
  redactedAtOnce,
  redactRecords,
} from './customer-erasure.js'
import { holdExports } from '../payroll/payroll.js'
import { accountsToCarry, carryAccounts } from '../time-account/time-account.js'
import { todayInGermany } from '../today.js'
import { dueStatements, takeStatement } from './bank-statement-erasure.js'
import { dueSites, emptySite } from './site-erasure.js'
import {
  duePeople,
  dueSicknesses,
  dueStaffYears,
  type StaffTouched,
  takePerson,
  holdPerson,
  holdSickness,
  takeSickness,
  StaffYearChanged,
  takeStaffYear,
  type HeldStaffYear,
  holdStaffYear,
  type Waiting,
} from './staff-erasure.js'

/** What the change log calls a deletion under the concept, and its switch. */
export const erasureReason = 'privacy.erase'
export const automationReason = 'privacy.automation'

/** Why the time accounts are summed up, also where a deletion does it (#1329). */
const carryReason = 'time_account.carry'

/** Why somebody who does not lead finishes no deletion of somebody else (#1171). */
export const finishingLeadersOnly =
  'Die Reste einer Löschung schwärzen darf nur, wer den Betrieb führt.'

/** Why a deletion is refused to somebody who does not lead the business. */
export const leadersOnly =
  'Löschen nach dem Löschkonzept und es auf automatisch stellen darf nur, wer den Betrieb führt.'

/**
 * Whether a person leads the business of the transaction today: a membership
 * of hers, not blocked and not past its last day, with a role that leads. The
 * policies of `erasures`, `erasure_automations` and `audit_redactions` ask the
 * same of the person in the request; this asks it of anybody, for the pass
 * that deletes in the name of who switched it on.
 */
export async function personLeads(tx: TenantTransaction, userId: string, today: IsoDate) {
  const [found] = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        leadsItsTenant(),
        isNull(memberships.blockedAt),
        sql`(${memberships.lastDay} is null or ${memberships.lastDay} >= ${today})`,
      ),
    )
    .limit(1)

  return found !== undefined
}

/**
 * Blacks out every value the change log holds of one record (ADR 0013), with
 * the reason of its kind: each side of each entry that still has a value and
 * is not blacked out already. The database checks that the person of the
 * transaction leads the business and that every entry is as it was written;
 * a refusal rolls back the deletion it belongs to.
 *
 * Returns how many values it blacked out.
 */
export async function redactRecord(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly table: string
    readonly recordId: string
    readonly reason: string
  },
): Promise<number> {
  const entries = await tx
    .select({
      id: auditEntries.id,
      old: sql<boolean>`${auditEntries.oldValue} is not null`,
      new: sql<boolean>`${auditEntries.newValue} is not null`,
    })
    .from(auditEntries)
    .where(and(eq(auditEntries.tableName, input.table), eq(auditEntries.recordId, input.recordId)))
    .orderBy(asc(auditEntries.sequence))

  const sides = entries.flatMap((entry) => [
    ...(entry.old ? [{ entryId: entry.id, side: 'old' as const }] : []),
    ...(entry.new ? [{ entryId: entry.id, side: 'new' as const }] : []),
  ])

  if (sides.length === 0) {
    return 0
  }

  await tx.insert(auditRedactions).values(
    sides.map((side) => ({
      tenantId: input.tenantId,
      entryId: side.entryId,
      side: side.side,
      reason: input.reason,
      redactedBy: input.userId,
    })),
  )

  return sides.length
}

/** The open deadlines of a kind of erasure that are due today, by the record they propose. */
async function dueDeadlinesOf(tx: TenantTransaction, kind: ErasureKind, today: IsoDate) {
  const rows = await tx
    .select({ id: deadlines.id, sourceId: deadlines.sourceId, dueOn: deadlines.dueOn })
    .from(deadlines)
    .where(
      and(
        eq(deadlines.kind, erasureKindWords[kind].deadline),
        eq(deadlines.status, 'open'),
        lte(deadlines.dueOn, today),
      ),
    )

  return new Map(rows.map((row) => [row.sourceId.toLowerCase(), row]))
}

/** Why a record is not deleted as asked, by its key. */
export class ErasureRefused extends Error {}

/**
 * A record that is gone, or a lead that became a customer: there is nothing
 * left to delete, so the pass that deletes by itself goes on, and the deadline
 * drops with the next one. On any other refusal it fails, once, so that its
 * claim of the deadline rolls back (#1330, #1335): a contact, a job or a
 * corrected day came in between, or somebody set more months, and kept, the
 * claim would hold off the deletion for good once the same day is the due one
 * again.
 */
export class ErasureGone extends ErasureRefused {}

/**
 * A record of the staff that changed while it was deleted, after it was read
 * again (opengewerk#1033): a correction of a record of time that came in
 * between, which the deletion of the record it corrects runs into. Nothing
 * went. Not a refusal: the pass that deletes by itself takes one for nothing
 * to delete and goes on in its transaction, which this one has broken off;
 * so it fails there, and the next pass reads the year again.
 */
export class ErasureInterrupted extends Error {}

/**
 * A record of the staff the pass would delete by itself while somebody works
 * on it (opengewerk#1033): its person is being deleted by hand, or a write
 * holds one of its rows. The pass does not wait for it (`Waiting`), and
 * nothing went; its transaction rolls back with the claim of the deadline,
 * and the next pass tries again.
 */
export class ErasureBusy extends Error {}

/**
 * Deletes leads under the deletion concept (#317), each one that is due and
 * never became a customer: the row goes, every value of it in the change log
 * is blacked out, and a line of the protocol says what went, without a name.
 * One transaction for all of them, so a refusal of any keeps every one.
 */
async function eraseProspects(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const due = await dueDeadlinesOf(tx, 'prospect', input.today)
  const keys = input.ids.map((id) => id.toLowerCase())
  const rows = await tx
    .select()
    .from(prospects)
    .where(inArray(prospects.id, keys as (typeof prospects.$inferSelect)['id'][]))
    .for('update')
  const byKey = new Map(rows.map((row) => [row.id.toLowerCase(), row]))
  const contactMonths = await contactMonthsOf(tx, erasureKindWords.prospect.deadline)
  const written: Erasure[] = []

  for (const key of keys) {
    const prospect = byKey.get(key)
    const deadline = due.get(key)

    if (prospect === undefined) {
      throw new ErasureGone('Ein ausgewählter Lead ist nicht mehr da.')
    }

    if (prospect.customerId !== null) {
      throw new ErasureGone('Aus einem ausgewählten Lead ist ein Kunde geworden; er bleibt.')
    }

    // Worked out again under the lock, for a contact since the last pass (#1330).
    const dueOn = addMonths(prospect.lastContactOn as IsoDate, contactMonths)

    if (deadline === undefined || dueOn > input.today) {
      throw new ErasureRefused('Ein ausgewählter Lead ist noch nicht zum Löschen fällig.')
    }

    const label = prospectErasureLabel(prospect)

    await tx.delete(prospects).where(eq(prospects.id, prospect.id))

    const redactions = await redactRecord(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      table: 'prospects',
      recordId: prospect.id,
      reason: erasureKindWords.prospect.reason,
    })

    const [line] = await tx
      .insert(erasures)
      .values({
        tenantId: input.tenantId,
        kind: 'prospect',
        recordId: prospect.id,
        label,
        // The day it goes by, and not the one the last pass kept.
        dueOn,
        automatic: input.automatic,
        redactions,
        // Set by `record_note_author` from the person of the transaction.
        createdBy: input.userId,
      })
      .returning()

    if (line === undefined) {
      throw new Error('The protocol of the deletion concept took no line')
    }

    written.push(erasureOf(line))
  }

  return written
}

/**
 * Deletes customers under the deletion concept (#845), each one that nothing
 * holds any more and that is due or asked to be deleted: the line of the
 * protocol first, which opens the locks for this customer in this
 * transaction alone (`customer_erasing`), then the request is done, then the
 * customer and what hangs on it are emptied (`emptyCustomer`), and every
 * value of every row it touched is blacked out in the change log. One
 * transaction for all of them, so a refusal of any keeps every one.
 */
async function eraseCustomers(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const due = await dueDeadlinesOf(tx, 'customer', input.today)
  const keys = input.ids.map((id) => id.toLowerCase())

  await tx
    .select({ id: customers.id })
    .from(customers)
    .where(inArray(customers.id, keys as (typeof customers.$inferSelect)['id'][]))
    .orderBy(customers.id)
    .for('update')
  // The tasks it empties, before its first write takes the write locks of the
  // business: a device, a person and the pass of the deadlines lock a task
  // before those, and would wait for the deletion in a circle (#1208).
  await tx.execute(sql`
    select t.id from tasks t
     where t.customer_id = any(${idArray(keys)})
        or t.job_id in (select j.id from jobs j where j.customer_id = any(${idArray(keys)}))
        or t.site_id in (select s.id from sites s where s.customer_id = any(${idArray(keys)}))
        or t.id in (select d.task_id from deadlines d
                      join erasure_requests r on r.tenant_id = d.tenant_id and r.id = d.source_id
                     where d.kind = 'privacy.erasure_request' and r.customer_id = any(${idArray(keys)}))
     order by t.id
       for no key update`)

  const standings = await customerStandings(tx, input.today, keys)
  const contactMonths = await contactMonthsOf(tx)
  const written: Erasure[] = []

  for (const key of keys) {
    const standing = standings.get(key)

    if (standing === undefined) {
      throw new ErasureGone('Ein ausgewählter Kunde ist nicht mehr da.')
    }

    const [hold] = standing.holds

    if (hold !== undefined) {
      throw new ErasureRefused(`Ein ausgewählter Kunde bleibt noch: ${customerHoldSentence(hold)}`)
    }

    const deadline = due.get(key)
    const requestedOn = standing.request?.receivedOn ?? null
    // The day is worked out again under the lock: the one the last pass of the
    // deadlines kept misses a contact since then, and nothing brings a deleted
    // customer back (#1330).
    const dueOn = customerErasureDueOn({
      holds: standing.holds,
      lastContactOn: standing.lastContactOn,
      contactMonths,
      requestedOn,
    })

    if (
      (deadline === undefined && standing.request === null) ||
      dueOn === null ||
      dueOn > input.today
    ) {
      throw new ErasureRefused('Ein ausgewählter Kunde ist noch nicht zum Löschen fällig.')
    }

    const [line] = await tx
      .insert(erasures)
      .values({
        tenantId: input.tenantId,
        kind: 'customer',
        recordId: standing.customerId,
        label: customerErasureLabel({
          kind: standing.kind,
          lastContactOn: standing.lastContactOn,
          requestedOn,
        }),
        // The day it goes by, and not the one the last pass kept (#1330).
        dueOn,
        automatic: input.automatic,
        redactions: 0,
        // Set by `record_note_author` from the person of the transaction.
        createdBy: input.userId,
      })
      .returning()

    if (line === undefined) {
      throw new Error('The protocol of the deletion concept took no line')
    }

    if (standing.request !== null) {
      await tx
        .update(erasureRequests)
        .set({ status: 'erased', erasedAt: new Date(), updatedAt: new Date() })
        .where(eq(erasureRequests.id, standing.request.id as never))
      await answerRequestTask(tx, standing.request.id)
    }

    const touched = await emptyCustomer(tx, standing.customerId)
    const redactions = await redactRecords(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      touched,
      reason: erasureKindWords.customer.reason,
    })
    const [counted] = await tx
      .update(erasures)
      .set({ redactions })
      .where(eq(erasures.id, line.id))
      .returning()

    written.push(erasureOf(counted ?? line))
  }

  return emptyMails(tx, input, written)
}

/** What a record of the staff says once it is held for its deletion. */
interface HeldStaffRecord {
  readonly dueOn: IsoDate
  readonly label: string
  /** Whether records of time go with it (#1329). */
  readonly takesTime?: boolean
}

/** One record of the staff that is due (#846), as the list shows it and the deletion takes it. */
interface StaffRecord {
  readonly deadlineId: string
  readonly recordId: string
  /** Who it is, for the list before confirming. */
  readonly name: string
  /** What it is without a name, for the list and the protocol. */
  readonly label: string
  readonly dueOn: IsoDate
  /** Whose it is, for the lock of `eraseStaff`. */
  readonly personId: string
  /**
   * Reads the record again in the transaction of the deletion, under the
   * locks it needs, before any line of the protocol: its day and what the
   * protocol calls it, as read now, or null when it is gone or not due any
   * more. A sickness and a year of a person have one (opengewerk#1033), and
   * a year says whether records of time go with it.
   */
  readonly hold?: (tx: TenantTransaction, waiting: Waiting) => Promise<HeldStaffRecord | null>
  readonly take: (tx: TenantTransaction) => Promise<StaffTouched[]>
}

type StaffKind = 'sickness' | 'staff_year' | 'person'

/**
 * The records of a kind of the staff a deadline proposes today, or of those
 * asked for, by their key: what the pass found due and is due still. A file
 * held by an access that has not ended is not among them.
 */
async function staffRecords(
  tx: TenantTransaction,
  kind: StaffKind,
  today: IsoDate,
  ids?: readonly string[],
): Promise<Map<string, StaffRecord>> {
  const due = await dueDeadlinesOf(tx, kind, today)
  const records: Omit<StaffRecord, 'deadlineId' | 'dueOn'>[] = []

  if (kind === 'sickness') {
    for (const sickness of await dueSicknesses(tx, today, ids)) {
      records.push({
        recordId: sickness.absenceId,
        name: sickness.personName,
        label: sicknessErasureLabel(sickness.lastDay),
        personId: sickness.personId,
        hold: async (inner, waiting) => {
          const held = await holdSickness(inner, sickness.absenceId, today, waiting)

          return held === null
            ? null
            : { dueOn: held.dueOn, label: sicknessErasureLabel(held.lastDay) }
        },
        take: (inner) => takeSickness(inner, sickness.absenceId),
      })
    }
  } else if (kind === 'staff_year') {
    for (const year of await dueStaffYears(tx, today, ids)) {
      let held: HeldStaffYear | undefined

      records.push({
        recordId: year.key,
        name: year.personName,
        label: staffYearErasureLabel(year.year),
        personId: year.personId,
        hold: async (inner, waiting) => {
          held = (await holdStaffYear(inner, year, today, waiting)) ?? undefined

          return held === undefined
            ? null
            : {
                dueOn: held.dueOn,
                label: staffYearErasureLabel(year.year),
                takesTime: held.entries.length > 0,
              }
        },
        take: (inner) => {
          if (held === undefined) {
            throw new Error('A year of a person is held before it is taken')
          }

          return takeStaffYear(inner, year, held)
        },
      })
    }
  } else {
    for (const person of await duePeople(tx, today, ids)) {
      if (person.holds.length === 0) {
        records.push({
          recordId: person.personId,
          name: person.personName,
          label: personErasureLabel(person.leftOn),
          personId: person.personId,
          hold: async (inner, waiting) => {
            const again = await holdPerson(inner, person, today, waiting)

            return again === null
              ? null
              : { dueOn: again.dueOn, label: personErasureLabel(again.leftOn) }
          },
          take: (inner) => takePerson(inner, person),
        })
      }
    }
  }

  return new Map(
    records.flatMap((record) => {
      const deadline = due.get(record.recordId.toLowerCase())

      return deadline === undefined
        ? []
        : [
            [
              record.recordId.toLowerCase(),
              { ...record, deadlineId: deadline.id, dueOn: deadline.dueOn as IsoDate },
            ] as const,
          ]
    }),
  )
}

/**
 * Deletes records of the staff under the deletion concept (#846), as
 * `eraseCustomers` does: for each, the line of the protocol first, so that the
 * locks of 0131 open, then the rows, then every value of them in the change
 * log blacked out, and the count. One transaction for all of them, so a
 * refusal of any keeps every one.
 */
async function eraseStaff(
  tx: TenantTransaction,
  kind: StaffKind,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const records = await staffRecords(tx, kind, input.today, input.ids)

  if (kind === 'person') {
    const [held] = (await duePeople(tx, input.today, input.ids)).filter(
      (person) => person.holds.length > 0,
    )
    const [hold] = held?.holds ?? []

    if (hold !== undefined) {
      throw new ErasureRefused(`Eine ausgewählte Akte bleibt noch: ${personHoldSentence(hold)}`)
    }
  }

  const gone = `${erasureKindWords[kind].one}: ein ausgewählter Eintrag ist nicht mehr da oder nicht zum Löschen fällig.`
  const chosen = input.ids.map((id) => {
    const record = records.get(id.toLowerCase())

    if (record === undefined) {
      throw new ErasureRefused(gone)
    }

    return record
  })

  // By hand a deletion waits for what it holds; by itself it gives up,
  // since the pass holds the chain of the business already (`Waiting`).
  const waiting: Waiting = input.automatic ? 'give up' : 'wait'
  const busy = () =>
    new ErasureBusy(
      `${erasureKindWords[kind].one}: an einem ausgewählten Eintrag wird gerade gearbeitet. ` +
        'Gelöscht ist nichts; der nächste Lauf versucht es wieder.',
    )

  // Two deletions of the staff of one person one after the other
  // (opengewerk#1033): a year and a sickness in it, or two requests for the
  // same year, lock the same rows, and each in an order of its own. Taken by
  // person, in the order of their ids, before any row.
  for (const personId of [...new Set(chosen.map((record) => record.personId))].sort()) {
    const key = sql`hashtextextended(${`staff-erasure:${personId}`}, 0)`

    if (waiting === 'wait') {
      await tx.execute(sql`select pg_advisory_xact_lock(${key})`)
    } else {
      const { rows } = await tx.execute<{ taken: boolean }>(
        sql`select pg_try_advisory_xact_lock(${key}) as taken`,
      )

      if (rows[0]?.taken !== true) {
        throw busy()
      }
    }
  }

  // And the payroll (#348): a payout, a handover and one taken back take this
  // lock before the row of a person, as here, and wait for the deletion or come
  // first. So no file goes while one of its payouts waits, no payout leaves an
  // account while it is summed up (#1329), and no two deletions sum it up at once.
  if (!(await holdExports(tx, waiting))) {
    throw busy()
  }

  // And each year it deletes, in the order of their keys (opengewerk#1043):
  // a record that comes into such a year takes the same lock in the database
  // first (`staff_year_stays_kept`, 0161), waits for the deletion and is then
  // refused. A record of another year, or one while the file goes, waits for
  // nothing here.
  if (kind === 'staff_year') {
    for (const key of [...new Set(chosen.map((record) => record.recordId.toLowerCase()))].sort()) {
      const lock = sql`hashtextextended(${`staff-year:${key}`}, 0)`

      if (waiting === 'wait') {
        await tx.execute(sql`select pg_advisory_xact_lock(${lock})`)
      } else {
        const { rows } = await tx.execute<{ taken: boolean }>(
          sql`select pg_try_advisory_xact_lock(${lock}) as taken`,
        )

        if (rows[0]?.taken !== true) {
          throw busy()
        }
      }
    }
  }

  // Every record held before the first line of the protocol, and in the
  // order of their keys (opengewerk#1033): a line takes the counter and the
  // chain of the business until the end, and a write of the staff takes its
  // row before them. Held after a line, a row could wait for a write that
  // waits for the chain, and PostgreSQL would break one of them off. What
  // the line says is what was read here.
  const read = new Map<StaffRecord, HeldStaffRecord>()

  for (const record of [...chosen].sort((one, other) =>
    one.recordId.localeCompare(other.recordId),
  )) {
    if (record.hold !== undefined) {
      const held = await record.hold(tx, waiting).catch((error: unknown) => {
        // `lock_not_available`: a write holds a row of it, and the pass gave up.
        throw databaseCode(error) === '55P03' ? busy() : error
      })

      if (held === null) {
        throw new ErasureRefused(gone)
      }

      read.set(record, held)
    }
  }

  // A sickness or a year gone, its days would count as not worked: the time
  // accounts are summed up before (#1329), and before the first line as well.
  if (kind !== 'person') {
    // Only with a year goes time that may have come on top of the sum since.
    // Summed up anew with a sickness, the change log would say whose it was. And
    // with a year without time, the sum would leave the access before for nothing.
    const whose = chosen
      .filter((record) => read.get(record)?.takesTime === true)
      .map((record) => record.personId)
    const { rows } = await tx.execute<{ reason: string | null }>(
      sql`select current_setting('app.reason', true) as reason`,
    )

    // In the change log a sum is one, also where the pass left it to the deletion.
    await tx.execute(sql`select set_config('app.reason', ${carryReason}, true)`)
    await carryAccounts(tx, input.tenantId, input.today, waiting, whose).catch((error: unknown) => {
      throw databaseCode(error) === '55P03' ? busy() : error
    })
    await tx.execute(sql`select set_config('app.reason', ${rows[0]?.reason ?? ''}, true)`)
  }

  const written: Erasure[] = []

  for (const record of chosen) {
    const [line] = await tx
      .insert(erasures)
      .values({
        tenantId: input.tenantId,
        kind,
        recordId: record.recordId,
        label: read.get(record)?.label ?? record.label,
        dueOn: read.get(record)?.dueOn ?? record.dueOn,
        automatic: input.automatic,
        redactions: 0,
        // Set by `record_note_author` from the person of the transaction.
        createdBy: input.userId,
      })
      .returning()

    if (line === undefined) {
      throw new Error('The protocol of the deletion concept took no line')
    }

    const touched = await record.take(tx).catch((error: unknown) => {
      // A record that something written meanwhile still points at
      // (`on delete restrict` answers 23001, `no action` 23503), or one that
      // came into the year while it went. Nor does the database let a record of
      // time go (OG001, 0131) whose account left the file meanwhile.
      const code = databaseCode(error)

      if (
        error instanceof StaffYearChanged ||
        code === '23001' ||
        code === '23503' ||
        (kind === 'staff_year' && code === 'OG001')
      ) {
        throw new ErasureInterrupted(
          `${erasureKindWords[kind].one}: ein ausgewählter Eintrag hat sich während des Löschens ` +
            'geändert. Gelöscht ist nichts; ob er noch fällig ist, sagt die Liste neu.',
        )
      }

      throw error
    })
    const redactions = await redactRecords(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      touched: touched.filter((entry) => entry.ids.length > 0),
      reason: erasureKindWords[kind].reason,
    })
    const [counted] = await tx
      .update(erasures)
      .set({ redactions })
      .where(eq(erasures.id, line.id))
      .returning()

    written.push(erasureOf(counted ?? line))
  }

  return written
}

/**
 * Deletes sites of deleted customers under the deletion concept (#848), as
 * `eraseStaff` does: for each, the line of the protocol first, so that the
 * locks of 0132 open for this site in this transaction alone
 * (`site_erasing`), then the site and everything that hangs on it are emptied
 * (`emptySite`), then every value of them in the change log is blacked out,
 * and the count. A site the pass did not find due, or one a maintenance
 * contract still holds, is refused. One transaction for all of them, so a
 * refusal of any keeps every one.
 */
async function eraseSites(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const due = await dueDeadlinesOf(tx, 'site', input.today)
  const keys = input.ids.map((id) => id.toLowerCase())

  await tx.execute(sql`select id from sites where id = any(${idArray(keys)}) for update`)
  // The tasks it empties, before its first write, as a deletion of a
  // customer locks them (#1208).
  await tx.execute(sql`
    select t.id from tasks t
     where t.site_id = any(${idArray(keys)})
        or t.job_id in (select j.id from jobs j where j.site_id = any(${idArray(keys)}))
     order by t.id
       for no key update`)

  const standings = new Map(
    (await dueSites(tx, input.today, keys)).map((standing) => [
      standing.siteId.toLowerCase(),
      standing,
    ]),
  )
  const written: Erasure[] = []

  for (const key of keys) {
    const standing = standings.get(key)
    const deadline = due.get(key)

    if (standing === undefined || deadline === undefined) {
      throw new ErasureRefused(
        'Objekt: ein ausgewähltes Objekt ist nicht mehr da oder nicht zum Löschen fällig.',
      )
    }

    const [hold] = standing.holds

    if (hold !== undefined) {
      throw new ErasureRefused(`Ein ausgewähltes Objekt bleibt noch: ${siteHoldSentence(hold)}`)
    }

    const [line] = await tx
      .insert(erasures)
      .values({
        tenantId: input.tenantId,
        kind: 'site',
        recordId: standing.siteId,
        label: standing.label,
        dueOn: deadline.dueOn,
        automatic: input.automatic,
        redactions: 0,
        // Set by `record_note_author` from the person of the transaction.
        createdBy: input.userId,
      })
      .returning()

    if (line === undefined) {
      throw new Error('The protocol of the deletion concept took no line')
    }

    const touched = await emptySite(tx, standing.siteId)
    const redactions = await redactRecords(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      touched,
      reason: erasureKindWords.site.reason,
    })
    const [counted] = await tx
      .update(erasures)
      .set({ redactions })
      .where(eq(erasures.id, line.id))
      .returning()

    written.push(erasureOf(counted ?? line))
  }

  return emptyMails(tx, input, written)
}

/**
 * Empties the mails of every line of one confirmation at once: each mail that
 * was about the deleted customer or site when it was written, as
 * `mail_subjects` holds it, whatever has moved since (opengewerk#1215), with
 * the mails to him and about the task of a request to delete him
 * (`erasure_mails()`). A mail still waiting is given up, so that none goes
 * out, and what a failed one said goes as well: the answer of a mail server
 * that refused it names the address (opengewerk#1214). Each mail goes with
 * the line made first, its values in the log are blacked out with the reason
 * of that line's kind, and that line counts them.
 */
async function emptyMails(
  tx: TenantTransaction,
  input: { readonly tenantId: TenantId; readonly userId: string },
  written: readonly Erasure[],
): Promise<Erasure[]> {
  if (written.length === 0) {
    return [...written]
  }

  const { rows } = await tx.execute<{
    id: string
    erasure_id: string
    kind: 'customer' | 'site'
  }>(sql`
    with firsts as (
      select distinct on (m.mail_id) m.mail_id, m.erasure_id, e.kind::text as kind
        from erasure_mails(${idArray(written.map((line) => line.id))}) as m
        join erasures e on e.id = m.erasure_id
       order by m.mail_id, e.created_at, e.id
    )
    update mail_outbox o
       set recipient_address = '', recipient_name = null, subject = '', body = '', attachment = null,
           status = case when o.status = 'pending' then 'failed' else o.status end,
           last_error = case when o.status = 'sent' then o.last_error
                             when f.kind = 'customer' then 'Kunde gelöscht' else 'Objekt gelöscht' end
      from firsts as f
     where o.id = f.mail_id and ${unemptied}
    returning o.id, f.erasure_id, f.kind`)
  const counted = [...written]

  for (const [index, line] of written.entries()) {
    const mails = rows.filter((row) => row.erasure_id === line.id)

    if (mails.length === 0) {
      continue
    }

    const redactions = await redactRecords(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      touched: [{ table: 'mail_outbox', ids: mails.map((mail) => mail.id) }],
      reason: erasureKindWords[mails[0]?.kind ?? 'customer'].reason,
    })
    const [again] = await tx
      .update(erasures)
      .set({ redactions: sql`${erasures.redactions} + ${redactions}` })
      .where(eq(erasures.id, line.id))
      .returning()

    if (again !== undefined) {
      counted[index] = erasureOf(again)
    }
  }

  return counted
}

/**
 * Deletes bank statements whose years are over (#1331), as `eraseSites` does
 * sites: the line of the protocol first, which opens the locks of 0213 for
 * this one in this transaction alone, then the rows, then every value the
 * change log holds of them. The links are left out: their entries hold an
 * amount and which record it was booked as, and the books hold both.
 */
async function eraseStatements(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const keys = input.ids.map((id) => id.toLowerCase())
  const due = await dueDeadlinesOf(tx, 'bank_statement', input.today)

  const standings = new Map(
    (await dueStatements(tx, input.today, keys)).map((statement) => [
      statement.statementId.toLowerCase(),
      statement,
    ]),
  )
  const written: Erasure[] = []

  for (const key of keys) {
    const statement = standings.get(key)
    const deadline = due.get(key)

    if (statement === undefined || deadline === undefined) {
      throw new ErasureGone(
        'Ein ausgewählter Kontoauszug ist nicht mehr da oder nicht zum Löschen fällig.',
      )
    }

    const [line] = await tx
      .insert(erasures)
      .values({
        tenantId: input.tenantId,
        kind: 'bank_statement',
        recordId: statement.statementId,
        label: bankStatementErasureLabel(statement.madeOn),
        dueOn: statement.dueOn,
        automatic: input.automatic,
        redactions: 0,
        // Set by `record_note_author` from the person of the transaction.
        createdBy: input.userId,
      })
      // The application may not change a statement, and so cannot hold one: of
      // two who delete the same one, the later waits here and gets no line.
      .onConflictDoNothing({ target: [erasures.tenantId, erasures.kind, erasures.recordId] })
      .returning()

    if (line === undefined) {
      throw new ErasureRefused('Ein ausgewählter Kontoauszug ist gerade schon gelöscht worden.')
    }

    const touched = await takeStatement(tx, statement.statementId)

    const redactions = await redactRecords(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      touched,
      reason: erasureKindWords.bank_statement.reason,
    })
    const [counted] = await tx
      .update(erasures)
      .set({ redactions })
      .where(eq(erasures.id, line.id))
      .returning()

    written.push(erasureOf(counted ?? line))
  }

  return written
}

/** Deletes records of a kind under the deletion concept, as `eraseProspects` says for leads. */
export function eraseRecords(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly kind: ErasureKind
    readonly ids: readonly string[]
    readonly automatic: boolean
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  // A write that met the deletion in a deadlock, and PostgreSQL broke the
  // deletion off, so that nothing went: a transmission that holds the counter
  // of the business and then waits for the lock of a year (0161,
  // opengewerk#1043), or one that holds a row the deletion empties, a letter
  // it writes to, and then writes a conflict, which waits for the counter the
  // deletion holds (0173, GHSA-6c73-4mm5-wv3m).
  const busy = (error: unknown): never => {
    if (databaseCode(error) !== '40P01') {
      throw error
    }

    throw new ErasureBusy(
      input.automatic
        ? `${erasureKindWords[input.kind].one}: gleichzeitig wurde ein Eintrag dafür geschrieben. ` +
            'Gelöscht ist nichts; der nächste Lauf versucht es wieder.'
        : `${erasureKindWords[input.kind].one}: gleichzeitig wurde ein Eintrag dafür geschrieben. ` +
            'Gelöscht ist nichts; bitte noch einmal löschen.',
    )
  }

  switch (input.kind) {
    case 'prospect':
      return eraseProspects(tx, input)
    case 'customer':
      return eraseCustomers(tx, input).catch(busy)
    case 'sickness':
    case 'staff_year':
    case 'person':
      return eraseStaff(tx, input.kind, input).catch(busy)
    case 'site':
      return eraseSites(tx, input).catch(busy)
    case 'bank_statement':
      return eraseStatements(tx, input).catch(busy)
  }
}

function erasureOf(row: typeof erasures.$inferSelect): Erasure {
  return {
    id: row.id as ErasureId,
    kind: row.kind,
    label: row.label,
    dueOn: row.dueOn as IsoDate | null,
    erasedAt: row.createdAt.toISOString(),
    erasedBy: row.createdBy,
    automatic: row.automatic,
    redactions: row.redactions,
  }
}

function germanDay(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`
}

/** The leads that are due, with who each is, for the office before it confirms. */
async function dueProspectsOf(tx: TenantTransaction, today: IsoDate): Promise<DueErasure[]> {
  const rows = await tx
    .select({
      deadlineId: deadlines.id,
      dueOn: deadlines.dueOn,
      recordId: prospects.id,
      name: prospects.name,
      source: prospects.source,
      concern: prospects.concern,
      lastContactOn: prospects.lastContactOn,
    })
    .from(deadlines)
    .innerJoin(prospects, sql`${prospects.id} = ${deadlines.sourceId}`)
    .where(
      and(
        eq(deadlines.kind, erasureKindWords.prospect.deadline),
        eq(deadlines.status, 'open'),
        lte(deadlines.dueOn, today),
        isNull(prospects.customerId),
      ),
    )
    .orderBy(asc(deadlines.dueOn), asc(prospects.name))

  return rows.map((row) => ({
    deadlineId: row.deadlineId,
    kind: 'prospect',
    recordId: row.recordId,
    name: row.name,
    detail: [
      prospectSourceLabel[row.source],
      row.concern,
      `letzter Kontakt ${germanDay(row.lastContactOn)}`,
    ]
      .filter((part): part is string => part !== null && part.trim() !== '')
      .join(' · '),
    dueOn: row.dueOn as IsoDate,
  }))
}

/**
 * The customers that are due (#845), with who each is: the label of its
 * deadline says why, by its last contact or its request.
 */
async function dueCustomersOf(tx: TenantTransaction, today: IsoDate): Promise<DueErasure[]> {
  const rows = await tx
    .select({
      deadlineId: deadlines.id,
      dueOn: deadlines.dueOn,
      recordId: customers.id,
      name: customers.name,
      label: deadlines.sourceLabel,
    })
    .from(deadlines)
    .innerJoin(customers, sql`${customers.id} = ${deadlines.sourceId}`)
    .where(
      and(
        eq(deadlines.kind, erasureKindWords.customer.deadline),
        eq(deadlines.status, 'open'),
        lte(deadlines.dueOn, today),
        isNull(customers.deletedAt),
      ),
    )
    .orderBy(asc(deadlines.dueOn), asc(customers.name))

  return rows.map((row) => ({
    deadlineId: row.deadlineId,
    kind: 'customer',
    recordId: row.recordId,
    name: row.name,
    detail: row.label,
    dueOn: row.dueOn as IsoDate,
  }))
}

/** A file that is due and stays, as the office reads it. */
export interface HeldFile {
  readonly personId: string
  readonly name: string
  readonly detail: string
  readonly reasons: readonly string[]
}

/**
 * The files of the people who left that are due and that something keeps.
 * Nothing else tells of them, and a last day entered by mistake would hold one
 * for good without anybody knowing (#1381).
 */
export async function heldFilesOf(tx: TenantTransaction, today: IsoDate): Promise<HeldFile[]> {
  return (await duePeople(tx, today))
    .filter((person) => person.holds.length > 0)
    .map((person) => ({
      personId: person.personId,
      name: person.personName,
      detail: personErasureLabel(person.leftOn),
      reasons: person.holds.map(personHoldSentence),
    }))
}

/** What of the staff is due, of the kinds the person may read (#846). */
async function staffDueOf(
  tx: TenantTransaction,
  today: IsoDate,
  readable: readonly ErasureKind[],
): Promise<DueErasure[]> {
  const kinds = (['sickness', 'staff_year', 'person'] as const).filter((kind) =>
    readable.includes(kind),
  )
  const due: DueErasure[] = []

  for (const kind of kinds) {
    for (const record of (await staffRecords(tx, kind, today)).values()) {
      due.push({
        deadlineId: record.deadlineId,
        kind,
        recordId: record.recordId,
        name: record.name,
        detail: record.label,
        dueOn: record.dueOn,
      })
    }
  }

  return due
}

/**
 * The sites of deleted customers that are due (#848) and nothing holds, with
 * what each is called and where it stands: a site keeps its designation and
 * address until it goes, and the label says from when the thirty years counted.
 */
async function dueSitesOf(tx: TenantTransaction, today: IsoDate): Promise<DueErasure[]> {
  const due = await dueDeadlinesOf(tx, 'site', today)

  return (await dueSites(tx, today))
    .flatMap((standing) => {
      const deadline = due.get(standing.siteId.toLowerCase())

      return deadline === undefined || standing.holds.length > 0
        ? []
        : [
            {
              deadlineId: deadline.id,
              kind: 'site' as const,
              recordId: standing.siteId,
              name: standing.name,
              detail: [standing.address, standing.label]
                .filter((part) => part.trim() !== '')
                .join(' · '),
              dueOn: deadline.dueOn as IsoDate,
            },
          ]
    })
    .sort(
      (left, right) => left.dueOn.localeCompare(right.dueOn) || left.name.localeCompare(right.name),
    )
}

/** The bank statements whose years are over (#1331), each by the name of its file. */
async function dueStatementsOf(tx: TenantTransaction, today: IsoDate): Promise<DueErasure[]> {
  const due = await dueDeadlinesOf(tx, 'bank_statement', today)

  return (await dueStatements(tx, today)).flatMap((statement) => {
    const deadline = due.get(statement.statementId.toLowerCase())

    return deadline === undefined
      ? []
      : [
          {
            deadlineId: deadline.id,
            kind: 'bank_statement' as const,
            recordId: statement.statementId,
            name: statement.fileName,
            detail: bankStatementErasureLabel(statement.madeOn),
            dueOn: statement.dueOn,
          },
        ]
  })
}

/**
 * What is due, with who each record is, for the office before it confirms:
 * of each kind whose records the person may read (`read` of the kind).
 */
export async function dueErasuresOf(
  tx: TenantTransaction,
  today: IsoDate,
  readable: readonly ErasureKind[],
): Promise<DueErasure[]> {
  return [
    ...(readable.includes('prospect') ? await dueProspectsOf(tx, today) : []),
    ...(readable.includes('customer') ? await dueCustomersOf(tx, today) : []),
    ...(await staffDueOf(tx, today, readable)),
    ...(readable.includes('site') ? await dueSitesOf(tx, today) : []),
    ...(readable.includes('bank_statement') ? await dueStatementsOf(tx, today) : []),
  ]
}

/** The protocol, newest first. */
export async function erasuresOf(tx: TenantTransaction, most = 200): Promise<Erasure[]> {
  const rows = await tx.select().from(erasures).orderBy(desc(erasures.createdAt)).limit(most)

  return rows.map(erasureOf)
}

/** The kinds that go by themselves, with who switched each on. */
export async function automationsOf(tx: TenantTransaction): Promise<ErasureAutomation[]> {
  const rows = await tx.select().from(erasureAutomations).orderBy(asc(erasureAutomations.kind))

  return rows.map((row) => ({
    kind: row.kind,
    enabledBy: row.createdBy,
    enabledAt: row.createdAt.toISOString(),
  }))
}

/**
 * Locks for update what the deletion of a record of a kind locks first, where
 * the business set the kind to go by itself: the lead, the customer or the
 * site. The pass of the deadlines takes it before it
 * claims the deadline of an automatic deletion (`lockAhead`, opengewerk#1174),
 * so that it holds the record before the write locks of the business, as a
 * deletion by hand does. The other kinds lock no record of their own first.
 */
export async function lockErasureTarget(
  tx: TenantTransaction,
  kind: ErasureKind,
  id: string,
): Promise<void> {
  const [automation] = await tx
    .select({ kind: erasureAutomations.kind })
    .from(erasureAutomations)
    .where(eq(erasureAutomations.kind, kind))
    .limit(1)

  // Without the setting nothing is deleted, and nothing need be held.
  if (automation === undefined) {
    return
  }

  const key = id.toLowerCase()

  switch (kind) {
    case 'prospect':
      await tx.execute(sql`select id from prospects where id = ${key}::uuid for update`)

      return
    case 'customer':
      await tx.execute(sql`select id from customers where id = ${key}::uuid for update`)

      return
    case 'site':
      await tx.execute(sql`select id from sites where id = ${key}::uuid for update`)

      return
    default:
      return
  }
}

/**
 * Deletes the source of a deadline of a kind of erasure, as the action of the
 * engine (#317): only where the business set the kind to go by itself, and
 * only while who did so leads it. The deletion then happens in that person's
 * name, in the transaction of the action, which is the pass's alone; the
 * person and the reason are set for this transaction and no other. Otherwise
 * nothing happens, and the deadline waits under "Datenschutz".
 */
export async function eraseByItself(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly kind: ErasureKind
    readonly sourceId: string
    readonly today: IsoDate
  },
): Promise<Erasure[]> {
  const [automation] = await tx
    .select()
    .from(erasureAutomations)
    .where(eq(erasureAutomations.kind, input.kind))
    .limit(1)

  if (automation === undefined || !(await personLeads(tx, automation.createdBy, input.today))) {
    return []
  }

  await tx.execute(sql`select set_config('app.user_id', ${automation.createdBy}, true),
                              set_config('app.reason', ${erasureReason}, true)`)

  try {
    return await eraseRecords(tx, {
      tenantId: input.tenantId,
      userId: automation.createdBy,
      kind: input.kind,
      ids: [input.sourceId],
      automatic: true,
      today: input.today,
    })
  } catch (error) {
    if (error instanceof ErasureGone) {
      return []
    }

    throw error
  }
}

/**
 * Sums the time accounts of a business up to a new month once it has begun
 * (#1329), where records of its staff go by themselves or went before. Done
 * with a deletion alone, the day the accounts are summed up to would move on in
 * the middle of a month, and say that somebody was sick a year ago. What
 * somebody works on meanwhile is left for the next pass.
 */
export function carryWithTheMonth(
  database: Database,
  tenantId: TenantId,
  now: Date,
): Promise<boolean> {
  const today = todayInGermany(now)

  return (
    database
      // A reason of its own: nothing is deleted with it.
      .forTenant({ tenantId, reason: carryReason }, async (tx) => {
        if (!(await accountsToCarry(tx, today)) || !(await holdExports(tx, 'give up'))) {
          return false
        }

        await carryAccounts(tx, tenantId, today, 'give up')

        return true
      })
      .catch((error: unknown) => {
        if (databaseCode(error) === '55P03') {
          return false
        }

        throw error
      })
  )
}

/**
 * A deletion of a customer or a site whose mails in the outbox still name
 * what it deleted (#1171): one done before 0170 by somebody who no longer
 * led the business when it ran, which finished only the deletions of those
 * who did, or one that left the answer of a mail server naming his address
 * on a failed mail (opengewerk#1214). Or what it left in the change log: a
 * record of the customer removed by hand before. Or a lead deleted by hand,
 * which the office may do without being able to black it out. How many mails
 * and records are left, and nothing of them. The leads stand together in one,
 * with no word of which or when: whoever reads the settings need not read leads.
 */
export interface UnfinishedErasure {
  readonly id: string | null
  readonly kind: 'customer' | 'site' | 'prospect'
  readonly label: string
  readonly erasedAt: string | null
  readonly mails: number
  readonly records: number
}

/**
 * A mail of the outbox that still holds something of whom it was written to,
 * the answer of a mail server that refused it included, which names the
 * address (opengewerk#1214): a deletion leaves only its own words there.
 */
const unemptied = sql`(o.recipient_address <> '' or o.recipient_name is not null or o.subject <> ''
  or o.body <> '' or o.attachment is not null or o.status = 'pending'
  or (o.status = 'failed' and o.last_error not in ('Kunde gelöscht', 'Objekt gelöscht')))`

/**
 * Every mail of a deletion, with the deletion made first where a customer and
 * his site were both deleted: counted there, and finished with it.
 */
const firstErasures = sql`(
  select distinct on (m.mail_id) m.mail_id, m.erasure_id, e.kind::text as kind
    from erasure_mails() as m
    join erasures e on e.id = m.erasure_id
   order by m.mail_id, e.created_at, e.id)`

/**
 * That the record of `tie` was removed before the deletion `e` was written.
 * What came first is told by the place in the log: both times are those a
 * transaction began at, which two under way at once can have in the other order.
 */
const removedBefore = sql`exists (
  select 1 from audit_entries made
    join audit_entries gone on gone.table_name = tie.table_name and gone.record_id = tie.record_id
     and gone.operation = 'delete' and gone.sequence < made.sequence
   where made.table_name = 'erasures' and made.record_id = e.id
     and made.operation = 'insert' and made.field = 'record_id')`

/**
 * Every record of a deleted customer that was removed by hand before the
 * deletion and that the log still tells of, by any entry that says whose it
 * was, as `goneFrom` reads them. One blacked out names nobody any more, not
 * even the customer or the document it hung on, so it is not found.
 *
 * Tables and fields each in a list of their own: no table has both fields, and
 * a list of pairs PostgreSQL may search anew for every document.
 */
const leftInTheLog = sql`(
  select e.id as erasure_id, tie.table_name, tie.record_id
    from audit_entries tie
    join erasures e on e.kind = 'customer' and e.record_id::text = coalesce(tie.new_value, tie.old_value)
   where tie.table_name = 'maintenance_contracts' and tie.field = 'customer_id' and ${removedBefore}
  union
  select e.id, tie.table_name, tie.record_id
    from audit_entries tie
    join documents d on d.id::text = coalesce(tie.new_value, tie.old_value)
    join erasures e on e.kind = 'customer' and e.record_id = d.customer_id
   where tie.table_name in ('offer_declines', 'dunning_holds', 'maintenance_contracts')
     and tie.field in ('document_id', 'quote_id')
     and ${removedBefore})`

/**
 * The leads deleted by hand that the log still tells of: under the concept it
 * blacks them out at once. Any value counts, for whoever leads may have
 * blacked out one of them by itself, the name first (GHSA-r5rr-r595-rxq3).
 */
const leadsInTheLog = sql`(
  select a.record_id
    from audit_entries a
   where a.table_name = 'prospects'
   group by a.record_id
  having bool_or(a.operation = 'delete') and bool_or(a.old_value is not null or a.new_value is not null))`

/** Why the values of a lead deleted by hand were blacked out: no deadline took it. */
const leadByHand = 'Von Hand gelöschter Lead, danach geschwärzt.'

async function unfinishedRows(tx: TenantTransaction) {
  const { rows } = await tx.execute<{
    id: string | null
    kind: UnfinishedErasure['kind']
    label: string
    created_at: string | null
    mails: number
    records: number
  }>(sql`
    select e.id, e.kind::text as kind, e.label, e.created_at::text as created_at,
           sum(remains.mails)::int as mails, sum(remains.records)::int as records
      from (select f.erasure_id, 1 as mails, 0 as records
              from ${firstErasures} as f
              join mail_outbox o on o.id = f.mail_id
             where ${unemptied}
            union all
            select l.erasure_id, 0, 1 from ${leftInTheLog} as l) as remains
      join erasures e on e.id = remains.erasure_id
     group by e.id
    union all
    select null, 'prospect', ${erasureKindWords.prospect.one}, null, 0, count(*)::int
      from ${leadsInTheLog} as l
    having count(*) > 0
     order by 4, 1`)

  return rows
}

/** The deletions that still name what they deleted, oldest first (#1171). */
export async function unfinishedErasuresOf(
  tx: TenantTransaction,
): Promise<readonly UnfinishedErasure[]> {
  return (await unfinishedRows(tx)).map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    erasedAt: row.created_at,
    mails: row.mails,
    records: row.records,
  }))
}

/**
 * Finishes the deletions whose mails still name what they deleted (#1171), in
 * the name of whoever asks, who has to lead the business: their mails are
 * emptied, one still waiting is given up, and every value of them in the log
 * is blacked out, as the deletion does today and 0170 did for the others.
 * So is every value of the records it left in the log (`leftInTheLog`), and
 * of the leads deleted by hand.
 * The write locks of the business come first, before a row of the outbox, as
 * every pass over the outbox takes them (opengewerk#1172). Returns how many
 * mails it emptied, and how many records it blacked out: of the mails and of
 * the log only what was `confirmed`.
 */
export async function finishErasures(
  tx: TenantTransaction,
  input: { readonly tenantId: TenantId; readonly userId: string },
  confirmed: RestsConfirmed,
): Promise<{ readonly emptied: number; readonly records: number }> {
  await holdTenantWrites(tx)

  /**
   * Every value of these records the log still holds, ones just written
   * included. So many at once, as `redactRecords` does: thousands of leads in
   * one statement would run into its time limit, and in every further try.
   */
  const blackOut = async (table: string, records: readonly string[], reason: string) => {
    for (let start = 0; start < records.length; start += redactedAtOnce) {
      await tx.execute(sql`
        insert into audit_redactions (tenant_id, entry_id, side, reason, redacted_by)
        select a.tenant_id, a.id, s.side, ${reason}, ${input.userId}
          from audit_entries a
         cross join lateral (values ('old', a.old_value is not null), ('new', a.new_value is not null))
           as s (side, filled)
         where a.table_name = ${table} and s.filled
           and a.record_id = any(${idArray(records.slice(start, start + redactedAtOnce))})
        on conflict (entry_id, side) do nothing`)
    }
  }

  const { rows } = await tx.execute<{ id: string; kind: 'customer' | 'site' }>(sql`
    update mail_outbox o
       set recipient_address = '', recipient_name = null, subject = '', body = '', attachment = null,
           status = case when o.status = 'pending' then 'failed' else o.status end,
           last_error = case when o.status = 'sent' then o.last_error
                             when f.kind = 'customer' then 'Kunde gelöscht' else 'Objekt gelöscht' end
      from ${firstErasures} as f
     where ${confirmed.mails} and o.id = f.mail_id and ${unemptied}
    returning o.id, f.kind`)

  for (const kind of ['customer', 'site'] as const) {
    const mails = rows.filter((mail) => mail.kind === kind).map((mail) => mail.id)

    await blackOut('mail_outbox', mails, erasureKindWords[kind].reason)
  }

  if (!confirmed.records) {
    return { emptied: rows.length, records: 0 }
  }

  const { rows: left } = await tx.execute<{ table_name: string; record_id: string }>(
    sql`select l.table_name, l.record_id from ${leftInTheLog} as l`,
  )

  for (const table of new Set(left.map((row) => row.table_name))) {
    const records = left.filter((row) => row.table_name === table).map((row) => row.record_id)

    await blackOut(table, records, erasureKindWords.customer.reason)
  }

  const { rows: leads } = await tx.execute<{ record_id: string }>(
    sql`select l.record_id from ${leadsInTheLog} as l`,
  )

  await blackOut(
    'prospects',
    leads.map((row) => row.record_id),
    leadByHand,
  )

  return { emptied: rows.length, records: left.length + leads.length }
}
