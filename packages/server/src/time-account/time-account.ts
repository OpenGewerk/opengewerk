import {
  type AccountDay,
  accountDays,
  accountStart,
  addDays,
  balanceOf,
  berlinDay,
  countedUntil,
  effectiveEntries,
  type HolidaySetting,
  type IsoDate,
  monthAfter,
  type PersonId,
  workedByDay,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, gt, isNull } from 'drizzle-orm'

import {
  absencesBetween,
  holidaySettingOf,
  holidaysOf,
  personOfUser,
  timesOf,
} from '../absences/absences.js'
import { overtimePayouts, timeEntries } from '../database/schema/index.js'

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
  return accountOfFile(tx, await personOfUser(tx, userId), userId, from, to, today)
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
): Promise<TimeAccountView> {
  const times = person === null ? [] : ((await timesOf(tx, [person.id])).get(person.id) ?? [])
  const startsOn = person === null ? null : accountStart(times, person.joinedOn)
  const leftOn = person?.leftOn ?? null
  const until = countedUntil(startsOn, leftOn, today)
  const setting = await holidaySettingOf(tx)
  // From the beginning of the account, for where it stands, to the later of
  // the last day asked for and the last day counted.
  const first = startsOn !== null && startsOn < from ? startsOn : from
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
          })
          .from(timeEntries)
          .where(and(eq(timeEntries.userId, userId), isNull(timeEntries.deletedAt)))
  const days = accountDays({
    times,
    away,
    isHoliday: holidaysOf(setting),
    // As for the wages: what was recorded outside the employment takes no time from
    // an entry within it. What a correction replaced is gone all the same.
    worked: workedByDay(
      effectiveEntries(entries).filter(({ startedAt }) => {
        const on = berlinDay(startedAt)
        const joinedOn = person?.joinedOn ?? null

        return (joinedOn === null || on >= joinedOn) && (leftOn === null || on <= leftOn)
      }),
    ),
    startsOn,
    leftOn,
    until,
    from: first,
    to: last,
  })

  // Paid out of a month, overtime leaves the account at its end (#348).
  const payouts =
    person === null
      ? []
      : (
          await tx
            .select({ month: overtimePayouts.month, minutes: overtimePayouts.minutes })
            .from(overtimePayouts)
            .where(and(eq(overtimePayouts.personId, person.id), gt(overtimePayouts.minutes, 0)))
        ).map((row) => ({
          month: row.month.slice(0, 7),
          leftOn: lastDayOf(row.month as IsoDate),
          minutes: row.minutes,
        }))
  const paidOut = (counts: (leftOn: IsoDate) => boolean) =>
    payouts.reduce((sum, each) => (counts(each.leftOn) ? sum + each.minutes : sum), 0)

  return {
    hasFile: person !== null,
    startsOn,
    countedUntil: until,
    state: setting?.state ?? null,
    balanceBeforeMinutes:
      balanceOf(days.filter((day) => day.on < from)).balanceMinutes - paidOut((on) => on < from),
    balanceMinutes: balanceOf(days).balanceMinutes - paidOut(() => true),
    paidOut: payouts
      .filter((each) => each.leftOn >= from && each.leftOn <= to)
      .map(({ month, minutes }) => ({ month, minutes })),
    days: days.filter((day) => day.on >= from && day.on <= to),
  }
}
