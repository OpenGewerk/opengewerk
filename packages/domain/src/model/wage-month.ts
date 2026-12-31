import {
  addDays,
  berlinClock,
  berlinInstant,
  type IsoDate,
  ruleDayIn,
  type RuleSet,
} from '@opengewerk/platform-domain'

import {
  countedOnce,
  effectiveEntries,
  minutesOfPiece,
  type TimeEntryKind,
  type TimePiece,
} from './time-entry.js'

/**
 * What a month of somebody's recorded time brings beside the wage itself
 * (#347, Feature-Gliederung 4.4): the supplements for nights, Sundays, public
 * holidays and emergency calls, and the days away with the allowance for meals
 * and what the business pays for them. Prepared here and paid by the payroll
 * of whoever does it (#348).
 *
 * The business says what it pays (`WagePolicy`); the law says how much of it
 * stays free of tax (rule package "wage-supplements"). How much somebody earns
 * OpenGewerk does not know, so the limits on the hourly wage are for the
 * payroll to keep.
 */

/** What the business pays, as it is set on a day. Nothing set is nothing paid. */
export interface WagePolicy {
  readonly nightBasisPoints: number
  /**
   * From midnight to four, where the work began before midnight. Where the business
   * sets none of its own, whoever reads the settings gives the one of the night.
   */
  readonly nightLateBasisPoints: number
  readonly sundayBasisPoints: number
  readonly holidayBasisPoints: number
  /** Christmas and the 1st of May. */
  readonly highHolidayBasisPoints: number
  /**
   * Whether the afternoons of the 24th and the 31st of December are paid as
   * Christmas and as a holiday. The law takes them as such for what stays free
   * of tax alone; they are no holidays, and not every contract pays for them.
   */
  readonly eves: boolean
  readonly emergencyBasisPoints: number
  /** The night of the business, which an agreement may begin later than the law. */
  readonly nightFrom: number
  readonly nightUntil: number
  /** Where several fall together, the highest alone rather than their sum. */
  readonly onlyHighest: boolean
  /** For a day away without a night there, and for each day of a journey with one. */
  readonly awayDayCents: number
  readonly awayNightCents: number
}

/** What is wrong with a setting of the supplements, as a sentence, or null. */
export function wageParameterProblem(key: string, value: number): string | null {
  if (!Number.isInteger(value) || value < 0) {
    return 'Ein Zuschlag und eine Auslöse sind ganze Zahlen ab null.'
  }

  // The night goes over midnight; the hours between are found by that.
  if (key === 'wage.night_from_minute' && (value < 12 * 60 || value >= 24 * 60)) {
    return 'Die Nacht beginnt zwischen 12:00 und 23:59 Uhr.'
  }

  // Before the earliest beginning, or the whole day was night.
  if (key === 'wage.night_until_minute' && value >= 12 * 60) {
    return 'Die Nacht endet vor 12:00 Uhr.'
  }

  // The hour from two to three is there twice in October and not at all in March.
  if (key === 'wage.night_until_minute' && value >= 2 * 60 && value < 3 * 60) {
    return 'Die Nacht endet nicht zwischen 2:00 und 3:00 Uhr, diese Stunde gibt es bei der Zeitumstellung doppelt oder gar nicht.'
  }

  if (key.endsWith('_basis_points') && value > 50_000) {
    return 'Ein Zuschlag liegt zwischen 0 und 500 %.'
  }

  if (key.endsWith('_cents') && value > 100_000) {
    return 'Eine Auslöse liegt bei höchstens 1.000 € am Tag.'
  }

  return null
}

export const supplementKinds = [
  'night',
  'night_late',
  'sunday',
  'holiday',
  'high_holiday',
  'emergency',
] as const

export type SupplementKind = (typeof supplementKinds)[number]

export const supplementLabels: Readonly<Record<SupplementKind, string>> = {
  night: 'Nacht',
  night_late: 'Nacht, 0 bis 4 Uhr',
  sunday: 'Sonntag',
  holiday: 'Feiertag',
  high_holiday: 'Weihnachten und 1. Mai',
  emergency: 'Notdienst',
}

/** Time with one supplement: what it pays on top of the wage, and how much of that is free of tax. */
export interface SupplementRow {
  readonly kind: SupplementKind
  readonly basisPoints: number
  readonly taxFreeBasisPoints: number
  readonly minutes: number
}

/** An entry as the month reads it, with what its job says. */
export interface WageEntry {
  readonly id?: unknown
  readonly kind: TimeEntryKind
  readonly startedAt: Date | string
  readonly endedAt: Date | string
  readonly correctsEntryId?: unknown
  readonly withdrawn?: unknown
  /** The job it was for, which is away from the business. */
  readonly jobId: string | null
  /** Where the job is, for the three months at one place. */
  readonly siteId: string | null
  /** Whether that is abroad: a break says so as well, which is no visit there. */
  readonly abroad?: boolean
  /** Whether the job was an emergency call (#293). */
  readonly emergency: boolean
}

/**
 * The longest gap that still belongs to one stretch of work. Longer, and
 * somebody was at home in between: the next entry begins anew.
 */
export const longestGapMinutes = 120

interface Span {
  readonly start: number
  readonly end: number
}

interface Stretch extends Span {
  readonly entries: readonly WageEntry[]
}

const minuteMs = 60_000

/** How long at least one of the spans runs: where two entries overlap, the time is there once. */
function coveredBy(spans: readonly Span[]): number {
  let sum = 0
  let until = -Infinity

  for (const { start, end } of spans.toSorted((left, right) => left.start - right.start)) {
    sum += Math.max(0, end - Math.max(start, until))
    until = Math.max(until, end)
  }

  return sum
}

