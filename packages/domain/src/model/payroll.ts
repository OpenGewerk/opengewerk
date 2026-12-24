import {
  addDays,
  type IsoDate,
  type WeekdayMinutes,
  type WorkingTime,
  workingTimeOn,
} from '@opengewerk/platform-domain'

import { type Absence, type AbsenceKind, type AbsenceSpan, halvesCovered } from './absence.js'
import { weekdayOf } from './appointment.js'
import { daysFrom } from './holiday.js'
import { type AccountDay, agreedMinutesOn, minutesOfHalves } from './time-account.js'
import {
  type AwayDay,
  type SupplementRow,
  supplementKinds,
  supplementLabels,
} from './wage-month.js'

/**
 * What the payroll of a month needs from OpenGewerk (#348, Feature-Gliederung
 * 4.4 and 4.9): for each person the hours by kind of pay, the days of leave,
 * sickness and holidays, and the allowance for days away. Nothing here is an
 * amount of pay, apart from the allowance, which the business sets itself.
 *
 * Whoever is paid by the hour and has an account of time is paid the agreed
 * hours of the month, and what was worked beyond them stays on the account
 * until somebody has it paid out. Without agreed hours there is no account,
 * and what was recorded is paid.
 */

export const payrollPrograms = ['lodas', 'lohn_und_gehalt', 'csv'] as const

export type PayrollProgram = (typeof payrollPrograms)[number]

export function isPayrollProgram(value: unknown): value is PayrollProgram {
  return payrollPrograms.some((program) => program === value)
}

export const payrollProgramLabel: Readonly<Record<PayrollProgram, string>> = {
  lodas: 'DATEV LODAS',
  lohn_und_gehalt: 'DATEV Lohn und Gehalt',
  csv: 'Tabelle (CSV)',
}

export const payrollKinds = [
  'work',
  'overtime',
  'vacation',
  'education_leave',
  'sickness',
  'public_holiday',
  ...supplementKinds,
  'allowance_free',
  'allowance_taxed',
] as const

export type PayrollKind = (typeof payrollKinds)[number]

export const payrollKindLabel: Readonly<Record<PayrollKind, string>> = {
  work: 'Arbeitszeit',
  overtime: 'Überstunden, ausgezahlt',
  vacation: 'Urlaub',
  education_leave: 'Bildungsurlaub',
  sickness: 'Krankheit',
  public_holiday: 'Feiertag, frei',
  night: `Zuschlag ${supplementLabels.night}`,
  night_late: `Zuschlag ${supplementLabels.night_late}`,
  sunday: `Zuschlag ${supplementLabels.sunday}`,
  holiday: `Zuschlag ${supplementLabels.holiday}`,
  high_holiday: `Zuschlag ${supplementLabels.high_holiday}`,
  emergency: `Zuschlag ${supplementLabels.emergency}`,
  allowance_free: 'Auslöse, steuerfrei',
  allowance_taxed: 'Auslöse, steuerpflichtig',
}

/**
 * One line of a person's month. A day of leave, a sickness and a holiday have
 * a line for each day, because the payroll asks for the days; the rest is the
 * sum of the month. Of a difference to what was delivered, every number may
 * be below nothing.
 */
export interface PayrollLine {
  readonly kind: PayrollKind
  readonly on: IsoDate | null
  /** What a supplement pays, so that two rates in one month stay apart. */
  readonly basisPoints: number | null
  /**
   * What of it stays free of tax: one rate can have two shares, a Sunday at
   * night more than a Sunday by day, and the payroll has to know both.
   */
  readonly taxFreeBasisPoints: number | null
  readonly minutes: number
  readonly halfDays: number
  readonly cents: number
  /**
   * One for a line that is there, and below nothing in a difference for one that
   * is gone: a day of a sickness nobody works has nothing else to tell.
   */
  readonly count: number
}

const line = (kind: PayrollKind, values: Partial<Omit<PayrollLine, 'kind'>>): PayrollLine => ({
  kind,
  on: null,
  basisPoints: null,
  taxFreeBasisPoints: null,
  minutes: 0,
  halfDays: 0,
  cents: 0,
  count: 1,
  ...values,
})

type Week = Pick<WorkingTime, 'validFrom' | WeekdayMinutes> & {
  readonly deletedAt: Date | string | null
}

type Away = Pick<Absence, 'kind' | 'state'> & AbsenceSpan

/**
 * The hours of a month that are paid as work: the agreed ones of the days the
 * account of time is open, and what was recorded on days outside of it, before
 * the first agreed hours or without any.
 */
