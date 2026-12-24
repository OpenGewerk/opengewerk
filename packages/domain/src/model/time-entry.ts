import type { Synced, TenantOwned } from '@opengewerk/platform-domain'

import type { JobId, LocationConsentId, TimeEntryId } from './identifier.js'

/**
 * What a stretch of time was (#76, 4.4). Travel and breaks are kinds of their
 * own because they are paid and counted differently, and a break is what the
 * working time rules look for.
 */
export const timeEntryKinds = ['work', 'travel', 'break'] as const

export type TimeEntryKind = (typeof timeEntryKinds)[number]

/**
 * One stretch of somebody's time, from its start to its end, as the record
 * § 17 MiLoG asks for: beginning, end and so the duration.
 *
 * Written once and never changed, like an issued document. A mistake is put
 * right by a new entry that names the one it corrects and says why, and an
 * entry that should not have been written at all is withdrawn the same way,
 * by a correction that carries `withdrawn`. The old entry stays, readable, for
 * the two years the law keeps it; what counts is worked out from the chain
 * (`effectiveEntries`).
 *
 * Whose time it is, the server writes from the request: nobody records time
 * for somebody else.
 *
 * A place is recorded only with the person's consent, at start and end and
 * nowhere in between, in millionths of a degree so that it is a whole number
 * like everything else stored here.
 */
export interface TimeEntry extends Synced {
  readonly id: TimeEntryId
  readonly userId: string
  readonly kind: TimeEntryKind
  readonly jobId: JobId | null
  readonly startedAt: Date
  readonly endedAt: Date
  readonly note: string | null
  readonly correctsEntryId: TimeEntryId | null
  /**
   * The year in Germany the chain of corrections of this entry began in
   * (opengewerk#1044): the year it starts in for an entry that corrects
   * nothing, that of the entry it corrects for a correction. Written by the
   * database when the entry is made, and the year the deletion concept counts
   * the entry with, however long its chain.
   */
  readonly chainYear: number
  readonly withdrawn: boolean
  readonly startLatitudeMicro: number | null
  readonly startLongitudeMicro: number | null
  readonly endLatitudeMicro: number | null
  readonly endLongitudeMicro: number | null
}

/**
 * Somebody's answer to whether their place may be recorded at start and end,
 * one row per answer. The latest counts; the ones before stay as the record of
 * when consent was given and when it was withdrawn.
 */
export interface LocationConsent extends TenantOwned {
  readonly id: LocationConsentId
  readonly userId: string
  readonly given: boolean
}

/** The longest a single entry may run: a day, so that a night job past midnight is one entry. */
export const longestEntryMinutes = 24 * 60

function instant(value: unknown): number | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime()
  }

  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value)

    return Number.isNaN(parsed) ? null : parsed
  }

  return null
}

/** Whole minutes between two instants, as a list and the warnings count them. */
export function minutesBetween(start: Date | string, end: Date | string): number {
  return Math.round(((instant(end) ?? 0) - (instant(start) ?? 0)) / 60_000)
}

/** Why an entry's times cannot be recorded, or null when they can. */
export function timeEntryProblem(entry: {
  readonly startedAt?: unknown
  readonly endedAt?: unknown
}): string | null {
  const start = instant(entry.startedAt)
  const end = instant(entry.endedAt)

  if (start === null || end === null) {
    return 'Beginn und Ende müssen Zeitpunkte sein.'
  }

  if (end <= start) {
    return 'Das Ende liegt nicht nach dem Beginn.'
  }

  return (end - start) / 60_000 > longestEntryMinutes
    ? 'Ein Eintrag dauert höchstens 24 Stunden. Eine längere Zeit gehört in zwei Einträge.'
    : null
}

/** The first year a record of time can lie in (GHSA-9f85-85g8-g7w3). */
export const firstTimeEntryYear = 1970