/** Where in a sorted list something begins to hold, which holds for all after it, too. */
function firstWhere<Each>(all: readonly Each[], holds: (each: Each) => boolean): number {
  let from = 0
  let to = all.length

  while (from < to) {
    const middle = Math.floor((from + to) / 2)
    const each = all[middle]

    if (each !== undefined && holds(each)) {
      to = middle
    } else {
      from = middle + 1
    }
  }

  return from
}

/**
 * The entries that count, joined where no more than `longestGapMinutes` lies
 * between them, each stretch by when they begin. Nothing limits how many
 * entries a day has: what is asked of them here goes through them once, not
 * once for each of them.
 */
function stretchesOf(entries: readonly WageEntry[]): Stretch[] {
  const joined: { start: number; end: number; entries: WageEntry[] }[] = []

  for (const entry of effectiveEntries(entries).toSorted(
    (left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime(),
  )) {
    const start = new Date(entry.startedAt).getTime()
    const end = new Date(entry.endedAt).getTime()
    const last = joined.at(-1)

    if (last !== undefined && start - last.end <= longestGapMinutes * minuteMs) {
      last.end = Math.max(last.end, end)
      last.entries.push(entry)
    } else {
      joined.push({ start, end, entries: [entry] })
    }
  }

  return joined
}

const dayOf = (at: number): IsoDate => berlinClock(new Date(at)).day

/** The days a span touches, its last moment not counted as a day of its own. */
function daysOf({ start, end }: Span): IsoDate[] {
  const days: IsoDate[] = []

  for (let on = dayOf(start); on <= dayOf(end - 1); on = addDays(on, 1)) {
    days.push(on)
  }

  return days
}

const feastSundays = new Set(['holiday.easter_sunday', 'holiday.whit_sunday'])

/**
 * Easter Sunday and Whit Sunday: holidays of the law only in Brandenburg, and
 * for what is free of tax everywhere (R 3b (3) LStR).
 */
function isFeastSunday(rules: RuleSet, on: IsoDate): boolean {
  return rules
    .all()
    .some(
      (record) => feastSundays.has(record.key) && ruleDayIn(record, Number(on.slice(0, 4))) === on,
    )
}

type DayKind = 'sunday' | 'holiday' | 'high_holiday'

const weekdayOf = (on: IsoDate): number => new Date(`${on}T00:00:00Z`).getUTCDay()

/**
 * The supplements of the time recorded, by what they pay and what of it is
 * free of tax, for the days asked for. A break is no work and gets none. Where
 * two entries overlap, the time is paid once, as an emergency call if one is.
 */
export function supplementsOf(
  entries: readonly WageEntry[],
  days: { readonly from: IsoDate; readonly to: IsoDate },
  policyOn: (on: IsoDate) => WagePolicy,
  rules: RuleSet,
  /** Whether a day is a holiday where an entry was worked (section 3b (2) sentence 4 EStG). */
  isHoliday: (on: IsoDate, entry: WageEntry) => boolean,
): SupplementRow[] {
  const found = new Map<string, SupplementRow>()
  // The marks of a day are the same for each of its entries, and worked out once.
  const instants = new Map<string, number>()
  const instantOf = (on: IsoDate, minute: number): number => {
    const key = `${on} ${String(minute)}`
    const known = instants.get(key) ?? berlinInstant(on, minute).getTime()

    instants.set(key, known)

    return known
  }

  // So is what a day is.
  const feasts = new Map<IsoDate, boolean>()
  const isFeast = (on: IsoDate): boolean => {
    const known = feasts.get(on) ?? isFeastSunday(rules, on)

    feasts.set(on, known)

    return known
  }

  for (const stretch of stretchesOf(entries)) {
    // The work began with its first entry that is no break (section 3b (3) EStG).
    const first = stretch.entries.find((entry) => entry.kind !== 'break')

    if (first === undefined) {
      continue
    }

    const began = dayOf(new Date(first.startedAt).getTime())
    const nights = new Map<IsoDate, boolean>()
    // More stays free of tax up to four only where work of the night, not of the
    // evening before it, was done before midnight (section 3b (3) no. 1 EStG).
    const nightBegunBefore = (on: IsoDate): boolean => {
      const known = nights.get(on)

      if (known !== undefined) {
        return known
      }

      const from = instantOf(
        addDays(on, -1),
        Number(rules.valueAt('wage.night_from', 'minutes', on)),
      )
      const midnight = instantOf(on, 0)
      const begun = stretch.entries.some(
        (entry) =>
          entry.kind !== 'break' &&
          new Date(entry.startedAt).getTime() < midnight &&
          new Date(entry.endedAt).getTime() > from,
      )

      nights.set(on, begun)

      return begun
    }

    for (const piece of countedOnce(stretch.entries, (each) => each.emergency)) {
      const { entry } = piece

      for (const on of daysOf(piece)) {
        if (on < days.from || on > days.to) {
          continue
        }

        for (const part of partsOf(
          piece,
          on,
          policyOn(on),
          rules,
          (day) => isHoliday(day, entry),
          isFeast,
          began < on,
          nightBegunBefore(on),
          instantOf,
        )) {
          for (const row of rowsOf(part, entry.emergency, policyOn(on))) {
            const key = [row.kind, row.basisPoints, row.taxFreeBasisPoints].join(' ')

            found.set(key, {
              ...row,
              minutes: (found.get(key)?.minutes ?? 0) + part.minutes,
            })
          }
        }
      }
    }
  }

  return [...found.values()].toSorted(
    (left, right) =>
      supplementKinds.indexOf(left.kind) - supplementKinds.indexOf(right.kind) ||
      right.basisPoints - left.basisPoints ||
      right.taxFreeBasisPoints - left.taxFreeBasisPoints,
  )
}

/** A part of a day in which nothing changes: what the business pays by, and what the law takes as free. */
interface Part {
  readonly minutes: number
  readonly night: 'night' | 'night_late' | null
  /** All the day is, a holiday on a Sunday both: the one that pays more counts. */
  readonly dayKinds: readonly DayKind[]
  readonly freeNight: number
  readonly freeDay: number
}

function partsOf(
  span: Omit<TimePiece<unknown>, 'entry'>,
  on: IsoDate,
  policy: WagePolicy,
  rules: RuleSet,
  isHoliday: (on: IsoDate) => boolean,
  isFeast: (on: IsoDate) => boolean,
  begunBefore: boolean,
  nightBegunBefore: boolean,
  instantOf: (on: IsoDate, minute: number) => number,
): Part[] {
  const rule = (key: string, unit: 'minutes' | 'basis_points') =>
    Number(rules.valueAt(`wage.${key}`, unit, on))
  const lawNight = { from: rule('night_from', 'minutes'), until: rule('night_until', 'minutes') }
  const lateUntil = rule('night_late_until', 'minutes')
  const eve = rule('eve_from', 'minutes')
  const within = (minute: number, night: { from: number; until: number }) =>
    minute >= night.from || minute < night.until
  const kindAt = (day: IsoDate, minute: number, eves: boolean): DayKind | null => {
    const date = day.slice(5)
    const afternoon = eves && minute >= eve

    return date === '12-25' ||
      date === '12-26' ||
      date === '05-01' ||
      (date === '12-24' && afternoon)
      ? 'high_holiday'
      : isHoliday(day) || (date === '12-31' && afternoon)
        ? 'holiday'
        : weekdayOf(day) === 0
          ? 'sunday'
          : null
  }
  // A Sunday stays one where it is a holiday too, for a business that pays less for those.
  const kindsAt = (day: IsoDate, minute: number): readonly DayKind[] => {
    const kind = kindAt(day, minute, policy.eves)

    return kind === null
      ? []
      : weekdayOf(day) === 0 && kind !== 'sunday'
        ? [kind, 'sunday']
        : [kind]
  }
  // Paid as a Sunday where no state has it as a holiday, and free of tax as one. The
  // eves are free of tax as the law has them, whatever the business pays for them.
  const freeOf = (day: IsoDate, minute: number) => {
    const kind = kindAt(day, minute, true)

    return kind === null
      ? 0
      : rule(`tax_free_${kind === 'sunday' && isFeast(day) ? 'holiday' : kind}`, 'basis_points')
  }
  const marks = [
    0,
    lateUntil,
    lawNight.until,
    policy.nightUntil,
    eve,
    lawNight.from,
    policy.nightFrom,
    1440,
  ]
    .filter((minute, index, all) => all.indexOf(minute) === index)
    .toSorted((left, right) => left - right)

  return marks.slice(0, -1).flatMap((minute, index) => {
    const start = Math.max(span.start, instantOf(on, minute))
    const until = marks[index + 1] ?? 1440
    const end = Math.min(
      span.end,
      until === 1440 ? instantOf(addDays(on, 1), 0) : instantOf(on, until),
    )
    const minutes = end <= start ? 0 : minutesOfPiece({ start, end, since: span.since })

    if (minutes === 0) {
      return []
    }

    // Begun before midnight, the work up to four still belongs to the day before.
    const late = begunBefore && minute < lateUntil
    const own = kindsAt(on, minute)
    const dayBefore = addDays(on, -1)
    const before = late ? kindsAt(dayBefore, 1439) : []
    const freeLate = nightBegunBefore && minute < lateUntil
    const freeBefore = freeLate ? freeOf(dayBefore, 1439) : 0
    const freeOwn = freeOf(on, minute)

    return [
      {
        minutes,
        night: within(minute, { from: policy.nightFrom, until: policy.nightUntil })
          ? late
            ? ('night_late' as const)
            : ('night' as const)
          : null,
        // The one with the higher share free of tax first, which is the one where both pay the same.
        dayKinds: freeBefore > freeOwn ? [...before, ...own] : [...own, ...before],
        freeNight: within(minute, lawNight)
          ? rule(freeLate ? 'tax_free_night_late' : 'tax_free_night', 'basis_points')
          : 0,
        freeDay: Math.max(freeBefore, freeOwn),
      },
    ]
  })
}

/**
 * What one part pays. Night and Sunday or holiday add up, and so do the
 * shares of them free of tax, also where one of the two alone is paid
 * (R 3b (3) LStR). A supplement for an emergency call is for the call and not
 * for the hour, and is taxed.
 */
function rowsOf(
  part: Part,
  emergency: boolean,
  policy: WagePolicy,
): Omit<SupplementRow, 'minutes'>[] {
  const paidFor: Readonly<Record<SupplementKind, number>> = {
    night: policy.nightBasisPoints,
    night_late: policy.nightLateBasisPoints,
    sunday: policy.sundayBasisPoints,
    holiday: policy.holidayBasisPoints,
    high_holiday: policy.highHolidayBasisPoints,
    emergency: policy.emergencyBasisPoints,
  }
  const [dayKind = null] = part.dayKinds.toSorted((left, right) => paidFor[right] - paidFor[left])
  const kinds = [part.night, dayKind, emergency ? ('emergency' as const) : null].filter(
    (kind) => kind !== null && paidFor[kind] > 0,
  ) as SupplementKind[]
  const highest = Math.max(0, ...kinds.map((kind) => paidFor[kind]))
  const paid = policy.onlyHighest
    ? kinds.filter((kind) => paidFor[kind] === highest).slice(0, 1)
    : kinds
  let free = part.freeNight + part.freeDay
  const freeOf = new Map<SupplementKind, number>()

  // Each by its own limit first, and what one leaves over then goes to the other.
  for (const pass of ['own', 'rest'] as const) {
    for (const kind of paid) {
      if (kind === 'emergency') {
        continue
      }

      const taken = freeOf.get(kind) ?? 0
      const own = kind === part.night ? part.freeNight : part.freeDay
      const more = Math.min(paidFor[kind] - taken, free, pass === 'own' ? own : free)

      freeOf.set(kind, taken + more)
      free -= more
    }
  }

  return paid.map((kind) => ({
    kind,
    basisPoints: paidFor[kind],
    taxFreeBasisPoints: freeOf.get(kind) ?? 0,
  }))
}

// --- Days away -----------------------------------------------------------------------------

/** A day away from the business and from home, with the allowance and what the business pays. */
export interface AwayDay {
  readonly on: IsoDate
  readonly minutes: number
  /** A whole day between two nights away, the day before or after one, or a day without. */
  readonly stay: 'whole' | 'edge' | 'none'
  /** Free of tax for meals at most, nothing once the three months at one place are over. */
  readonly allowanceCents: number
  readonly limited: boolean
  /** Abroad, where an allowance of its own holds that is not kept here: none is named. */
  readonly abroad: boolean
  /**
   * Away for more than eight hours only with time that has no job in it: the
   * allowance holds for it, but the business pays for its days with a job.
   */
  readonly withoutJob: boolean
  readonly paidCents: number
  readonly taxFreeCents: number
}

/**
 * The business itself as a place somebody was at, beside the ones of the
 * sites: for whoever has no first place of work it is one like any other.
 */
export const businessPlace = 'business'

/** Somebody was at a site, or at the business, on a day: for the three months at one place. */
export interface SiteVisit {
  readonly siteId: string
  readonly on: IsoDate
  readonly abroad?: boolean
  /** When the work there ended, in seconds since 1970: of several places of a day, the last one. */
  readonly until?: number
}

/**
 * The days somebody was at the business, each with when the last of its time
 * there ended: only where time of work without a job is left once every moment
 * counts once (`countedOnce`), so that an hour at the business written down
 * beneath a whole day at a site makes none.
 *
 * Expects the entries that count (`effectiveEntries`).
 */
export function businessVisitsOf(
  entries: readonly Pick<WageEntry, 'id' | 'kind' | 'jobId' | 'startedAt' | 'endedAt'>[],
): SiteVisit[] {
  const until = new Map<IsoDate, number>()

  for (const piece of countedOnce(entries)) {
    if (piece.entry.jobId !== null || piece.entry.kind !== 'work') {
      continue
    }

    for (const on of daysOf(piece)) {
      until.set(on, Math.max(until.get(on) ?? 0, piece.end / 1000))
    }
  }

  return [...until].map(([on, last]) => ({ siteId: businessPlace, on, until: last }))
}

/** The day after so many months that begin with a day: the 1st of the next where the last one is too short for it. */
function addMonths(on: IsoDate, months: number): IsoDate {
  const [year = 0, month = 1, day = 1] = on.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate()

  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last + 1)))
    .toISOString()
    .slice(0, 10) as IsoDate
}