export function paidWorkMinutes(days: readonly AccountDay[], recordedMinutes: number): number {
  const target = days.reduce((sum, day) => sum + day.targetMinutes, 0)
  const onAccount = days.reduce((sum, day) => sum + day.workedMinutes, 0)

  return target + Math.max(0, recordedMinutes - onAccount)
}

/** The lines of one person for a month, out of what the rest of OpenGewerk works out. */
export function payrollLinesOf(input: {
  readonly days: { readonly from: IsoDate; readonly to: IsoDate }
  /** Paid a salary: neither the hours worked nor a holiday is told to the payroll. */
  readonly salaried: boolean
  readonly times: readonly Week[]
  readonly away: readonly Away[]
  readonly isHoliday: (on: IsoDate) => boolean
  /** What is paid as work, by `paidWorkMinutes`. */
  readonly workMinutes: number
  readonly payoutMinutes: number
  readonly supplements: readonly SupplementRow[]
  readonly daysAway: readonly AwayDay[]
}): PayrollLine[] {
  const found: PayrollLine[] = []

  if (!input.salaried && input.workMinutes > 0) {
    found.push(line('work', { minutes: input.workMinutes }))
  }

  if (input.payoutMinutes > 0) {
    found.push(line('overtime', { minutes: input.payoutMinutes }))
  }

  // After somebody left there are no days any more, but overtime may still be paid.
  for (const on of input.days.from > input.days.to
    ? []
    : daysFrom(input.days.from, input.days.to)) {
    found.push(...dayOff(on, input))
  }

  const supplements = new Map<string, PayrollLine>()

  for (const row of input.supplements) {
    const key = `${row.kind} ${String(row.basisPoints)} ${String(row.taxFreeBasisPoints)}`

    supplements.set(
      key,
      line(row.kind, {
        basisPoints: row.basisPoints,
        taxFreeBasisPoints: row.taxFreeBasisPoints,
        minutes: (supplements.get(key)?.minutes ?? 0) + row.minutes,
      }),
    )
  }

  const paid = input.daysAway.reduce((sum, each) => sum + each.paidCents, 0)
  const free = input.daysAway.reduce((sum, each) => sum + each.taxFreeCents, 0)

  return [
    ...found,
    ...supplements.values(),
    ...(free > 0 ? [line('allowance_free', { cents: free })] : []),
    ...(paid > free ? [line('allowance_taxed', { cents: paid - free })] : []),
  ]
}

/**
 * The lines of a day off. On a public holiday the holiday is paid and nothing
 * else, also to somebody on leave or sick (section 4 (2) EFZG, section 3 (2)
 * BUrlG). A sickness takes a half of the day before leave does (section 9
 * BUrlG), and it is told for a day without work as well, because the payroll
 * needs it without a gap: also for a holiday in it, without hours beside the
 * line of the holiday. A salary pays the holiday already, so that its line is
 * only there beside a sickness, which it tells apart: with its hours, as each
 * day of a sickness somebody would have worked on (DATEV, rules for its calendar).
 * Half a day of one makes no holiday a sick day: nobody goes home sick from a day
 * without work, and the other half would be told as sickness, too.
 *
 * Where no hours are agreed at all, nothing says how many a day off is worth.
 * Its days are told without any, whole or half as they are, leave on every day
 * but Sundays and holidays (section 3 (2) BUrlG), and `daysWithoutAgreedHours`
 * finds them for a note.
 */
function dayOff(
  on: IsoDate,
  input: {
    readonly salaried: boolean
    readonly times: readonly Week[]
    readonly away: readonly Away[]
    readonly isHoliday: (on: IsoDate) => boolean
    readonly workMinutes: number
  },
): PayrollLine[] {
  const agreed = agreedMinutesOn(input.times, on)
  const isHoliday = input.isHoliday(on)

  // Sunday is the sixth day after Monday.
  const unknown = workingTimeOn(input.times, on) === null && weekdayOf(on) !== 6
  const covers = (kind: AbsenceKind) => {
    const spans = input.away
      .filter((each) => each.kind === kind && each.state === 'approved')
      .map((each) => halvesCovered(each, on))

    return {
      morning: spans.some((each) => each.morning),
      afternoon: spans.some((each) => each.afternoon),
    }
  }
  const found: PayrollLine[] = []
  const left = { morning: true, afternoon: true }

  for (const kind of ['sickness', 'vacation', 'education_leave'] as const) {
    const own = covers(kind)
    const taken = {
      morning: left.morning && own.morning,
      afternoon: left.afternoon && own.afternoon,
    }
    const halves = (taken.morning ? 1 : 0) + (taken.afternoon ? 1 : 0)

    if (halves === 0) {
      continue
    }

    if (!isHoliday && (agreed > 0 || unknown)) {
      found.push(line(kind, { on, minutes: minutesOfHalves(agreed, taken), halfDays: halves }))
    } else if (kind === 'sickness' && (halves === 2 || !isHoliday)) {
      found.push(line(kind, { on }))
    }

    left.morning &&= !taken.morning
    left.afternoon &&= !taken.afternoon
  }

  // Of somebody who was there that month, or on leave: a file alone is no work to pay for.
  const away = !left.morning || !left.afternoon || input.workMinutes > 0

  if (!isHoliday || !(agreed > 0 || (unknown && away))) {
    return found
  }

  if (input.salaried && found.length === 0) {
    return found
  }

  // All there is beside it is the sickness it falls into.
  return [line('public_holiday', { on, minutes: agreed, halfDays: 2 }), ...found]
}