/**
 * The year an instant lies in, in Germany, as the database counts it: signed
 * and without a year 0, so that 2026 before the common era is -2026, not the
 * year of its era that the calendar names.
 */
export function germanYear(at: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    era: 'short',
  }).formatToParts(new Date(at))
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const era = parts.find((part) => part.type === 'era')?.value

  return era === 'BC' ? -year : year
}

/**
 * Why the year of an entry is not one OpenGewerk takes, or null: from 1970 to
 * the year after this one, in Germany, as the database counts it (0163). A
 * device asks it before the outbox, so that a year typed wrong does not hold
 * the outbox up. A correction that stays in a year it may keep, the year its
 * chain began in or the year of the entry it corrects, brings no new year,
 * and so an entry from before can still be put right there.
 */
export function timeEntryYearProblem(
  startedAt: unknown,
  now: Date,
  keptYears: readonly number[] = [],
): string | null {
  const start = instant(startedAt)

  if (start === null) {
    return null
  }

  const year = germanYear(start)
  const last = germanYear(now.getTime()) + 1

  if ((year >= firstTimeEntryYear && year <= last) || keptYears.includes(year)) {
    return null
  }

  return `OpenGewerk nimmt Arbeitszeit für die Jahre ${String(firstTimeEntryYear)} bis ${String(last)} an, nicht für ${String(year)}.`
}