/** The Monday of the week of a day. */
const mondayOf = (on: IsoDate): IsoDate => addDays(on, -((weekdayOf(on) + 6) % 7))

/** The runs at the places of the same visits: a payroll asks for them in each of its months. */
const runsKept = new WeakMap<readonly SiteVisit[], Map<string, MealRuns>>()

/** The days somebody was at a place, in order, each with the day the three months run from, or null. */
type MealRuns = readonly { readonly on: IsoDate; readonly since: IsoDate | null }[]

function mealRunsAt(visits: readonly SiteVisit[], siteId: string, restart: number): MealRuns {
  const there = [
    ...new Set(visits.filter((each) => each.siteId === siteId).map((each) => each.on)),
  ].toSorted()
  const perWeek = new Map<IsoDate, number>()

  for (const day of there) {
    perWeek.set(mondayOf(day), (perWeek.get(mondayOf(day)) ?? 0) + 1)
  }

  let since: IsoDate | null = null
  let before: IsoDate | null = null

  return there.map((day) => {
    if (before !== null && addDays(before, restart) < day) {
      since = null
    }

    if (since === null && (perWeek.get(mondayOf(day)) ?? 0) >= 3) {
      since = day
    }

    before = day

    return { on: day, since }
  })
}

/**
 * Whether the three months of meals at one place are over on a day (section 9
 * (4a) sentences 6 and 7 EStG). They begin in the first week with at least
 * three days there (BMF of 25 November 2020, no. 55), and once begun only
 * four weeks without the place end them, not a week with fewer days.
 */
