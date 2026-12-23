import { describe, expect, it } from 'vitest'

import { countedOnce, minutesOfPiece, timeEntryYearProblem } from './time-entry.js'

describe('the year of a record of time (GHSA-9f85-85g8-g7w3)', () => {
  const now = new Date('2026-11-27T10:00:00Z')
  const refused = (year: number) =>
    `OpenGewerk nimmt Arbeitszeit für die Jahre 1970 bis 2027 an, nicht für ${String(year)}.`

  it('is one from 1970 to the year after this one', () => {
    expect(timeEntryYearProblem('1970-06-02T05:00:00Z', now)).toBeNull()
    expect(timeEntryYearProblem('2027-06-02T05:00:00Z', now)).toBeNull()
    expect(timeEntryYearProblem('1969-06-02T05:00:00Z', now)).toBe(refused(1969))
    expect(timeEntryYearProblem('2028-06-02T05:00:00Z', now)).toBe(refused(2028))
    // Two digits for the year, as a finger types them.
    expect(timeEntryYearProblem('0026-06-02T05:00:00Z', now)).toBe(refused(26))
  })

  it('is counted in Germany, as the database counts it', () => {
    // Half past midnight on New Year's Day 1970 in Germany, still 1969 in UTC.
    expect(timeEntryYearProblem('1969-12-31T23:30:00Z', now)).toBeNull()
    // And the last half hour of 2027 in UTC is 2028 in Germany.
    expect(timeEntryYearProblem('2027-12-31T23:30:00Z', now)).toBe(refused(2028))
  })

  it('takes a correction that stays in a year it may keep, even one outside', () => {
    expect(timeEntryYearProblem('0026-06-02T05:00:00Z', now, [26])).toBeNull()
    expect(timeEntryYearProblem('1501-06-02T05:00:00Z', now, [1500, 1501])).toBeNull()
    expect(timeEntryYearProblem('0026-06-02T05:00:00Z', now, [2026])).toBe(refused(26))
  })

  it('counts a year before the common era as the database does, not as the year its era names', () => {
    // 2026 before the common era, -2025 in astronomical years, -2026 in the
    // database, which has no year 0.
    expect(timeEntryYearProblem('-002025-06-02T05:00:00Z', now)).toBe(refused(-2026))
  })

  it('leaves a start that is no instant to the check of the times', () => {
    expect(timeEntryYearProblem('gestern', now)).toBeNull()
  })
})

describe('time recorded twice (#1379)', () => {
  const entry = (id: string, from: string, until: string, kind = 'work') => ({
    id,
    kind,
    startedAt: `2026-11-02T${from}Z`,
    endedAt: `2026-11-02T${until}Z`,
  })
  const counted = (
    entries: readonly ReturnType<typeof entry>[],
    goesFirst?: (each: { readonly id: string }) => boolean,
  ) =>
    countedOnce(entries, goesFirst).map((piece) => [
      piece.entry.id,
      new Date(piece.start).toISOString().slice(11, 16),
      new Date(piece.end).toISOString().slice(11, 16),
      minutesOfPiece(piece),
    ])

  it('belongs to the entry begun last, and the one it lies in keeps the rest', () => {
    expect(
      counted([
        entry('inner', '10:00:00', '12:00:00', 'travel'),
        entry('day', '08:00:00', '16:00:00'),
        // A break is no work, and takes nothing from any.
        entry('pause', '13:00:00', '13:30:00', 'break'),
        entry('evening', '15:00:00', '18:00:00'),
        // Where one begins as another ends, nothing is there twice.
        entry('night', '18:00:00', '20:00:00'),
      ]),
    ).toEqual([
      ['day', '08:00', '10:00', 120],
      ['inner', '10:00', '12:00', 120],
      ['day', '12:00', '15:00', 180],
      ['evening', '15:00', '18:00', 180],
      ['night', '18:00', '20:00', 120],
    ])
  })

  it('stays with one that goes first, begun before or after the other', () => {
    const call = entry('call', '10:00:00', '13:00:00')
    const goesFirst = (each: { readonly id: string }) => each.id === 'call'

    expect(counted([call, entry('later', '12:00:00', '14:00:00')], goesFirst)).toEqual([
      ['call', '10:00', '12:00', 120],
      ['call', '12:00', '13:00', 60],
      ['later', '13:00', '14:00', 60],
    ])
    expect(counted([call, entry('before', '09:00:00', '11:00:00')], goesFirst)).toEqual([
      ['before', '09:00', '10:00', 60],
      ['call', '10:00', '13:00', 180],
    ])
  })

  it('has one answer of entries begun at once, in whatever order they come', () => {
    const long = entry('a-long', '08:00:00', '12:00:00')
    const short = entry('short', '08:00:00', '09:00:00')
    const same = entry('b-long', '08:00:00', '12:00:00')
    const expected = [
      ['short', '08:00', '09:00', 60],
      ['b-long', '09:00', '12:00', 180],
    ]

    expect(counted([long, short, same])).toEqual(expected)
    expect(counted([same, short, long])).toEqual(expected)
  })

  it('is as long in its pieces as it is whole, also with seconds', () => {
    const pieces = counted([
      entry('day', '08:00:00', '16:00:00'),
      entry('inner', '10:00:30', '10:01:30'),
    ])

    expect(pieces).toHaveLength(3)
    expect(pieces.reduce((sum, piece) => sum + Number(piece[3]), 0)).toBe(480)
    // One after the other as well, and anew behind a gap.
    expect(
      counted([
        entry('first', '08:00:00', '08:00:30'),
        entry('second', '08:00:30', '08:01:00'),
        entry('third', '09:00:20', '09:00:40'),
      ]).map((piece) => piece[3]),
    ).toEqual([1, 0, 0])
  })

  it('has the same minutes on a day, however far back the entries were read', () => {
    const at = (day: number, clock: string) => `2026-11-${String(day).padStart(2, '0')}T${clock}Z`
    // Without a gap for days, each from midnight in Germany to the next.
    const chain = [2, 3, 4, 5].map((day) => ({
      id: String(day),
      kind: 'work',
      startedAt: at(day - 1, day === 2 ? '23:00:20' : '23:00:00'),
      endedAt: at(day, day === 5 ? '08:00:40' : '23:00:00'),
    }))
    const last = (entries: typeof chain) =>
      countedOnce(entries)
        .filter((piece) => piece.entry.id === '5')
        .map((piece) => minutesOfPiece(piece))

    expect(last(chain)).toEqual([541])
    expect(last(chain.slice(1))).toEqual([541])
    expect(last(chain.slice(3))).toEqual([541])
  })
})
