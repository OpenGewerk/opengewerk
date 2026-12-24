import {
  type AccountDay,
  accountDays,
  accountStart,
  addDays,
  balanceOf,
  berlinDay,
  carryThrough,
  countedUntil,
  effectiveEntries,
  type HolidaySetting,
  type IsoDate,
  monthAfter,
  type PersonId,
  type TenantId,
  workedByDay,
} from '@opengewerk/domain'
import { idArray, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm'

import {
  absencesBetween,
  holidaySettingOf,
  holidaysOf,
  personOfUser,
  timesOf,
} from '../absences/absences.js'
import {
  overtimePayouts,
  people,
  timeAccountCarries,
  timeEntries,
  workingTimes,
} from '../database/schema/index.js'

/**
 * The time account of one person (#289, Feature-Gliederung 4.4), worked out
 * on the server because its target comes from the file, the absences and the
 * holidays, none of which travel to a device.
 *
 * The office asks for the account of somebody whose time it may read, a
 * person for their own; both by the account they sign in with, because the
 * time is recorded by it. Who has no file has no account, and the answer
 * says so.
 */

/** A stretch of an account and where the whole account stands. */
export interface TimeAccountView {
  /** Whether the account has a file in this business; without one nothing was agreed. */
  readonly hasFile: boolean
  /** The first day of the account, or null where no working time was agreed. */
  readonly startsOn: IsoDate | null
  /** The last day counted: yesterday, the day of leaving, or null before the account begins. */
  readonly countedUntil: IsoDate | null
  /** The day everything before is summed up to (#1329), or null where every day still counts by itself. */
  readonly carriedThrough: IsoDate | null
  /** Where the business is for its holidays; null while nobody set it, and then no day is a holiday. */
  readonly state: HolidaySetting['state'] | null
  /** The balance of every day counted before the first day asked for. */
  readonly balanceBeforeMinutes: number
  /** The balance of every day counted, up to `countedUntil`. */
  readonly balanceMinutes: number
  /** Overtime paid out of months that end in the days asked for (#348), already taken from the balances. */
  readonly paidOut: readonly { readonly month: string; readonly minutes: number }[]
  /** Every day asked for, with its target, what was recorded and whether it counts yet. */
  readonly days: readonly AccountDay[]
}

/** The last day of the month a day is the first of. */
function lastDayOf(month: IsoDate): IsoDate {
  return addDays(`${monthAfter(month.slice(0, 7))}-01` as IsoDate, -1)
}

/** The account of whoever signs in with an account, from one day to another. */
export async function accountOf(
  tx: TenantTransaction,
  userId: string,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): Promise<TimeAccountView> {
  const { summing: _, ...account } = await accountOfFile(
    tx,
    await personOfUser(tx, userId),
    userId,
    from,
    to,
    today,
  )
  const { carriedThrough } = account

  // Of a day summed up nothing is told: one with hours agreed and none
  // recorded would be one whose sickness is gone.
  return carriedThrough === null
    ? account
    : {
        ...account,
        days: account.days.map((day) =>
          day.on <= carriedThrough ? { ...day, targetMinutes: 0, workedMinutes: 0 } : day,
        ),
      }
}

/**
 * The account of a file, also of one without an access: nobody records time
 * for it then, and what was agreed is known all the same (#348).
 */
export async function accountOfFile(
  tx: TenantTransaction,
  person: {
    readonly id: PersonId
    readonly joinedOn: IsoDate | null
    readonly leftOn: IsoDate | null
  } | null,
  userId: string | null,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): Promise<
  TimeAccountView & {
    /** What a sum of `balanceBeforeMinutes` keeps beside it. */
    readonly summing: {
      /** The change number of the youngest record of time this account has. */
      readonly entriesUntil: number | null
      /** What was worked in it, by whoever signs in with this account. */
      readonly workedMinutes: number
      /** Whether the sum there is holds time of this account that is recorded nowhere any more. */
      readonly holdsWhatIsGone: boolean
    }
  }
> {
  const times = person === null ? [] : ((await timesOf(tx, [person.id])).get(person.id) ?? [])
  const startsOn = person === null ? null : accountStart(times, person.joinedOn)
  const leftOn = person?.leftOn ?? null
  const until = countedUntil(startsOn, leftOn, today)
  const setting = await holidaySettingOf(tx)
  const [kept] =
    person === null || startsOn === null
      ? []
      : await tx
          .select({
            through: timeAccountCarries.throughDay,
            minutes: timeAccountCarries.balanceMinutes,
            worked: timeAccountCarries.workedMinutes,
            userId: timeAccountCarries.userId,
            entriesUntil: timeAccountCarries.entriesUntil,
          })
          .from(timeAccountCarries)
          .where(eq(timeAccountCarries.personId, person.id))
  // An account that begins only after it, as for somebody who came back, has nothing of it.
  const carry =
    kept !== undefined && startsOn !== null && kept.through >= startsOn ? kept : undefined
  const carriedThrough = (carry?.through ?? null) as IsoDate | null
  // From the beginning of the account or where it was summed up to, for where
  // it stands, to the later of the last day asked for and the last day counted.
  const begins = carriedThrough === null ? startsOn : addDays(carriedThrough, 1)
  const first = begins !== null && begins < from ? begins : from
  const last = until !== null && until > to ? until : to
  const away =
    person === null || startsOn === null ? [] : await absencesBetween(tx, [person.id], first, last)
  const entries =
    startsOn === null || userId === null
      ? []
      : await tx
          .select({
            id: timeEntries.id,
            kind: timeEntries.kind,
            startedAt: timeEntries.startedAt,
            endedAt: timeEntries.endedAt,
            correctsEntryId: timeEntries.correctsEntryId,
            withdrawn: timeEntries.withdrawn,
            sequence: timeEntries.changeSequence,
          })
          .from(timeEntries)
          .where(and(eq(timeEntries.userId, userId), isNull(timeEntries.deletedAt)))
  // As for the wages: what was recorded outside the employment takes no time from
  // an entry within it. What a correction replaced is gone all the same.
  const workedOf = (recorded: typeof entries) =>
    workedByDay(
      effectiveEntries(recorded).filter(({ startedAt }) => {
        const on = berlinDay(startedAt)
        const joinedOn = person?.joinedOn ?? null

        return (joinedOn === null || on >= joinedOn) && (leftOn === null || on <= leftOn)
      }),
    )
  const days = accountDays({
    times,
    away,
    isHoliday: holidaysOf(setting),
    worked: workedOf(entries),
    startsOn,
    leftOn,
    until,
    carriedThrough,
    from: first,
    to: last,
  })

  // Recorded or corrected after the account was summed up, time of a day before
  // is in no sum: what it changes goes on top, for the days the account counts.
  // What was deleted since is in neither of the two and changes nothing. The time
  // in the sum is that of one account to sign in with: a file that has another by
  // now, or none, counts the time of that one instead, as it does without a sum.
  const summedUp = (of: typeof entries) =>
    [...workedOf(of)].reduce(
      (sum, [on, minutes]) =>
        carriedThrough !== null &&
        startsOn !== null &&
        until !== null &&
        on >= startsOn &&
        on <= until &&
        on <= carriedThrough
          ? sum + minutes
          : sum,
      0,
    )
  const inSum = carry !== undefined && carry.userId === userId ? carry : undefined
  const stillRecorded = summedUp(
    entries.filter((entry) => entry.sequence <= (inSum?.entriesUntil ?? -1)),
  )
  const carriedWorked = (inSum?.worked ?? 0) + summedUp(entries) - stillRecorded
  const carried = carry === undefined ? 0 : carry.minutes - carry.worked + carriedWorked

  // Paid out of a month, overtime leaves the account at its end (#348).
  const payouts =
    person === null
      ? []
      : (
          await tx
            .select({ month: overtimePayouts.month, minutes: overtimePayouts.minutes })
            .from(overtimePayouts)
            .where(and(eq(overtimePayouts.personId, person.id), gt(overtimePayouts.minutes, 0)))
        )
          .map((row) => ({
            month: row.month.slice(0, 7),
            leftOn: lastDayOf(row.month as IsoDate),
            minutes: row.minutes,
          }))
          // What left the account before it was summed up is in the sum.
          .filter((row) => carriedThrough === null || row.leftOn > carriedThrough)
  const paidOut = (counts: (leftOn: IsoDate) => boolean) =>
    payouts.reduce((sum, each) => (counts(each.leftOn) ? sum + each.minutes : sum), 0)
  const before = balanceOf(days.filter((day) => day.on < from))

  return {
    hasFile: person !== null,
    summing: {
      // Not by `Math.max` of all of them, which takes only so many.
      entriesUntil: entries.reduce<number | null>(
        (youngest, { sequence }) =>
          youngest === null || sequence > youngest ? sequence : youngest,
        null,
      ),
      workedMinutes: carriedWorked + before.workedMinutes,
      holdsWhatIsGone: inSum !== undefined && inSum.worked !== stillRecorded,
    },
    startsOn,
    countedUntil: until,
    carriedThrough,
    state: setting?.state ?? null,
    balanceBeforeMinutes: carried + before.balanceMinutes - paidOut((on) => on < from),
    balanceMinutes: carried + balanceOf(days).balanceMinutes - paidOut(() => true),
    paidOut: payouts
      .filter((each) => each.leftOn >= from && each.leftOn <= to)
      .map(({ month, minutes }) => ({ month, minutes })),
    days: days.filter((day) => day.on >= from && day.on <= to),
  }
}

type Carry = typeof timeAccountCarries.$inferInsert

/** A file whose account began by a day and is not summed up to it yet, its sum joined. */
function notSummedUpTo(through: IsoDate) {
  return and(
    isNull(people.deletedAt),
    or(isNull(timeAccountCarries.id), lt(timeAccountCarries.throughDay, through)),
    or(isNull(people.joinedOn), lte(people.joinedOn, through)),
    sql`exists (select 1 from ${workingTimes} w
                 where w.person_id = ${people.id} and w.deleted_at is null
                   and w.valid_from <= ${through})`,
  )
}

/**
 * Whether the accounts of a business are to be summed up to a new month
 * without a deletion: where records of its staff go by themselves, or went
 * before. A file entered in the month waits for the next one, so that the hours
 * agreed can still be put right.
 */
export async function accountsToCarry(tx: TenantTransaction, today: IsoDate): Promise<boolean> {
  const through = carryThrough(today)
  const found = await tx
    .select({ id: people.id })
    .from(people)
    .leftJoin(timeAccountCarries, eq(timeAccountCarries.personId, people.id))
    .where(
      and(
        notSummedUpTo(through),
        sql`not exists (select 1 from time_account_carries where through_day >= ${through})`,
        sql`(exists (select 1 from time_account_carries)
             or exists (select 1 from erasure_automations where kind::text in ('sickness', 'staff_year')))`,
      ),
    )
    .limit(1)

  return found.length > 0
}

/**
 * Sums the accounts of the business up before a sickness or a year of somebody
 * goes (#1329), everybody's to the same day, so that none stands out. Done
 * once for that day, it costs a look; whose time goes is summed up again, for
 * what was recorded since or by another account. The time of a file without an
 * account goes on being that of the one it had: should it get it back, it is
 * all there. So does the sum of a file that has another one by now, as long as
 * it holds time of the one before that is recorded nowhere any more; only a
 * year of the new one going with the file makes the sum its own. The files are
 * held first, each in the
 * order of their keys: a row that names one waits for the deletion of a file,
 * and would otherwise do so with the counter of the business in hand, which
 * the first sum written takes: they are all worked out before it. The lock
 * of the payroll (`holdExports`) is held by then: another deletion that sums up
 * waits for it, and so does overtime paid out.
 */
export async function carryAccounts(
  tx: TenantTransaction,
  tenantId: TenantId,
  today: IsoDate,
  waiting: 'wait' | 'give up',
  /** Whose records go. */
  whose: readonly string[] = [],
): Promise<void> {
  const through = carryThrough(today)
  const missing = tx
    .select({
      id: people.id,
      userId: people.userId,
      summedUpFor: timeAccountCarries.userId,
      summedUpTo: timeAccountCarries.throughDay,
      joinedOn: people.joinedOn,
      leftOn: people.leftOn,
    })
    .from(people)
    .leftJoin(timeAccountCarries, eq(timeAccountCarries.personId, people.id))
    .where(
      or(
        notSummedUpTo(through),
        and(isNull(people.deletedAt), sql`${people.id} = any(${idArray(whose)})`),
      ),
    )
    .orderBy(asc(people.id))
    .for('key share', waiting === 'wait' ? { of: people } : { of: people, noWait: true })

  const sums: {
    readonly personId: PersonId
    readonly sum: Omit<Carry, 'tenantId' | 'personId'>
  }[] = []

  for (const file of await missing) {
    // A deletion that began before midnight and waited for the pass of the new
    // month finds the sum further on than its own day: it never goes back.
    const until =
      file.summedUpTo !== null && file.summedUpTo > through ? (file.summedUpTo as IsoDate) : through
    const accountWith = (userId: string | null) =>
      accountOfFile(
        tx,
        {
          id: file.id,
          joinedOn: file.joinedOn as IsoDate | null,
          leftOn: file.leftOn as IsoDate | null,
        },
        userId,
        addDays(until, 1),
        addDays(until, 1),
        today,
      )
    let userId = file.userId ?? file.summedUpFor
    let account = await accountWith(userId)

    if (file.summedUpFor !== null && file.summedUpFor !== userId && !whose.includes(file.id)) {
      const before = await accountWith(file.summedUpFor)

      if (before.summing.holdsWhatIsGone) {
        userId = file.summedUpFor
        account = before
      }
    }

    if (account.startsOn !== null && account.startsOn <= until) {
      sums.push({
        personId: file.id,
        sum: {
          throughDay: until,
          balanceMinutes: account.balanceBeforeMinutes,
          workedMinutes: account.summing.workedMinutes,
          userId,
          entriesUntil: account.summing.entriesUntil,
        },
      })
    }
  }

  for (const { personId, sum } of sums) {
    await tx
      .insert(timeAccountCarries)
      .values({ tenantId, personId, ...sum })
      .onConflictDoUpdate({
        target: [timeAccountCarries.tenantId, timeAccountCarries.personId],
        set: sum,
      })
  }
}