export function mealLimitOver(
  visits: readonly SiteVisit[],
  siteId: string,
  on: IsoDate,
  rules: RuleSet,
  /** Kept by whoever asks for many days: the visits of years are gone through once for each place. */
  known = new Map<string, MealRuns>(),
): boolean {
  const restart = Number(rules.valueAt('wage.meal_restart', 'days', on))
  const months = Number(rules.valueAt('wage.meal_months', 'months', on))
  const key = `${siteId} ${String(restart)}`
  const runs = known.get(key) ?? mealRunsAt(visits, siteId, restart)

  known.set(key, runs)

  const last = runs.findLast((each) => each.on <= on)

  // Not there for longer than the four weeks, nothing runs on any more.
  return (
    last !== undefined &&
    last.since !== null &&
    addDays(last.on, restart) >= on &&
    on >= addMonths(last.since, months)
  )
}

/** A place somebody was at in a part of a day. */
interface Stop {
  readonly siteId: string
  /** When they got there and left, also where that is on another day. */
  readonly from: number
  readonly until: number
  /** What of it is in the part. */
  readonly spent: Span
}

/** What a stretch has of one day, and the day it counts for by itself. */
interface AwayPart {
  readonly on: IsoDate
  readonly countsOn: IsoDate
  readonly gone: number
  /** What of it counts for the allowance of a day: not the time at a place whose three months are over then. */
  readonly meals: ReadonlyMap<IsoDate, number>
  /** Whether the day it counts for has the 24 hours of a whole one from its stretch, not from midnight on. */
  readonly makesWhole: boolean
  /** Whether its stretch has a job in it, which is what the business pays for. */
  readonly forJob: boolean
  readonly stops: readonly Stop[]
}