function named(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

/**
 * Why a correction cannot be recorded, or null when it can: it needs a reason,
 * and only an entry that corrects another can withdraw it.
 */
export function correctionProblem(entry: {
  readonly correctsEntryId?: unknown
  readonly note?: unknown
  readonly withdrawn?: unknown
}): string | null {
  if (entry.withdrawn === true && !named(entry.correctsEntryId)) {
    return 'Zurückziehen lässt sich nur ein Eintrag, den es gibt.'
  }

  if (named(entry.correctsEntryId) && !(typeof entry.note === 'string' && entry.note.trim())) {
    return 'Eine Korrektur braucht einen Grund.'
  }

  return null
}

function placeProblem(latitude: unknown, longitude: unknown): string | null {
  if (latitude === null || latitude === undefined) {
    return longitude === null || longitude === undefined
      ? null
      : 'Ein Standort besteht aus Breite und Länge.'
  }

  if (!Number.isInteger(latitude) || !Number.isInteger(longitude)) {
    return 'Ein Standort besteht aus Breite und Länge in millionstel Grad.'
  }

  return Math.abs(latitude as number) <= 90_000_000 && Math.abs(longitude as number) <= 180_000_000
    ? null
    : 'Der Standort liegt nicht auf der Erde.'
}

/** Why the places of an entry cannot be recorded, or null when they can. */
export function locationProblem(entry: {
  readonly startLatitudeMicro?: unknown
  readonly startLongitudeMicro?: unknown
  readonly endLatitudeMicro?: unknown
  readonly endLongitudeMicro?: unknown
}): string | null {
  return (
    placeProblem(entry.startLatitudeMicro, entry.startLongitudeMicro) ??
    placeProblem(entry.endLatitudeMicro, entry.endLongitudeMicro)
  )
}

/** The fields that carry a place. Stripped by the server without consent. */
export const locationFields = [
  'startLatitudeMicro',
  'startLongitudeMicro',
  'endLatitudeMicro',
  'endLongitudeMicro',
] as const

/**
 * The entries that count: every one nothing corrects, and no withdrawal. A
 * correction takes the place of what it corrects; a withdrawal takes it away
 * and counts for nothing itself.
 */
export function effectiveEntries<
  Entry extends {
    readonly id?: unknown
    readonly correctsEntryId?: unknown
    readonly withdrawn?: unknown
  },
>(entries: readonly Entry[]): Entry[] {
  const corrected = new Set(entries.map((entry) => entry.correctsEntryId).filter((id) => named(id)))

  return entries.filter((entry) => !corrected.has(entry.id) && entry.withdrawn !== true)
}

/** A piece of the time of an entry, in milliseconds since 1970. */
export interface TimePiece<Entry> {
  readonly entry: Entry
  readonly start: number
  readonly end: number
  /** Where its minutes are counted from, the same for all of the time that runs on without a gap. */
  readonly since: number
}

const minuteMs = 60_000

/** No entry is longer, so that time without a gap that goes on for more has several. */
const longestEntryMs = 24 * 60 * minuteMs

/**
 * How many days before and after those asked for entries have to be read, so that
 * `countedOnce` says of these the same as with all there are: one from before them
 * reaches up to a day into them, and more than a day has to be seen behind it. The
 * third is for a day of 23 hours, and for one that begins in UTC.
 */
export const daysBeside = 3

/**
 * Work and travel of one person with every moment there once (#1379): nobody works
 * twice at the same time, and the recording of it may overlap. Such time belongs to
 * the entry begun last, which says more exactly what somebody did than the one it
 * lies in, but never to one that gives way to another by `goesFirst`.
 *
 * Expects the entries that count (`effectiveEntries`).
 */
export function countedOnce<
  Entry extends {
    readonly id?: unknown
    readonly kind?: unknown
    readonly startedAt?: unknown
    readonly endedAt?: unknown
  },
>(
  entries: readonly Entry[],
  goesFirst: (entry: Entry) => boolean = () => false,
): TimePiece<Entry>[] {
  // Of two begun at once the shorter one, and always the same of two alike.
  const spans = entries
    .filter((entry) => entry.kind !== 'break')
    .map((entry) => ({
      entry,
      start: instant(entry.startedAt) ?? 0,
      end: instant(entry.endedAt) ?? 0,
    }))
    .toSorted(
      (left, right) =>
        left.start - right.start ||
        right.end - left.end ||
        String(left.entry.id).localeCompare(String(right.entry.id)),
    )
  const pieces: Omit<TimePiece<Entry>, 'since'>[] = []
  // What has begun, the last one at the end.
  const first: typeof spans = []
  const others: typeof spans = []
  let at = -Infinity

  const running = () => {
    for (const open of [first, others]) {
      while ((open.at(-1)?.end ?? Infinity) <= at) {
        open.pop()
      }
    }

    return first.at(-1) ?? others.at(-1)
  }
  const goTo = (until: number) => {
    for (let now = running(); now !== undefined && at < until; now = running()) {
      const end = Math.min(now.end, until)

      pieces.push({ entry: now.entry, start: at, end })
      at = end
    }
  }

  for (const span of spans) {
    goTo(span.start)
    at = span.start
    ;(goesFirst(span.entry) ? first : others).push(span)
  }

  goTo(Infinity)

  let since = 0

  return pieces.map((piece, index) => {
    const before = index > 0 ? pieces[index - 1] : undefined

    if (before?.end !== piece.start) {
      since = beginOf(pieces, index)
    }

    return { ...piece, since }
  })
}

/**
 * Where the minutes of time without a gap are counted from, of which the first piece is
 * at `index`: from where it begins, so that an entry is as long as it says. Where it goes
 * on for more than a day, whoever reads some of the days only does not see that. Its
 * minutes are those of the clock then, which everybody sees.
 */
function beginOf(pieces: readonly { start: number; end: number }[], index: number): number {
  const start = pieces[index]?.start ?? 0
  let last = index

  while (pieces[last + 1]?.start === pieces[last]?.end) {
    last += 1
  }

  return (pieces[last]?.end ?? 0) - start > longestEntryMs ? start - (start % minuteMs) : start
}

/**
 * The minutes of a piece. Counted from where its time began, so that the pieces of
 * it are together as long as it is, also where one ends within a minute.
 */
export function minutesOfPiece(piece: Omit<TimePiece<unknown>, 'entry'>): number {
  const minutesTo = (at: number) => Math.round((at - piece.since) / minuteMs)

  return minutesTo(piece.end) - minutesTo(piece.start)
}
