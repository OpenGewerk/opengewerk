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
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, gt, isNull, lt, or } from 'drizzle-orm'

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
  const { entriesUntil: _, ...account } = await accountOfFile(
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
): Promise<TimeAccountView & { readonly entriesUntil: number | null }> {
  const times = person === null ? [] : ((await timesOf(tx, [person.id])).get(person.id) ?? [])
  const startsOn = person === null ? null : accountStart(times, person.joinedOn)
  const leftOn = person?.leftOn ?? null
  const until = countedUntil(startsOn, leftOn, today)
  const setting = await holidaySettingOf(tx)
  const [carry] =
    person === null || startsOn === null
      ? []
      : await tx
          .select({
            through: timeAccountCarries.throughDay,
            minutes: timeAccountCarries.balanceMinutes,
            entriesUntil: timeAccountCarries.entriesUntil,
          })
          .from(timeAccountCarries)
          .where(eq(timeAccountCarries.personId, person.id))
  const carriedThrough = (carry?.through ?? null) as IsoDate | null
  // From the beginning of the account or where it was summed up to, for where
  // it stands, to the later of the last day asked for and the last day counted.
  const begins =
    startsOn !== null && carriedThrough !== null && carriedThrough >= startsOn
      ? addDays(carriedThrough, 1)
      : startsOn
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
  // What was deleted since is in neither of the two and changes nothing.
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
  const carried =
    carry === undefined
      ? 0
      : carry.minutes +
        summedUp(entries) -
        summedUp(
          entries.filter(
            (entry) => carry.entriesUntil !== null && entry.sequence <= carry.entriesUntil,
          ),
        )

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

  return {
    hasFile: person !== null,
    entriesUntil: entries.length === 0 ? null : Math.max(...entries.map((entry) => entry.sequence)),
    startsOn,
    countedUntil: until,
    carriedThrough,
    state: setting?.state ?? null,
    balanceBeforeMinutes:
      carried +
      balanceOf(days.filter((day) => day.on < from)).balanceMinutes -
      paidOut((on) => on < from),
    balanceMinutes: carried + balanceOf(days).balanceMinutes - paidOut(() => true),
    paidOut: payouts
      .filter((each) => each.leftOn >= from && each.leftOn <= to)
      .map(({ month, minutes }) => ({ month, minutes })),
    days: days.filter((day) => day.on >= from && day.on <= to),
  }
}

/**
 * Sums the accounts of the business up before a sickness or a year of somebody
 * goes (#1329), everybody's to the same day, so that none stands out. Done
 * once for that day, it costs a look. The files are held first, each in the
 * order of their keys: a row that names one waits for the deletion of a file,
 * and would otherwise do so with the counter of the business in hand. The lock
 * of the payroll (`holdExports`) is held by then: another deletion that sums up
 * waits for it, and so does overtime paid out.
 */
export async function carryAccounts(
  tx: TenantTransaction,
  tenantId: TenantId,
  today: IsoDate,
  waiting: 'wait' | 'give up',
): Promise<void> {
  const through = carryThrough(today)
  const missing = tx
    .select({
      id: people.id,
      userId: people.userId,
      joinedOn: people.joinedOn,
      leftOn: people.leftOn,
    })
    .from(people)
    .leftJoin(timeAccountCarries, eq(timeAccountCarries.personId, people.id))
    .where(
      and(
        isNull(people.deletedAt),
        or(isNull(timeAccountCarries.id), lt(timeAccountCarries.throughDay, through)),
      ),
    )
    .orderBy(asc(people.id))
    .for('key share', waiting === 'wait' ? { of: people } : { of: people, noWait: true })

  for (const file of await missing) {
    const account = await accountOfFile(
      tx,
      {
        id: file.id,
        joinedOn: file.joinedOn as IsoDate | null,
        leftOn: file.leftOn as IsoDate | null,
      },
      file.userId,
      addDays(through, 1),
      addDays(through, 1),
      today,
    )

    if (account.startsOn !== null && account.startsOn <= through) {
      const values = {
        throughDay: through,
        balanceMinutes: account.balanceBeforeMinutes,
        entriesUntil: account.entriesUntil,
      }

      await tx
        .insert(timeAccountCarries)
        .values({ tenantId, personId: file.id, ...values })
        .onConflictDoUpdate({
          target: [timeAccountCarries.tenantId, timeAccountCarries.personId],
          set: values,
        })
    }
  }
}