const lengthOf = (parts: readonly AwayPart[], of: (part: AwayPart) => number): number =>
  parts.reduce((sum, part) => sum + of(part), 0)

/** One way to count a day, by what of the stretches is taken for it. */
interface DayParts {
  readonly on: IsoDate
  /** Those whose time counts. */
  readonly counted: readonly AwayPart[]
  /** Those that say where somebody was that day. */
  readonly seen: readonly AwayPart[]
  /** Everything that counts for no other day, which says where somebody was at its end. */
  readonly given: readonly AwayPart[]
  /**
   * What is on it by the clock. A stretch over midnight that counts for the day beside it is
   * nothing of the day, but somebody was there all the same.
   */
  readonly there: readonly AwayPart[]
  /**
   * What is by the clock on the next day that names a place, the first of which says where
   * somebody went to: over every night away until then, however many there are.
   */
  readonly next: readonly AwayPart[]
  /** Whether a stretch over midnight counts for it that has 24 hours. */
  readonly whole: boolean
  /** Where somebody was at the end of the day before. */
  readonly stayedAt: string | null
}

interface DayResult {
  readonly away: AwayDay | null
  readonly endedAt: string | null
}

/** The best way found so far to count the parts of the days up to one, and which it left to their own day. */
interface Counting {
  /** Whether the part at the end of the day counts for the day it is on. */
  readonly own: boolean
  readonly endedAt: string | null
  readonly away: AwayDay | null
  /** What the business pays for its days. */
  readonly paid: number
  /** What of that is free of tax. */
  readonly free: number
  /** What the allowances of its days come to. */
  readonly granted: number
  readonly days: number
  readonly owns: number
  readonly before: Counting | null
}

/**
 * The days away, with the parts of each stretch over midnight counted so that
 * nobody loses what the business pays for a day; of those ways the one with the
 * most of that free of tax, then the one with the highest allowances, and then the one with most days away: a day has the whole
 * of the stretches with their greater part on it, or else what is on itself,
 * never some of both, and no part counts for two. Where both ways bring as much,
 * the greater part decides, as the law has it. What a day comes to says `dayOf`
 * alone, so that no way is chosen for something its days do not have in the end.
 */
function countedDays(
  parts: readonly AwayPart[],
  days: { readonly from: IsoDate; readonly to: IsoDate },
  nightsAway: ReadonlySet<IsoDate>,
  dayOf: (day: DayParts) => DayResult,
): AwayDay[] {
  const certain = new Map<IsoDate, AwayPart[]>()
  // What counts for the day beside its own one, by the day the midnight between them ends.
  // Somebody is out over a midnight in one stretch only, and that has one such part there.
  const over = new Map<IsoDate, AwayPart>()
  // What is on a day by the clock, whichever it counts for.
  const byClock = new Map<IsoDate, AwayPart[]>()

  for (const part of parts) {
    const there = byClock.get(part.on) ?? []

    there.push(part)
    byClock.set(part.on, there)

    if (part.on === part.countsOn) {
      const own = certain.get(part.on) ?? []

      own.push(part)
      certain.set(part.on, own)
    } else {
      over.set(part.on < part.countsOn ? part.on : part.countsOn, part)
    }
  }

  /** The parts at the two midnights of a day that count for it, with whether as their own day. */
  const besideOf = (on: IsoDate, ownBefore: boolean, ownAfter: boolean) =>
    [
      { part: over.get(addDays(on, -1)), own: ownBefore },
      { part: over.get(on), own: ownAfter },
    ].flatMap(({ part, own }) =>
      part !== undefined && on === (own ? part.on : part.countsOn) ? [{ part, own }] : [],
    )
  // Kept for each night passed: a row of them may go on for years, and is walked once.
  const nextAfter = new Map<IsoDate, readonly AwayPart[]>()
  const namesSite = (there: readonly AwayPart[]) =>
    there.some((part) => siteStops(part.stops).length > 0)
  /** What names the next place after a day, as long as somebody is away every night until there. */
  const nextOf = (on: IsoDate): readonly AwayPart[] => {
    const passed: IsoDate[] = []
    let next: readonly AwayPart[] = []

    for (let night = on; nightsAway.has(night); night = addDays(night, 1)) {
      const known = nextAfter.get(night)

      if (known !== undefined) {
        next = known
        break
      }

      passed.push(night)

      if (namesSite(byClock.get(addDays(night, 1)) ?? [])) {
        break
      }
    }

    // From the last one back, for what is true after one night need not be after the
    // next: the business counts only where no site comes in all the nights from there on.
    for (const night of passed.toReversed()) {
      const there = byClock.get(addDays(night, 1)) ?? []

      if (namesSite(there) || (!namesSite(next) && there.some((part) => part.stops.length > 0))) {
        next = there
      }

      nextAfter.set(night, next)
    }

    return next
  }
  /** What a day comes to after the days before it, once the midnight at its end is settled. */
  const resultOf = (on: IsoDate, before: Counting, ownAfter: boolean): DayResult => {
    const sure = certain.get(on) ?? []
    const beside = besideOf(on, before.own, ownAfter)
    const greater = beside.flatMap(({ part, own }) => (own ? [] : [part]))
    const itself = beside.flatMap(({ part, own }) => (own ? [part] : []))
    // In their order: of two places with as much time the first one is that of the day.
    const given = [...sure, ...greater, ...itself].toSorted((left, right) =>
      left.on.localeCompare(right.on),
    )
    const day = {
      on,
      given,
      there: byClock.get(on) ?? [],
      next: nextOf(on),
      stayedAt: before.endedAt,
    }
    const byGreater = {
      ...day,
      // Beside a night away a day is one away without any hours, with all there is of it.
      counted:
        nightsAway.has(on) || nightsAway.has(addDays(on, -1)) ? given : [...sure, ...greater],
      seen: given,
      whole: greater.some((part) => part.makesWhole),
    }
    const first = dayOf(byGreater)

    if (byGreater.counted === given) {
      return first
    }

    const own = [...sure, ...itself]
    const second = dayOf({ ...day, counted: own, seen: own, whole: false })

    // With the greater part first, where both bring as much.
    return second.away !== null &&
      (first.away === null ||
        (second.away.paidCents - first.away.paidCents ||
          second.away.allowanceCents - first.away.allowanceCents) > 0)
      ? second
      : first
  }
  const better = (left: Counting, right: Counting) =>
    (right.paid - left.paid ||
      right.free - left.free ||
      right.granted - left.granted ||
      right.days - left.days ||
      left.owns - right.owns) > 0
      ? right
      : left
  // One for each of what may become of the part at the last midnight looked at, and of where
  // somebody was then: nothing else of the days before matters to those after.
  let ways: readonly Counting[] = [
    {
      own: false,
      endedAt: null,
      away: null,
      paid: 0,
      free: 0,
      granted: 0,
      days: 0,
      owns: 0,
      before: null,
    },
  ]

  for (let on = days.from; on <= days.to; on = addDays(on, 1)) {
    const next = new Map<string, Counting>()

    for (const own of over.has(on) ? [false, true] : [false]) {
      for (const before of ways) {
        const { away, endedAt } = resultOf(on, before, own)
        const way = {
          own,
          endedAt,
          away,
          paid: before.paid + (away?.paidCents ?? 0),
          free: before.free + (away?.taxFreeCents ?? 0),
          granted: before.granted + (away?.allowanceCents ?? 0),
          days: before.days + (away === null ? 0 : 1),
          owns: before.owns + (own ? 1 : 0),
          before,
        }
        const key = `${String(own)} ${endedAt ?? ''}`
        const known = next.get(key)

        next.set(key, known === undefined ? way : better(known, way))
      }
    }

    ways = [...next.values()]
  }

  const found: AwayDay[] = []

  for (let way: Counting | null = ways.reduce(better); way !== null; way = way.before) {
    if (way.away !== null) {
      found.push(way.away)
    }
  }

  return found.toReversed()
}