/**
 * The days off of a month that have no hours because none were agreed on them,
 * and not because nobody works on such a day of the week. Of months before,
 * those a difference tells something of, by what they are now: agreed hours
 * that are gone since leave a day without any, though its line was there before.
 */
export function daysWithoutAgreedHours(
  times: readonly Week[],
  lines: readonly PayrollLine[],
  corrections: readonly {
    readonly lines: readonly PayrollLine[]
    readonly now: readonly PayrollLine[]
  }[] = [],
): IsoDate[] {
  const changed = corrections.flatMap((each) =>
    each.now.filter((now) => each.lines.some((own) => keyOf(own) === keyOf(now))),
  )
  const days = [...lines, ...changed].flatMap(({ on, minutes }) =>
    on !== null && minutes === 0 && workingTimeOn(times, on) === null ? [on] : [],
  )

  return [...new Set(days)].toSorted()
}

const keyOf = (each: PayrollLine): string =>
  [each.kind, each.on ?? '', each.basisPoints ?? '', each.taxFreeBasisPoints ?? ''].join(' ')

/** Lines of one month added up, line by line: what was delivered for it in all. */
export function addedLines(lines: readonly PayrollLine[]): PayrollLine[] {
  const sums = new Map<string, PayrollLine>()

  for (const each of lines) {
    const before = sums.get(keyOf(each))

    sums.set(
      keyOf(each),
      before === undefined
        ? each
        : {
            ...before,
            minutes: before.minutes + each.minutes,
            halfDays: before.halfDays + each.halfDays,
            cents: before.cents + each.cents,
            count: before.count + each.count,
          },
    )
  }

  return [...sums.values()]
}

/** What a month is in all after its differences: without the lines that are gone. */
export function standingLines(lines: readonly PayrollLine[]): PayrollLine[] {
  return addedLines(lines).filter((each) => each.count > 0)
}

/**
 * What a month is now against what was delivered for it: the lines to deliver
 * later, each as a difference. Nothing where both are the same.
 */
export function correctionOf(
  now: readonly PayrollLine[],
  delivered: readonly PayrollLine[],
): PayrollLine[] {
  return addedLines([
    ...now,
    ...delivered.map((each) => ({
      ...each,
      minutes: 0 - each.minutes,
      halfDays: 0 - each.halfDays,
      cents: 0 - each.cents,
      count: 0 - each.count,
    })),
  ]).filter(
    (each) => each.minutes !== 0 || each.halfDays !== 0 || each.cents !== 0 || each.count !== 0,
  )
}

/** The month after another, `YYYY-MM`. */
export function monthAfter(month: string): string {
  return addDays(`${month}-28` as IsoDate, 4).slice(0, 7)
}

/**
 * What is paid out of one month at most. A line of DATEV holds 744 hours, those
 * of 31 days (Lohn und Gehalt, monthly entry); no other sum of a month comes near.
 */
const mostPayoutMinutes = 744 * 60

/** Why no overtime of this length can be paid out, or null. */
export function payoutProblem(minutes: unknown, balanceMinutes: number): string | null {
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0) {
    return 'Überstunden sind Stunden und Minuten, etwa 12:30.'
  }

  if (minutes > Math.max(0, balanceMinutes)) {
    return 'So viele Überstunden stehen zum Monatsende nicht auf dem Zeitkonto. Was in einem späteren Monat schon ausgezahlt ist, zählt mit.'
  }

  return minutes > mostPayoutMinutes
    ? 'Aus einem Monat gehen höchstens 744 Stunden hinaus, mehr nimmt DATEV in einer Zeile nicht an. Den Rest bitte aus einem anderen Monat auszahlen.'
    : null
}