/** The stops at a site, without the business. */
const siteStops = (stops: readonly Stop[]) => stops.filter(({ siteId }) => siteId !== businessPlace)

/**
 * The days away of the days asked for. How long somebody was away runs from
 * the first entry to the last, breaks and gaps included, over every stretch
 * of the day; a stretch over midnight without a night away
 * counts for the day with the greater part (sentence 3 no. 3), one with a
 * night away in it, or over more than one midnight, for each of its days. Which
 * nights somebody spent away the office says.
 *
 * A day that has more than eight hours of its own is one away all the same,
 * whatever of it belongs to such a stretch: the tax office takes either way of
 * counting (example 31 of its letter of 25 November 2020). No time counts for
 * two days, and of the ways to count, the one the business pays most for is
 * taken, then the one with the most of it free of tax, then the one with the
 * highest allowances, then the one with the most
 * days. A stretch over midnight of 24 hours or more, counted for one day, makes
 * it a whole one, without a night away, too: 28 euros and not 14 (the same example,
 * at its end, and number 47).
 *
 * Where the business is the first place of work of the person (section 9 (4)
 * EStG, set for each person), the time there is no time away (section 9 (4a)
 * sentence 3): an entry without a job that is no journey, before the first
 * job or journey of a stretch, after the last, and in between. A break names
 * no job; in between it was at the business where the work right before it, in
 * it or right after it was. Of times that overlap that is the one that counts
 * (`countedOnce`): the job that goes on, and not the hour at the business in it
 * that is long over. The same says at which of two jobs somebody was, and from
 * when to when anybody was away at all.
 *
 * Whoever has no first place of work is away wherever they work (number 2 of
 * the same letter, and section 9 (4a) sentence 4), the business included, also
 * where every day begins there (number 40). It is a place like a site then,
 * with its own three months. Beside a night away it says where somebody was only
 * where no site does: nobody travelled there to stay. What the business pays is another matter: that is
 * for work on a job, and asks for more than eight hours with a job in the
 * stretch, or for a night away.
 */
export function awayDaysOf(
  entries: readonly WageEntry[],
  nightsAway: ReadonlySet<IsoDate>,
  visits: readonly SiteVisit[],
  days: { readonly from: IsoDate; readonly to: IsoDate },
  policyOn: (on: IsoDate) => WagePolicy,
  rules: RuleSet,
  businessIsFirstWorkplace: boolean,
): AwayDay[] {
  const withoutJob = (entry: WageEntry) => entry.jobId === null && entry.kind !== 'travel'
  const atBusiness = (entry: WageEntry) => businessIsFirstWorkplace && withoutJob(entry)
  // Without a job and no journey is at the business, a place of its own where it is
  // nobody's first place of work. Of a break the work beside it says so.
  const placeOf = (entry: WageEntry) =>
    entry.siteId ??
    (!businessIsFirstWorkplace && entry.jobId === null && entry.kind === 'work'
      ? businessPlace
      : null)
  // On a day somebody was at the business nobody is away for 24 hours, also
  // between two nights (section 9 (4a) sentence 3 no. 1 EStG).
  const backOn = new Set(
    countedOnce(effectiveEntries(entries))
      .filter((piece) => atBusiness(piece.entry))
      .flatMap(daysOf),
  )

  const at = (when: Date | string) => new Date(when).getTime()
  // Every length in milliseconds: more than eight hours is more by a second, too.
  const enoughOn = (on: IsoDate) =>
    Number(rules.valueAt('wage.meal_part_day_after', 'minutes', on)) * minuteMs
  const runs = runsKept.get(visits) ?? new Map<string, MealRuns>()

  runsKept.set(visits, runs)

  const over = (siteId: string, on: IsoDate) => mealLimitOver(visits, siteId, on, rules, runs)
  // Of the entries for the days that have some, of the visits for where somebody still is.
  const abroad = new Set(
    [...entries, ...visits].flatMap((each) => (each.abroad ? [each.siteId] : [])),
  )
  const parts: AwayPart[] = []

  for (const stretch of stretchesOf(entries)) {
    const worked = countedOnce(stretch.entries)
    const pauses = stretch.entries
      .filter((entry) => entry.kind === 'break')
      .map((entry) => ({ entry, start: at(entry.startedAt), end: at(entry.endedAt) }))
    const pieces = [...worked, ...pauses]

    const forJob = pieces.some(({ entry }) => entry.jobId !== null)

    // Nothing but time at the first place of work, or breaks: nobody was away.
    if (!forJob && !worked.some(({ entry }) => !atBusiness(entry))) {
      continue
    }

    const out = pieces.filter(({ entry }) => !atBusiness(entry))
    const away = {
      start: out.reduce((first, { start }) => Math.min(first, start), Infinity),
      end: out.reduce((last, { end }) => Math.max(last, end), 0),
    }
    // How many of the pieces up to each one were at the business, so that a break
    // asks for all of those beside it at once.
    let count = 0
    const atBusinessUpTo = worked.map((piece) => (count += withoutJob(piece.entry) ? 1 : 0))
    const besideBusiness = (pause: Span) => {
      const before = firstWhere(worked, (piece) => piece.start >= pause.start) - 1
      const after = firstWhere(worked, (piece) => piece.end > pause.end)

      return (
        (atBusinessUpTo[Math.min(after, worked.length - 1)] ?? 0) >
        (atBusinessUpTo[before - 1] ?? 0)
      )
    }
    const inside: readonly Span[] = [
      ...worked.filter((piece) => atBusiness(piece.entry)),
      ...pauses.filter((pause) => atBusiness(pause.entry) && besideBusiness(pause)),
    ].filter(({ start }) => start < away.end)

    const shares = daysOf(away).map((on) => {
      const from = berlinInstant(on, 0).getTime()
      const until = berlinInstant(addDays(on, 1), 0).getTime()
      const within = ({ start, end }: Span): Span => {
        const begins = Math.max(start, from)

        return { start: begins, end: Math.max(begins, Math.min(end, until)) }
      }
      const there = inside.map(({ start, end }) =>
        within({ start: Math.max(start, away.start), end: Math.min(end, away.end) }),
      )

      return { on, within, there, gone: coveredBy([within(away)]) - coveredBy(there) }
    })
    const most = shares.reduce((left, right) => (right.gone > left.gone ? right : left))
    const slept = shares.slice(0, -1).some((share) => nightsAway.has(share.on))
    // Where somebody was: of jobs that overlap at the one that counts. Of a break it is known
    // where it names a job.
    const placed = pieces.flatMap(({ entry, start, end }) => {
      const siteId =
        placeOf(entry) ??
        (!businessIsFirstWorkplace &&
        entry.kind === 'break' &&
        entry.jobId === null &&
        besideBusiness({ start, end })
          ? businessPlace
          : null)

      return siteId === null ? [] : [{ siteId, start, end }]
    })
    const sites = new Set(placed.map(({ siteId }) => siteId))
    const own: AwayPart[] = []

    for (const { there, ...share } of shares) {
      // The law gives the greater part of two days, not of more.
      const countsOn = slept || shares.length > 2 ? share.on : most.on
      // The time at a place whose three months are over is no time away (no. 56). Where it
      // overlaps with time at the business, that is out of `gone` already.
      const mealsOn = (on: IsoDate): number => {
        const ended = new Set([...sites].filter((siteId) => over(siteId, on)))
        const limited = placed.filter(({ siteId }) => ended.has(siteId)).map(share.within)

        return limited.length === 0
          ? share.gone
          : share.gone + coveredBy(there) - coveredBy(there.concat(limited))
      }

      own.push({
        ...share,
        countsOn,
        meals: new Map([share.on, countsOn].map((on) => [on, mealsOn(on)])),
        makesWhole: false,
        forJob,
        stops: placed.flatMap(({ siteId, start, end }) => {
          const spent = share.within({ start, end })

          return spent.end > spent.start ? [{ siteId, from: start, until: end, spent }] : []
        }),
      })
    }

    // Away without a break: once back at the business, nobody was away for 24 hours.
    // Loading there before leaving takes nothing from them.
    const makesWhole =
      shares.every(({ there }) => coveredBy(there) === 0) &&
      lengthOf(own, (part) => part.meals.get(most.on) ?? 0) >= 24 * 60 * minuteMs

    parts.push(
      ...own.map((part) => ({ ...part, makesWhole: makesWhole && part.countsOn !== part.on })),
    )
  }

  // Away from one midnight to the next is 24 hours, whether or not a night was entered,
  // and 24 of the 25 are when the clocks go back, but not with the other at the business.
  const throughout = new Set(
    parts.flatMap(({ on, meals }) => {
      const away = meals.get(on) ?? 0

      return away === berlinInstant(addDays(on, 1), 0).getTime() - berlinInstant(on, 0).getTime() ||
        (away >= 24 * 60 * minuteMs && !backOn.has(on))
        ? [on]
        : []
    }),
  )
  const mealOn = (on: IsoDate, whole: boolean) =>
    Number(
      rules.valueAt(
        whole || throughout.has(on) ? 'wage.meal_full_day' : 'wage.meal_part_day',
        'cents',
        on,
      ),
    )
  // Where somebody was last on a day: not every entry of those before the days asked for need
  // be given. Where nothing tells the last of several places, the one abroad, which grants no
  // allowance.
  const visitedLast = new Map<IsoDate, SiteVisit>()

  for (const visit of visits) {
    // At the first place of work nobody is away: what says where they were are the sites.
    if (businessIsFirstWorkplace && visit.siteId === businessPlace) {
      continue
    }

    const known = visitedLast.get(visit.on)
    const later =
      known === undefined
        ? 1
        : Number(known.siteId === businessPlace) - Number(visit.siteId === businessPlace) ||
          (visit.until ?? 0) - (known.until ?? 0) ||
          Number(visit.abroad ?? false) - Number(known.abroad ?? false)

    if (later > 0) {
      visitedLast.set(visit.on, visit)
    }
  }

  const dayOf = (day: DayParts): DayResult => {
    const { on, counted, seen, next, whole, stayedAt } = day

    const policy = policyOn(on)
    const before = nightsAway.has(addDays(on, -1))
    const after = nightsAway.has(on)
    const stay = before && after && !backOn.has(on) ? 'whole' : before || after ? 'edge' : 'none'
    const gone = lengthOf(counted, (part) => part.gone)
    // A day whose own hours name no site is where somebody was on it by the clock.
    const placed = (those: readonly AwayPart[]) => {
      const stops = those.flatMap((part) => part.stops)
      const byClock = day.there.flatMap((part) => part.stops)

      return siteStops(stops).length === 0 && (stops.length === 0 || siteStops(byClock).length > 0)
        ? byClock
        : stops
    }
    const spans = new Map<string, Span[]>()

    for (const { siteId, spent } of placed(seen)) {
      const there = spans.get(siteId) ?? []

      there.push(spent)
      spans.set(siteId, there)
    }

    // Beside a night away the business says where somebody was only if nothing else does: work
    // without a job is also the report written in the evening, or the loading before they left.
    // Where most of the day was spent, or null.
    const mostly =
      [...spans]
        .filter(([siteId]) => siteId !== businessPlace)
        .map(([siteId, there]) => ({ siteId, spent: coveredBy(there) }))
        .toSorted((left, right) => right.spent - left.spent)[0]?.siteId ?? null
    // Where the day began after a night away.
    const wokeAt = before ? stayedAt : null
    // Nothing recorded between two nights: somebody was where they were before, or goes to.
    const nextAt = after ? next.flatMap((part) => part.stops) : []
    const goesTo =
      siteStops(nextAt).toSorted((left, right) => left.from - right.from)[0]?.siteId ?? null
    const place =
      mostly ??
      (wokeAt === businessPlace ? null : wokeAt) ??
      goesTo ??
      (wokeAt !== null || spans.size > 0 || nextAt.length > 0 ? businessPlace : null)
    const visited = visitedLast.get(on)?.siteId ?? null
    // Where it ended, which is where somebody stays for the night.
    const endedAt =
      siteStops(placed(day.given)).toSorted((left, right) => right.until - left.until)[0]?.siteId ??
      (visited === businessPlace ? null : visited) ??
      place ??
      visited
    const enough = enoughOn(on)

    if (stay === 'none' && gone <= enough) {
      return { away: null, endedAt }
    }

    const limited =
      stay === 'none'
        ? lengthOf(counted, (part) => part.meals.get(on) ?? 0) <= enough
        : place !== null && over(place, on)
    // Abroad as soon as any work of the day was, or the night before it: the rate is that of
    // the place reached last before midnight, and where that is at home, of the last place of
    // work abroad (section 9 (4a) sentence 5 EStG). So is the day of the journey back, also
    // with a job at home on it. A day with no entry between two nights is where somebody was.
    // Beside a night away it is all of the day by the clock, whichever day the hours count for.
    const reached =
      stay === 'none' ? [] : day.there.flatMap((part) => part.stops.map((stop) => stop.siteId))
    const elsewhere = [place, wokeAt, ...spans.keys(), ...reached].some(
      (site) => site !== null && abroad.has(site),
    )
    const allowanceCents = limited || elsewhere ? 0 : mealOn(on, stay === 'whole' || whole)
    const withoutJob =
      stay === 'none' && lengthOf(counted, (part) => (part.forJob ? part.gone : 0)) <= enough

    // Neither an allowance nor anything the business pays for: nothing to say of the day.
    if (withoutJob && allowanceCents === 0) {
      return { away: null, endedAt }
    }

    const paidCents = withoutJob ? 0 : stay === 'none' ? policy.awayDayCents : policy.awayNightCents

    return {
      away: {
        on,
        minutes: Math.round(gone / minuteMs),
        stay,
        allowanceCents,
        limited,
        abroad: elsewhere,
        withoutJob,
        paidCents,
        taxFreeCents: Math.min(paidCents, allowanceCents),
      },
      endedAt,
    }
  }

  // The days beyond those asked for that have entries are counted with them: the month
  // beside this one comes to the same way for a shift between the two, and to the same place.
  // So are those before with a night away after each of them: only over such nights somebody
  // is still where they were, and at home after any other.
  let first = parts.reduce((left, { on }) => (on < left ? on : left), addDays(days.from, -1))
  const last = parts.reduce((left, { on }) => (on > left ? on : left), days.to)

  while (nightsAway.has(addDays(first, -1))) {
    first = addDays(first, -1)
  }

  return countedDays(parts, { from: first, to: last }, nightsAway, dayOf).filter(
    ({ on }) => on >= days.from && on <= days.to,
  )
}
